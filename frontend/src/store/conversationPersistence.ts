import type { StoreApi } from 'zustand';
import type { Message } from '../types';
import type { AppState, ConversationSummary } from './stateTypes';
import { hasMissingSources, publicResearchBlocks } from './researchStream';
import { apiClient } from '../api/client';
import { buildAuthHeaders } from '../api/http';
import { zh } from '../locales/zh';
import { extractTickers } from '../utils/ticker';
import { sessionBelongsToIdentity, sessionsHaveSameOwner } from './sessionIdentity';
import { safeLocalStorageSet } from './storage';
import { parseServerContextUsage, useContextUsageStore } from './contextUsage';

/** 后端同步与本地恢复共享同一个set/get闭包，模块不反向导入组合store。 */
export const createConversationServices = (setState: StoreApi<AppState>['setState'], getState: () => AppState) => {
  const useStore = { getState, setState };
  const WELCOME_MESSAGE: Message = {
    id: 'welcome',
    role: 'assistant',
    content:
      zh.chat.welcome,
    timestamp: Date.now(),
  };
  
  const MESSAGES_STORAGE_PREFIX = 'finsight-messages:';
  
  const CONVERSATIONS_STORAGE_KEY = 'finsight-conversations';
  
  const MAX_PERSISTED_MESSAGES = 100;
  
  const MAX_CONVERSATIONS = 50;
  
  const memoryMessageStore = new Map<string, string>();
  const memoryMessageCache = new Map<string, { localRaw: string | null; messages: Message[] }>();
  
  let memoryConversationSummaries: ConversationSummary[] = [];

  const stripHeavyMessageFields = (message: Message): Message => {
    const {
      blocks,
      report,
      thinking,
      evidence_pool,
      priceLevels,
      ...lightweight
    } = message;
    const record = { ...lightweight } as Message & { artifacts?: unknown };
    delete record.requestSnapshot;
    delete record.artifacts;
    const hasHeavyPayload = Boolean(
      (Array.isArray(blocks) && blocks.length > 0)
      || report
      || (Array.isArray(thinking) && thinking.length > 0)
      || (Array.isArray(evidence_pool) && evidence_pool.length > 0)
      || (Array.isArray(priceLevels) && priceLevels.length > 0),
    );
    if (hasHeavyPayload || message.serverPayloadPending === true) {
      return { ...record, serverPayloadPending: true };
    }
    delete record.serverPayloadPending;
    return record;
  };

  const setMemoryMessageCache = (storageKey: string, localRaw: string | null, messages: Message[]) => {
    memoryMessageCache.delete(storageKey);
    memoryMessageCache.set(storageKey, { localRaw, messages });
    while (memoryMessageCache.size > MAX_CONVERSATIONS) {
      const oldestKey = memoryMessageCache.keys().next().value;
      if (!oldestKey) break;
      memoryMessageCache.delete(oldestKey);
    }
  };
  
  const serializeBackendMessages = (messages?: Message[]): Array<Record<string, unknown>> => {
    const rows = Array.isArray(messages) ? messages : [];
    return rows
      .filter((m) => m.id !== WELCOME_MESSAGE.id && (m.role === 'user' || m.role === 'assistant') && m.content.trim())
      .slice(-100)
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        timestamp: m.timestamp,
      }));
  };
  
  const deriveBackendTitle = (messages?: Message[]): string | undefined => {
    const rows = Array.isArray(messages) ? messages : [];
    const firstUser = rows.find((m) => m.role === 'user' && m.content.trim());
    const source = firstUser?.content || rows.find((m) => m.id !== WELCOME_MESSAGE.id && m.content.trim())?.content || '';
    return source.replace(/\s+/g, ' ').trim().slice(0, 42) || undefined;
  };
  
  const canSyncBackendConversation = (sessionId: string): boolean => {
    const identity = useStore.getState().authIdentity;
    return Boolean(identity?.userId && sessionBelongsToIdentity(sessionId, identity));
  };
  
  type ConversationPayload = Parameters<typeof apiClient.createConversation>[1];
  const sessionVersions = new Map<string, number>();
  const conversationGenerations = new Map<string, number>();
  const syncedMessageIds = new Map<string, Set<string>>();
  const pendingDeleteIds = new Map<string, Set<string>>();

  const getConversationGeneration = (sessionId: string): number => conversationGenerations.get(sessionId) ?? 0;

  const bumpConversationGeneration = (sessionId: string): number => {
    const next = getConversationGeneration(sessionId) + 1;
    conversationGenerations.set(sessionId, next);
    return next;
  };

  const isConversationGenerationCurrent = (sessionId: string, expectedGen: number): boolean =>
    getConversationGeneration(sessionId) === expectedGen;

  const extractMessageIds = (raw: unknown): Set<string> => {
    const ids = new Set<string>();
    if (!Array.isArray(raw)) return ids;
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const id = String((item as { id?: unknown }).id || '').trim();
      if (id && id !== WELCOME_MESSAGE.id) ids.add(id);
    }
    return ids;
  };

  const recordSyncedMessageIds = (sessionId: string, raw: unknown, expectedGen?: number): void => {
    if (!sessionId || !Array.isArray(raw)) return;
    if (expectedGen !== undefined && !isConversationGenerationCurrent(sessionId, expectedGen)) return;
    syncedMessageIds.set(sessionId, extractMessageIds(raw));
  };

  const getKnownSyncedIdsForDelete = (
    sessionId: string,
    targetMessageId: string,
    fallbackIds: ReadonlySet<string>,
  ): Set<string> => {
    const synced = syncedMessageIds.get(sessionId);
    if (!synced) return new Set(fallbackIds);
    const known = new Set(synced);
    if (targetMessageId) known.add(targetMessageId);
    return known;
  };

  const getSessionVersion = (sessionId: string): number | undefined => sessionVersions.get(sessionId);

  const setSessionVersion = (sessionId: string, version: unknown, options?: { expectedGen?: number }): boolean => {
    if (!sessionId || typeof version !== 'number' || !Number.isFinite(version)) return false;
    if (options?.expectedGen !== undefined && !isConversationGenerationCurrent(sessionId, options.expectedGen)) {
      return false;
    }
    const existing = sessionVersions.get(sessionId);
    // 会话版本单调递增，迟到的低版本响应一律丢弃，杜绝版本回退。
    if (existing !== undefined && version < existing) return false;
    sessionVersions.set(sessionId, version);
    return true;
  };

  const markConversationMessagesSynced = (
    sessionId: string,
    options: { version?: unknown; messageIds?: string[]; expectedGen?: number } = {},
  ): boolean => {
    if (!sessionId) return false;
    if (options.expectedGen !== undefined && !isConversationGenerationCurrent(sessionId, options.expectedGen)) {
      return false;
    }
    if (typeof options.version === 'number' && Number.isFinite(options.version)) {
      if (!setSessionVersion(sessionId, options.version, { expectedGen: options.expectedGen })) {
        return false;
      }
    }
    const ids = (options.messageIds || [])
      .map((id) => String(id || '').trim())
      .filter((id) => id && id !== WELCOME_MESSAGE.id);
    if (ids.length > 0) {
      let existing = syncedMessageIds.get(sessionId);
      if (!existing) {
        existing = new Set<string>();
        syncedMessageIds.set(sessionId, existing);
      }
      for (const id of ids) existing.add(id);
    }
    return true;
  };

  interface ConversationSync {
    owner: string;
    pending: ConversationPayload;
    hasPending: boolean;
    running: Promise<void> | null;
    controller: AbortController;
    failed: boolean;
    reconcileRetries: number;
    needsReconcileAfterStream: boolean;
    knownSyncedAtConflict: Set<string> | null;
  }

  const conversationSyncs = new Map<string, ConversationSync>();

  const cancelConversationSync = (sessionId: string) => {
    conversationSyncs.get(sessionId)?.controller.abort();
    conversationSyncs.delete(sessionId);
  };

  const syncBelongsToCurrentUser = (sessionId: string, sync: ConversationSync) =>
    !sync.controller.signal.aborted && conversationSyncs.get(sessionId) === sync
    && useStore.getState().authIdentity?.userId === sync.owner && canSyncBackendConversation(sessionId);

  const deferReconcileAfterStream = (
    sid: string,
    opGen: number,
    knownIdsBeforeOp?: ReadonlySet<string>,
  ) => {
    const queue = conversationSyncs.get(sid);
    if (!queue || !syncBelongsToCurrentUser(sid, queue) || !isConversationGenerationCurrent(sid, opGen)) {
      return;
    }
    queue.needsReconcileAfterStream = true;
    queue.knownSyncedAtConflict ??= new Set<string>();
    for (const messageId of knownIdsBeforeOp ?? []) queue.knownSyncedAtConflict.add(messageId);
  };

  const reconcileConversationAfterConflict = async (
    sessionId: string,
    knownIdsBeforeOp?: ReadonlySet<string>,
    expectedGen?: number,
    options?: { allowDuringLoading?: boolean },
  ): Promise<{ merged: Message[]; keptUnsynced: boolean } | null> => {
    const sid = String(sessionId || '').trim();
    if (!sid || !canSyncBackendConversation(sid)) return null;
    const ownerId = useStore.getState().authIdentity?.userId;
    const opGen = expectedGen ?? getConversationGeneration(sid);
    if (!options?.allowDuringLoading && useStore.getState().chatLoadingBySession[sid]) {
      deferReconcileAfterStream(sid, opGen, knownIdsBeforeOp);
      return null;
    }
    try {
      const resp = await apiClient.getConversation(sid);
      const latest = useStore.getState();
      if (
        latest.authIdentity?.userId !== ownerId
        || !isConversationGenerationCurrent(sid, opGen)
        || !canSyncBackendConversation(sid)
        || (resp?.session_id && resp.session_id !== sid)
      ) {
        return null;
      }
      if (!options?.allowDuringLoading && latest.chatLoadingBySession[sid]) {
        deferReconcileAfterStream(sid, opGen, knownIdsBeforeOp);
        return null;
      }
      const conversation = resp?.conversation as Record<string, unknown> | undefined;
      const incomingVersion = conversation?.version;
      const currentVersion = sessionVersions.get(sid);
      if (
        typeof incomingVersion === 'number'
        && Number.isFinite(incomingVersion)
        && currentVersion !== undefined
        && incomingVersion < currentVersion
      ) {
        return null;
      }
      setSessionVersion(sid, incomingVersion, { expectedGen: opGen });
      const serverMessages = deserializeBackendMessages(conversation?.messages);
      const confirmedIds = new Set<string>(knownIdsBeforeOp ?? []);
      // 先合并冲突快照与流终态已确认 ID，再覆盖 syncedMessageIds，避免已删回答被当作本地新增复活。
      for (const messageId of syncedMessageIds.get(sid) ?? []) confirmedIds.add(messageId);
      recordSyncedMessageIds(sid, serverMessages, opGen);
      const activeDeletes = pendingDeleteIds.get(sid) ?? new Set<string>();
      const isActive = latest.sessionId === sid;
      const currentLocal = isActive ? latest.messages : loadMessagesForSession(sid, { preserveLoading: true });
      const localById = new Map(currentLocal.map((m) => [m.id, m]));
      const serverIds = new Set(serverMessages.map((m) => m.id));
      const merged: Message[] = [];
      for (const srv of serverMessages) {
        // 正在本地删除且尚未返回的消息不得被并发 409 对账复活。
        if (activeDeletes.has(srv.id)) continue;
        const local = localById.get(srv.id);
        if (!local) {
          merged.push(srv);
        } else {
          merged.push({
            ...local,
            ...srv,
            ...(local.hasTransientImages || srv.hasTransientImages ? { hasTransientImages: true } : {}),
          });
        }
      }
      // 仅保留尚未在权威服务端确认过的新增本地消息；已同步但被其他设备删除的旧消息以权威结果为准（含空会话）。
      let keptUnsynced = false;
      if (knownIdsBeforeOp) {
        for (const local of currentLocal) {
          if (
            local.id === WELCOME_MESSAGE.id
            || serverIds.has(local.id)
            || confirmedIds.has(local.id)
            || activeDeletes.has(local.id)
          ) {
            continue;
          }
          merged.push(local);
          keptUnsynced = true;
        }
      }
      persistMessages(merged, sid, { syncBackend: false });
      useStore.setState({
        ...(isActive ? { messages: merged } : {}),
        conversationSummaries: upsertConversationSummary(latest.conversationSummaries, sid, merged),
      });
      return { merged, keptUnsynced };
    } catch {
      // 拉取权威会话失败时保留本地已安全局部回滚的状态
      return null;
    }
  };

  const startConversationSync = (sessionId: string, sync: ConversationSync) => {
    if (sync.running) return;
    // 同会话只发送一个快照，且完成清空 sync.running 前校验 Promise 仍拥有当前队列。
    let knownSyncedSnapshot = new Set<string>(syncedMessageIds.get(sessionId) ?? []);
    let lastOpGen = getConversationGeneration(sessionId);
    const runPromise = Promise.resolve().then(async () => {
      while (sync.hasPending && syncBelongsToCurrentUser(sessionId, sync)) {
        const headers = await buildAuthHeaders();
        if (!headers.Authorization || !syncBelongsToCurrentUser(sessionId, sync)) {
          sync.failed = true;
          return;
        }
        const nextPayload = sync.pending;
        lastOpGen = getConversationGeneration(sessionId);
        // 仅以服务端已确认消息集作为“旧消息集合”，避免本次待传的新消息在 409 时被误删。
        knownSyncedSnapshot = new Set<string>(syncedMessageIds.get(sessionId) ?? []);
        const expectedVersion = sessionVersions.get(sessionId);
        const payloadToSend = nextPayload && expectedVersion !== undefined && nextPayload.expected_version === undefined
          ? { ...nextPayload, expected_version: expectedVersion }
          : nextPayload;
        sync.hasPending = false;
        const resp = await apiClient.createConversation(sessionId, payloadToSend, { headers, signal: sync.controller.signal });
        if (!isConversationGenerationCurrent(sessionId, lastOpGen) || !syncBelongsToCurrentUser(sessionId, sync)) {
          return;
        }
        const conv = resp?.conversation as Record<string, unknown> | undefined;
        const incomingVersion = conv?.version;
        const versionAccepted = incomingVersion === undefined
          ? true
          : setSessionVersion(sessionId, incomingVersion, { expectedGen: lastOpGen });
        if (versionAccepted) {
          if (Array.isArray(conv?.messages)) {
            recordSyncedMessageIds(sessionId, conv.messages, lastOpGen);
          } else if (Array.isArray(payloadToSend?.messages)) {
            recordSyncedMessageIds(sessionId, payloadToSend.messages, lastOpGen);
          }
          sync.reconcileRetries = 0;
        }
        if (sync.running !== runPromise) return;
      }
    }).catch(async (err: unknown) => {
      sync.failed = true;
      const status = (err as { response?: { status?: number }; status?: number } | null)?.response?.status
        ?? (err as { status?: number } | null)?.status;
      if (status === 409 && isConversationGenerationCurrent(sessionId, lastOpGen)) {
        if (useStore.getState().chatLoadingBySession[sessionId]) {
          // 生成期间发生 409：先记录待对账快照，等本轮流终态落定后统一补一次权威读取。
          deferReconcileAfterStream(sessionId, lastOpGen, knownSyncedSnapshot);
          sync.hasPending = false;
          return;
        }
        const hadPending = sync.hasPending;
        const reconciled = await reconcileConversationAfterConflict(sessionId, knownSyncedSnapshot, lastOpGen);
        if (
          reconciled
          && !reconciled.keptUnsynced
          && !hadPending
          && !sync.hasPending
          && syncBelongsToCurrentUser(sessionId, sync)
          && isConversationGenerationCurrent(sessionId, lastOpGen)
        ) {
          sync.failed = false;
          sync.reconcileRetries = 0;
          return;
        }
        if (
          reconciled
          && (reconciled.keptUnsynced || hadPending)
          && sync.reconcileRetries < 1
          && syncBelongsToCurrentUser(sessionId, sync)
          && isConversationGenerationCurrent(sessionId, lastOpGen)
        ) {
          sync.reconcileRetries += 1;
          sync.pending = {
            title: deriveBackendTitle(reconciled.merged),
            messages: serializeBackendMessages(reconciled.merged),
          };
          sync.hasPending = true;
          sync.failed = false;
        } else {
          sync.hasPending = false;
        }
      }
    }).finally(() => {
      if (conversationSyncs.get(sessionId) === sync && sync.running === runPromise) {
        sync.running = null;
        if (sync.hasPending && !sync.failed && syncBelongsToCurrentUser(sessionId, sync)) startConversationSync(sessionId, sync);
      }
    });
    sync.running = runPromise;
  };

  const createBackendConversation = (sessionId: string, messages?: Message[]) => {
    if (!sessionId || !canSyncBackendConversation(sessionId)) return;
    const payload = messages
      ? {
          title: deriveBackendTitle(messages),
          messages: serializeBackendMessages(messages),
        }
      : undefined;
    let sync = conversationSyncs.get(sessionId);
    if (!sync) {
      sync = { owner: useStore.getState().authIdentity!.userId, pending: undefined,
        hasPending: false, running: null, controller: new AbortController(), failed: false, reconcileRetries: 0,
        needsReconcileAfterStream: false, knownSyncedAtConflict: null };
      conversationSyncs.set(sessionId, sync);
    }
    sync.pending = payload;
    sync.hasPending = true;
    sync.failed = false;
    startConversationSync(sessionId, sync);
  };

  const reconcilePendingConflict = async (sessionId: string): Promise<void> => {
    const sync = conversationSyncs.get(sessionId);
    if (!sync || !sync.needsReconcileAfterStream) return;
    while (sync.running) await sync.running;
    if (!sync.needsReconcileAfterStream || !syncBelongsToCurrentUser(sessionId, sync)) return;
    const opGen = getConversationGeneration(sessionId);
    const knownSnapshot = sync.knownSyncedAtConflict ?? new Set<string>(syncedMessageIds.get(sessionId) ?? []);
    const reconciled = await reconcileConversationAfterConflict(sessionId, knownSnapshot, opGen, {
      allowDuringLoading: true,
    });
    if (!reconciled || !syncBelongsToCurrentUser(sessionId, sync) || !isConversationGenerationCurrent(sessionId, opGen)) {
      return;
    }
    sync.needsReconcileAfterStream = false;
    sync.knownSyncedAtConflict = null;
    if (reconciled.keptUnsynced) {
      sync.pending = {
        title: deriveBackendTitle(reconciled.merged),
        messages: serializeBackendMessages(reconciled.merged),
      };
      sync.hasPending = true;
      sync.failed = false;
      startConversationSync(sessionId, sync);
      while (sync.running) await sync.running;
    } else {
      sync.hasPending = false;
      sync.failed = false;
    }
  };

  const flushConversationSync = async (sessionId: string): Promise<boolean> => {
    const sync = conversationSyncs.get(sessionId);
    // 无待同步队列时视作已同步，区分“无待同步内容”与“同步失败”。
    if (!sync) return true;
    while (sync.running) await sync.running;
    if (sync.needsReconcileAfterStream && !useStore.getState().chatLoadingBySession[sessionId]) {
      await reconcilePendingConflict(sessionId);
    }
    return syncBelongsToCurrentUser(sessionId, sync) && !sync.failed && !sync.hasPending && !sync.needsReconcileAfterStream;
  };

  const deleteBackendConversation = (sessionId: string) => {
    bumpConversationGeneration(sessionId);
    sessionVersions.delete(sessionId);
    syncedMessageIds.delete(sessionId);
    pendingDeleteIds.delete(sessionId);
    cancelConversationSync(sessionId);
    if (!sessionId || !canSyncBackendConversation(sessionId)) return;
    void apiClient.deleteConversation(sessionId).catch(() => undefined);
  };

  const deleteBackendMessage = async (
    sessionId: string,
    messageId: string,
  ): Promise<{ ok: boolean; deleted?: boolean; version?: number; status?: number }> => {
    if (!sessionId || !canSyncBackendConversation(sessionId)) return { ok: true };
    const opGen = getConversationGeneration(sessionId);
    const owner = useStore.getState().authIdentity!.userId;
    let sync = conversationSyncs.get(sessionId);
    if (!sync) {
      sync = {
        owner,
        pending: undefined,
        hasPending: false,
        running: null,
        controller: new AbortController(),
        failed: false,
        reconcileRetries: 0,
        needsReconcileAfterStream: false,
        knownSyncedAtConflict: null,
      };
      conversationSyncs.set(sessionId, sync);
    }
    let deleting = pendingDeleteIds.get(sessionId);
    if (!deleting) {
      deleting = new Set<string>();
      pendingDeleteIds.set(sessionId, deleting);
    }
    deleting.add(messageId);
    // 仅从待写快照剔除被删消息 ID，保留等待期间新增的其他待同步消息。
    if (sync.hasPending && sync.pending && Array.isArray(sync.pending.messages)) {
      const remainingMessages = sync.pending.messages.filter(
        (m) => !(m && typeof m === 'object' && String((m as { id?: unknown }).id || '').trim() === messageId),
      );
      sync.pending = { ...sync.pending, messages: remainingMessages };
    }
    const priorRunning = sync.running;
    let resolveLock!: () => void;
    const lockPromise = new Promise<void>((resolve) => {
      resolveLock = resolve;
    });
    sync.running = lockPromise;
    try {
      if (priorRunning) await priorRunning;
      if (!isConversationGenerationCurrent(sessionId, opGen) || !syncBelongsToCurrentUser(sessionId, sync)) {
        return { ok: false };
      }
      const expectedVersion = sessionVersions.get(sessionId);
      const resp = expectedVersion !== undefined
        ? await apiClient.deleteConversationMessage(sessionId, messageId, expectedVersion)
        : await apiClient.deleteConversationMessage(sessionId, messageId);
      if (!isConversationGenerationCurrent(sessionId, opGen) || !syncBelongsToCurrentUser(sessionId, sync)) {
        return { ok: false };
      }
      const nextVersion = (resp?.conversation as Record<string, unknown> | undefined)?.version;
      setSessionVersion(sessionId, nextVersion, { expectedGen: opGen });
      if (resp?.success !== false) {
        syncedMessageIds.get(sessionId)?.delete(messageId);
      }
      return {
        ok: resp?.success !== false,
        deleted: resp?.deleted,
        ...(typeof nextVersion === 'number' ? { version: nextVersion } : {}),
      };
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number }; status?: number } | null)?.response?.status
        ?? (err as { status?: number } | null)?.status;
      return { ok: false, ...(typeof status === 'number' ? { status } : {}) };
    } finally {
      if (isConversationGenerationCurrent(sessionId, opGen)) {
        const currentDeletes = pendingDeleteIds.get(sessionId);
        if (currentDeletes) {
          currentDeletes.delete(messageId);
          if (currentDeletes.size === 0) pendingDeleteIds.delete(sessionId);
        }
      }
      resolveLock();
      if (conversationSyncs.get(sessionId) === sync && sync.running === lockPromise) {
        sync.running = null;
        if (sync.hasPending && !sync.failed && syncBelongsToCurrentUser(sessionId, sync)) {
          startConversationSync(sessionId, sync);
        }
      }
    }
  };
  
  const messageStorageKey = (sessionId: string): string =>
    `${MESSAGES_STORAGE_PREFIX}${String(sessionId || '').trim()}`;
  
  const normalizeLoadedMessages = (
    parsed: Message[],
    options: { preserveLoading?: boolean } = {},
  ): Message[] => {
    if (!Array.isArray(parsed) || parsed.length === 0) return [];
    const messages = parsed.map((m) => {
      const hasReport = Boolean(m.report?.summary?.trim() || m.report?.synthesis_report?.trim() || m.report?.sections?.length);
      const interrupted = !options.preserveLoading && m.role === 'assistant'
        && (m.isLoading || (!m.content?.trim() && !hasReport));
      return {
        ...m,
        ...(Array.isArray(m.blocks) ? { blocks: publicResearchBlocks(m.blocks) } : {}),
        isLoading: options.preserveLoading ? Boolean(m.isLoading) : false,
        ...(interrupted ? { content: m.content?.trim() ? m.content : zh.chat.savedAnswerInterrupted,
          error: zh.chat.savedAnswerInterrupted, canRetry: true } : {}),
      };
    });
    const last = messages.at(-1);
    if (!options.preserveLoading && last?.role === 'user') {
      messages.push({ id: `unanswered:${last.id}`, role: 'assistant', timestamp: last.timestamp + 1,
        content: zh.chat.missingSavedAnswer, error: zh.chat.missingSavedAnswer, canRetry: true, isLoading: false });
    }
    return messages;
  };

  const normalizePersistedMessages = (
    raw: string | null,
    options: { preserveLoading?: boolean } = {},
  ): Message[] => {
    if (!raw) return [];
    try {
      return normalizeLoadedMessages(JSON.parse(raw) as Message[], options);
    } catch {
      return [];
    }
  };
  
  const normalizeConversationSummaries = (raw: string | null): ConversationSummary[] => {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as ConversationSummary[];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((item) => ({
          sessionId: String(item?.sessionId || '').trim(),
          title: String(item?.title || '').trim().slice(0, 20) || zh.chat.newConversation,
          tickers: Array.isArray(item?.tickers) ? item.tickers : [],
          focusSymbol: typeof item?.focusSymbol === 'string' ? item.focusSymbol : undefined,
          runStatus: item?.runStatus,
          answerStatus: item?.answerStatus,
          lastMessagePreview: String(item?.lastMessagePreview || '').trim(),
          messageCount: Math.max(0, Number(item?.messageCount || 0)),
          createdAt: Number(item?.createdAt || Date.now()),
          updatedAt: Number(item?.updatedAt || Date.now()),
        }))
        .filter((item) => item.sessionId)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CONVERSATIONS);
    } catch {
      return [];
    }
  };
  
  const buildConversationSummary = (
    sessionId: string,
    messages: Message[],
    previous?: ConversationSummary,
    options?: { touchUpdatedAt?: number },
  ): ConversationSummary => {
    const visibleMessages = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
    const nonWelcome = visibleMessages.filter((m) => m.id !== WELCOME_MESSAGE.id && m.content.trim());
    const firstUser = nonWelcome.find((m) => m.role === 'user');
    const latest = [...nonWelcome].reverse()[0] || visibleMessages[visibleMessages.length - 1] || WELCOME_MESSAGE;
    const titleSource = firstUser?.content || latest?.content || previous?.title || zh.chat.newConversation;
    const previewSource = latest?.content || previous?.lastMessagePreview || '';
    const createdAt = previous?.createdAt || visibleMessages[0]?.timestamp || Date.now();
    const latestTimestamp = latest?.timestamp || 0;
    const touchedAt = typeof options?.touchUpdatedAt === 'number' && Number.isFinite(options.touchUpdatedAt) && options.touchUpdatedAt > 0
      ? options.touchUpdatedAt
      : 0;
    const preservedUpdatedAt = previous && nonWelcome.length >= previous.messageCount ? (previous.updatedAt || 0) : 0;
    const updatedAt = Math.max(latestTimestamp, preservedUpdatedAt, touchedAt) || previous?.updatedAt || Date.now();
    const lastAnswer = [...messages].reverse().find((message) => message.role === 'assistant' && message.id !== WELCOME_MESSAGE.id);
    const tickers = [...new Set(messages.flatMap((message) => message.tickers ?? []))];
  
    return {
      sessionId,
      title: titleSource.replace(/\s+/g, ' ').trim().slice(0, 20) || zh.chat.newConversation,
      tickers,
      focusSymbol: tickers.length === 1 ? tickers[0] : undefined,
      runStatus: lastAnswer?.isLoading ? 'running' : lastAnswer?.runStatus || (lastAnswer?.error ? 'failed' : undefined),
      answerStatus: lastAnswer?.answerStatus,
      lastMessagePreview: previewSource.replace(/\s+/g, ' ').trim().slice(0, 90),
      messageCount: nonWelcome.length,
      createdAt,
      updatedAt,
    };
  };
  
  const persistConversationSummaries = (summaries: ConversationSummary[]) => {
    const normalized = summaries
      .filter((item) => item.sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_CONVERSATIONS);
    if (typeof window === 'undefined') {
      memoryConversationSummaries = normalized;
      return;
    }
    safeLocalStorageSet(CONVERSATIONS_STORAGE_KEY, JSON.stringify(normalized));
  };
  
  const loadConversationSummaries = (activeSessionId: string, activeMessages: Message[]): ConversationSummary[] => {
    if (typeof window === 'undefined') {
      const bySession = new Map<string, ConversationSummary>();
      for (const item of memoryConversationSummaries) {
        if (!sessionsHaveSameOwner(item.sessionId, activeSessionId)) continue;
        bySession.set(item.sessionId, item);
      }
      for (const [key, raw] of memoryMessageStore.entries()) {
        if (!key.startsWith(MESSAGES_STORAGE_PREFIX)) continue;
        const sid = key.slice(MESSAGES_STORAGE_PREFIX.length).trim();
        if (!sessionsHaveSameOwner(sid, activeSessionId)) continue;
        const messages = normalizePersistedMessages(raw);
        if (sid && messages.length) {
          bySession.set(sid, buildConversationSummary(sid, messages, bySession.get(sid)));
        }
      }
      bySession.set(activeSessionId, buildConversationSummary(activeSessionId, activeMessages, bySession.get(activeSessionId)));
      return Array.from(bySession.values())
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CONVERSATIONS);
    }
  
    const bySession = new Map<string, ConversationSummary>();
    for (const item of normalizeConversationSummaries(window.localStorage.getItem(CONVERSATIONS_STORAGE_KEY))) {
      if (!sessionsHaveSameOwner(item.sessionId, activeSessionId)) continue;
      bySession.set(item.sessionId, item);
    }
  
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(MESSAGES_STORAGE_PREFIX)) continue;
      const sid = key.slice(MESSAGES_STORAGE_PREFIX.length).trim();
      if (!sid || !sessionsHaveSameOwner(sid, activeSessionId)) continue;
      const messages = normalizePersistedMessages(window.localStorage.getItem(key));
      if (!messages.length) continue;
      bySession.set(sid, buildConversationSummary(sid, messages, bySession.get(sid)));
    }
  
    bySession.set(activeSessionId, buildConversationSummary(activeSessionId, activeMessages, bySession.get(activeSessionId)));
    return Array.from(bySession.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_CONVERSATIONS);
  };
  
  const upsertConversationSummary = (
    summaries: ConversationSummary[],
    sessionId: string,
    messages: Message[],
    options?: { touchUpdatedAt?: number },
  ): ConversationSummary[] => {
    const sid = String(sessionId || '').trim();
    if (!sid) return summaries;
    const ownedSummaries = summaries.filter((item) => sessionsHaveSameOwner(item.sessionId, sid));
    const previous = ownedSummaries.find((item) => item.sessionId === sid);
    const next = [
      buildConversationSummary(sid, messages, previous, options),
      ...ownedSummaries.filter((item) => item.sessionId !== sid),
    ].sort((a, b) => b.updatedAt - a.updatedAt);
    persistConversationSummaries(next);
    return next;
  };
  
  const loadMessagesForSession = (
    sessionId: string,
    options: { preserveLoading?: boolean } = {},
  ): Message[] => {
    const sid = String(sessionId || '').trim();
    if (!sid) return [WELCOME_MESSAGE];
    const storageKey = messageStorageKey(sid);
    if (typeof window === 'undefined') {
      const scoped = normalizePersistedMessages(memoryMessageStore.get(storageKey) || null, options);
      if (scoped.length > 0) return scoped;
      return [WELCOME_MESSAGE];
    }

    const raw = window.localStorage.getItem(storageKey);
    const cached = memoryMessageCache.get(storageKey);
    if (cached && cached.localRaw === raw) {
      const hydrated = normalizeLoadedMessages(cached.messages, options);
      if (hydrated.length > 0) return hydrated;
    } else if (cached) {
      memoryMessageCache.delete(storageKey);
    }

    const scoped = normalizePersistedMessages(raw, options);
    if (scoped.length > 0) return scoped;
    return [WELCOME_MESSAGE];
  };
  
  const getInitialMessages = (sessionId: string): Message[] => {
    return loadMessagesForSession(sessionId);
  };
  
  /** 本地是否仅有「欢迎语 / 空」——据此判断要不要回后端找回历史。 */
  const isEmptyLocalHistory = (messages: Message[]): boolean => {
    if (!messages.length) return true;
    return messages.every((m) => m.id === WELCOME_MESSAGE.id);
  };
  
  const needsBackendHistory = (messages: Message[]): boolean => isEmptyLocalHistory(messages)
    || messages.some((message) => message.serverPayloadPending === true
      || message.error === zh.chat.savedAnswerInterrupted
      || message.error === zh.chat.missingSavedAnswer);

  let conversationListRequest: AbortController | undefined;
  const cancelConversationList = () => {
    conversationListRequest?.abort();
    conversationListRequest = undefined;
  };

  const refreshConversationSummaries = async () => {
    const initial = useStore.getState();
    if (!initial.authIdentity || conversationListRequest) return;
    const identity = initial.authIdentity;
    const previousIds = new Set(initial.conversationSummaries.map((item) => item.sessionId));
    const controller = new AbortController();
    conversationListRequest = controller;
    const isCurrent = () => !controller.signal.aborted && useStore.getState().authIdentity?.userId === identity.userId;
    useStore.setState({ conversationListStatus: 'loading' });
    try {
      const items = await apiClient.listConversationSummaries(controller.signal);
      if (!isCurrent()) return;
      const state = useStore.getState();
      const merged = new Map(state.conversationSummaries.map((item) => [item.sessionId, item]));
      for (const item of items) {
        const sid = typeof item?.session_id === 'string' ? item.session_id : '';
        if (!sessionBelongsToIdentity(sid, identity) || (previousIds.has(sid) && !merged.has(sid))) continue;
        // 其他设备上的「研究中」可以由服务端终态推进，本机正在接收或删除的消息仍以本机操作为准。
        if (state.chatLoadingBySession[sid] || pendingDeleteIds.has(sid)) continue;
        const messages = Array.isArray(item.messages) ? item.messages.filter((message) => message?.id !== WELCOME_MESSAGE.id) : undefined;
        const count = messages?.length ?? Number(item.message_count);
        const updatedAt = Number(item.updated_at) * 1000;
        if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(updatedAt) || updatedAt <= 0) continue;
        const createdAt = Number(item.created_at) * 1000 || updatedAt;
        const previous = merged.get(sid);
        const title = typeof item.title === 'string' && item.title.trim() ? item.title : zh.chat.newConversation;
        const focusSymbol = typeof item.current_focus === 'string' ? item.current_focus.trim().toUpperCase() : undefined;
        const summary: ConversationSummary = {
          sessionId: sid, title,
          messageCount: count, createdAt, updatedAt,
          lastMessagePreview: typeof item.last_message_preview === 'string' ? item.last_message_preview : '',
          tickers: [...new Set([...(previous?.tickers ?? []), ...extractTickers(title), ...(focusSymbol ? [focusSymbol] : [])])],
          focusSymbol,
          runStatus: typeof item.run_status === 'string' ? item.run_status : undefined,
          answerStatus: typeof item.answer_status === 'string' ? item.answer_status : undefined,
        };
        if (!previous?.messageCount || summary.updatedAt > previous.updatedAt) merged.set(sid, summary);
      }
      const summaries = [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      persistConversationSummaries(summaries);
      useStore.setState({ conversationSummaries: summaries, conversationListStatus: 'ready' });
    } catch {
      if (isCurrent()) useStore.setState({ conversationListStatus: 'error' });
    } finally {
      if (conversationListRequest === controller) conversationListRequest = undefined;
    }
  };
  
  /** 把后端 sanitize 过的消息行（{id, role, content, timestamp}）还原为 Message。 */
  const deserializeBackendMessages = (raw: unknown): Message[] => {
    if (!Array.isArray(raw)) return [];
    const out: Message[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const role = String(row.role || '').trim();
      const content = String(row.content || '');
      if ((role !== 'user' && role !== 'assistant') || (!content.trim() && role === 'user')) continue;
      // 历史快照不是实时运行凭据；先停下旧计时，再按run接口确认真实状态。
      const pending = role === 'assistant' && (row.isLoading === true || row.answer_status === 'running'
        || row.run_status === 'running' || (!content.trim() && !row.report));
      const placeholder = !content.trim() || /^正在生成回答[.…\s]*$/.test(content);
      const parsedUsage = parseServerContextUsage(row.context_usage);
      const rawCheckpoint = row.compaction_checkpoint;
      const compactionCheckpoint = rawCheckpoint && typeof rawCheckpoint === 'object'
        && typeof (rawCheckpoint as Record<string, unknown>).covered_through_message_id === 'string'
        ? rawCheckpoint as Message['compactionCheckpoint']
        : undefined;
      out.push({
        id: String(row.id || '') || `srv-${Date.now()}-${out.length}`,
        role: role as Message['role'],
        content: pending && placeholder ? zh.chat.savedAnswerInterrupted : content,
        timestamp: typeof row.timestamp === 'number' ? row.timestamp : Date.now(),
        runId: typeof row.run_id === 'string' ? row.run_id : undefined,
        tickers: Array.isArray(row.tickers) ? row.tickers : undefined,
        followups: Array.isArray(row.followups) ? row.followups : undefined,
        researchRef: row.research_ref as Message['researchRef'],
        ...(Array.isArray(row.blocks) ? { blocks: publicResearchBlocks(row.blocks) } : {}),
        ...(row.review_revision && typeof row.review_revision === 'object'
          ? { reviewRevision: row.review_revision as Message['reviewRevision'] } : {}),
        ...(row.has_transient_images === true ? { hasTransientImages: true } : {}),
        ...(parsedUsage ? { contextUsage: parsedUsage } : {}),
        ...(compactionCheckpoint ? { compactionCheckpoint } : {}),
        thinking: Array.isArray(row.thinking) ? row.thinking : undefined,
        evidence_pool: Array.isArray(row.evidence_pool) ? row.evidence_pool : undefined,
        priceLevels: Array.isArray(row.price_levels) ? row.price_levels : undefined,
        runStatus: typeof row.run_status === 'string' ? row.run_status : undefined,
        ...(hasMissingSources(row.quality) ? { missingSources: true } : {}),
        answerStatus: typeof row.answer_status === 'string' ? row.answer_status : undefined,
        replyTo: typeof row.reply_to === 'string' ? row.reply_to : undefined,
        isLoading: false,
        canRetry: pending || row.canRetry === true,
        report: row.report && typeof row.report === 'object' ? row.report as Message['report'] : undefined,
        ...(row.error ? { error: String(row.error), canRetry: row.canRetry === true } : {}),
        ...(pending ? { error: zh.chat.savedAnswerInterrupted, canRetry: true } : {}),
      });
    }
    return out;
  };
  
  /**
   * 恢复空历史或未保存的回答；只替换同一问题的已完成快照，不覆盖新消息或正在生成的内容。
   */
  const hydrateMessagesFromBackend = async (sessionId: string): Promise<Message[] | undefined> => {
    const sid = String(sessionId || '').trim();
    if (!sid || !canSyncBackendConversation(sid)) return;
    const ownerId = useStore.getState().authIdentity?.userId;
    const opGen = getConversationGeneration(sid);
    const originalMessages = useStore.getState().messages;
    recoverPendingRun(sid);
    return apiClient
      .getConversation(sid)
      .then((resp) => {
        const state = useStore.getState();
        if (
          state.authIdentity?.userId !== ownerId
          || !isConversationGenerationCurrent(sid, opGen)
          || !canSyncBackendConversation(sid)
          || (resp.session_id && resp.session_id !== sid)
          || state.sessionId !== sid
          || state.chatLoadingBySession[sid]
        ) {
          return;
        }
        const conversation = resp?.conversation as Record<string, unknown> | undefined;
        if (!setSessionVersion(sid, conversation?.version, { expectedGen: opGen }) && conversation?.version !== undefined) {
          return;
        }
        let restored = deserializeBackendMessages(conversation?.messages);
        recordSyncedMessageIds(sid, restored, opGen);
        if (!restored.length) return [];
        const syncContextUsage = (msgs: Message[]) => {
          const latestUsage = [...msgs].reverse().find((item) => item.contextUsage)?.contextUsage;
          if (latestUsage) useContextUsageStore.getState().setSessionUsage(sid, latestUsage);
        };
        const patchPendingOnly = (): boolean => {
          if (!state.messages.some((item) => item.serverPayloadPending === true)) return false;
          const restoredById = new Map(restored.map((item) => [item.id, item]));
          let changed = false;
          const patched = state.messages.map((item) => {
            if (item.serverPayloadPending !== true) return item;
            const serverItem = restoredById.get(item.id);
            if (!serverItem) return item;
            const hasServerHeavy = Boolean(
              serverItem.blocks?.length || serverItem.report || serverItem.thinking?.length
              || serverItem.evidence_pool?.length || serverItem.priceLevels?.length
              || serverItem.contextUsage || serverItem.compactionCheckpoint,
            );
            if (!hasServerHeavy) return item;
            changed = true;
            const merged: Message = {
              ...item,
              ...serverItem,
              error: serverItem.error ?? item.error,
              ...(item.hasTransientImages || serverItem.hasTransientImages ? { hasTransientImages: true } : {}),
            };
            delete merged.serverPayloadPending;
            return merged;
          });
          if (!changed) return false;
          persistMessages(patched, sid, { syncBackend: false });
          useStore.setState({
            messages: patched,
            conversationSummaries: upsertConversationSummary(state.conversationSummaries, sid, patched),
          });
          syncContextUsage(patched);
          return true;
        };
        if (state.messages !== originalMessages) {
          patchPendingOnly();
          return restored;
        }
        let canReplaceAll = true;
        if (!isEmptyLocalHistory(state.messages)) {
          const lastUser = [...state.messages].reverse().find((message) => message.role === 'user');
          const index = restored.findIndex((message) => message.role === 'user' && message.id === lastUser?.id);
          if (index < 0 || restored[index].content !== lastUser?.content) {
            canReplaceAll = false;
          } else {
            let answer = restored[index + 1];
            if (answer?.role === 'user') {
              // 旧客户端缺少消息 ID 时，服务器在同文旧问题后写入带 run 绑定的标准问题/回答。
              // 尾部必须全部是同文、已完成且逐轮绑定的配对；保留每个真实 run，只合并旧副本。
              const tail = restored.slice(index + 1);
              if (lastUser?.runId || restored[index].runId || tail.length < 2 || tail.length % 2 !== 0) {
                canReplaceAll = false;
              } else {
                for (let offset = 0; offset < tail.length; offset += 2) {
                  const canonicalUser = tail[offset];
                  const canonicalAnswer = tail[offset + 1];
                  if (canonicalUser.role !== 'user' || canonicalUser.id === lastUser?.id
                    || canonicalUser.content !== lastUser?.content || !canonicalUser.runId
                    || canonicalAnswer.role !== 'assistant' || canonicalAnswer.runId !== canonicalUser.runId
                    || canonicalAnswer.replyTo !== canonicalUser.id || canonicalAnswer.isLoading || canonicalAnswer.error
                    || canonicalAnswer.content === zh.chat.savedAnswerInterrupted
                    || canonicalAnswer.content === zh.chat.missingSavedAnswer) {
                    canReplaceAll = false;
                    break;
                  }
                }
                if (canReplaceAll) {
                  answer = tail[1];
                  restored = [...restored.slice(0, index), ...restored.slice(index + 1)];
                }
              }
            }
            if (canReplaceAll && (index < 0 || answer?.role !== 'assistant'
              || (!answer.runId && (answer.content === zh.chat.savedAnswerInterrupted || answer.content === zh.chat.missingSavedAnswer)))) {
              canReplaceAll = false;
            }
          }
        }
        if (!canReplaceAll) {
          patchPendingOnly();
          return restored;
        }
  
        const localById = new Map(state.messages.map((message) => [message.id, message]));
        const recovered = restored.map((message) => {
          const local = localById.get(message.id);
          const merged: Message = {
            ...local,
            ...message,
            error: message.error,
            ...(local?.hasTransientImages || message.hasTransientImages ? { hasTransientImages: true } : {}),
          };
          delete merged.serverPayloadPending;
          return merged;
        });
        persistMessages(recovered, sid, { syncBackend: false });
        useStore.setState({
          messages: recovered,
          conversationSummaries: upsertConversationSummary(
            state.conversationSummaries,
            sid,
            recovered,
          ),
        });
        syncContextUsage(recovered);
        recoverPendingRun(sid);
        return recovered;
      })
      .catch(() => undefined);
  };
  
  const recoverPendingRun = (sessionId: string): void => {
    const initial = useStore.getState();
    if (initial.sessionId !== sessionId || initial.chatLoadingBySession[sessionId] || !initial.authIdentity) return;
    const pendingMessages = [...initial.messages].reverse().filter((message) => message.role === 'assistant'
      && message.runId && (message.error === zh.chat.savedAnswerInterrupted || message.isLoading));
    if (!pendingMessages.length) return;
    const owner = initial.authIdentity.userId;
    const controller = new AbortController();
    initial.setSessionLoading(sessionId, true);
    initial.setSessionAbortController(sessionId, controller);
    initial.setStatus(zh.chat.recoveringAnswer);
    const stillOwned = () => useStore.getState().authIdentity?.userId === owner && !controller.signal.aborted;
    void (async () => {
      try {
        for (const pending of pendingMessages) {
          const runId = pending.runId!;
          const recoveryStartedAt = Date.now();
          try {
            while (stillOwned()) {
              const run = await apiClient.getExecutionRun(runId, controller.signal);
              if (!stillOwned()) return;
              const result = run.result;
              if (run.status !== 'running') {
                const message = result?.assistant_message;
                const content = typeof message?.content === 'string' ? message.content
                  : typeof result?.response === 'string' ? result.response : zh.chat.savedAnswerInterrupted;
                const completed = result?.type === 'done' && run.status === 'completed';
                const current = useStore.getState();
                const localMessages = current.sessionId === sessionId ? current.messages
                  : loadMessagesForSession(sessionId, { preserveLoading: true });
                const localBlocks = localMessages.find((row) => row.id === pending.id)?.blocks;
                const blocks = Array.isArray(message?.blocks) ? message.blocks
                  : Array.isArray(result?.blocks) ? result.blocks : localBlocks;
                const parsedUsage = parseServerContextUsage(result?.metrics?.context_usage ?? message?.context_usage);
                if (parsedUsage) useContextUsageStore.getState().setSessionUsage(sessionId, parsedUsage);
                const completedAt = typeof run.completed_at === 'number' && run.completed_at > 0
                  ? Math.max(run.completed_at * 1000, Date.now())
                  : Date.now();
                useStore.getState().updateMessageInSession(sessionId, pending.id, {
                  id: run.assistant_message_id || pending.id, content, isLoading: false,
                  timestamp: typeof run.created_at === 'number' && run.created_at > 0 ? run.created_at * 1000 : pending.timestamp,
                  missingSources: hasMissingSources((result as { quality?: unknown } | undefined)?.quality),
                  ...(result?.has_transient_images === true || message?.has_transient_images === true || pending.hasTransientImages ? { hasTransientImages: true } : {}),
                  ...(parsedUsage ? { contextUsage: parsedUsage } : {}),
                  ...(message?.compaction_checkpoint ? { compactionCheckpoint: message.compaction_checkpoint } : result?.compaction_checkpoint ? { compactionCheckpoint: result.compaction_checkpoint } : {}),
                  runStatus: run.status, answerStatus: message?.answer_status || result?.answer_status,
                  ...(Array.isArray(blocks) ? { blocks: publicResearchBlocks(blocks) } : {}),
                  reviewRevision: message?.review_revision || result?.review_revision || pending.reviewRevision,
                  tickers: message?.tickers ?? result?.tickers ?? pending.tickers,
                  followups: message?.followups ?? result?.followups ?? pending.followups,
                  researchRef: message?.research_ref ?? result?.research_ref ?? pending.researchRef,
                  thinking: message?.thinking || result?.thinking,
                  evidence_pool: message?.evidence_pool || result?.evidence_pool,
                  priceLevels: message?.price_levels || result?.price_levels,
                  report: message?.report || result?.report || result?.blocked_report,
                  error: completed ? undefined : String(message?.error || content),
                  canRetry: !completed || message?.canRetry === true || result?.quality_blocked === true,
                }, { syncBackend: false, completedAt });
                const latestStore = useStore.getState();
                const currentPath = typeof window !== 'undefined' ? (window.location?.pathname || '') : '';
                const viewingRecovered = latestStore.sessionId === sessionId
                  && (!currentPath || currentPath === '/' || currentPath.startsWith('/chat'));
                if (run.status !== 'cancelled' && !viewingRecovered) {
                  latestStore.markSessionUnread(sessionId);
                }
                break;
              }
              const runStartedAt = typeof run.created_at === 'number' && run.created_at > 0 ? run.created_at * 1000 : recoveryStartedAt;
              useStore.getState().updateMessageInSession(sessionId, pending.id, {
                isLoading: true, runStatus: 'running', error: undefined, canRetry: false,
                timestamp: runStartedAt,
              }, { syncBackend: false });
              await new Promise<void>((resolve) => {
                const timer = setTimeout(() => { controller.signal.removeEventListener('abort', stop); resolve(); }, 1500);
                const stop = () => { clearTimeout(timer); resolve(); };
                controller.signal.addEventListener('abort', stop, { once: true });
              });
            }
          } catch {
            if (stillOwned()) useStore.getState().updateMessageInSession(sessionId, pending.id, {
              isLoading: false, error: zh.chat.savedAnswerInterrupted, canRetry: true,
              runStatus: 'interrupted',
            }, { syncBackend: false });
          }
          if (!stillOwned()) return;
        }
      } finally {
        const current = useStore.getState();
        if (current.authIdentity?.userId === owner && current.abortControllersBySession[sessionId] === controller) {
          current.setSessionLoading(sessionId, false);
          current.setSessionAbortController(sessionId, null);
          if (current.sessionId === sessionId) current.setStatus(null);
        }
      }
    })();
  };
  
  const persistMessages = (
    messages: Message[],
    sessionId: string,
    options: { syncBackend?: boolean } = {},
  ) => {
    const sid = String(sessionId || '').trim();
    if (!sid) return;
    const syncBackend = options.syncBackend !== false;
    const toSave = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-MAX_PERSISTED_MESSAGES);
    const storageKey = messageStorageKey(sid);
    if (typeof window === 'undefined') {
      memoryMessageStore.set(storageKey, JSON.stringify(toSave));
    } else {
      // 彻底禁止把 SVG / 图表 blocks / report / thinking / evidence_pool 写入 localStorage；
      // 同标签页切换从内存缓存无损读取，刷新后由服务端 PostgreSQL 回填重字段。
      const lightweight = toSave.map(stripHeavyMessageFields);
      const serialized = JSON.stringify(lightweight);
      let writtenRaw: string | null = null;
      if (serialized.length <= 262_144 && safeLocalStorageSet(storageKey, serialized)) {
        writtenRaw = serialized;
      } else {
        const compact = JSON.stringify(lightweight.map(
          ({ id, role, content, timestamp, isLoading, error, canRetry, serverPayloadPending, hasTransientImages, runId, replyTo, runStatus, answerStatus, contextUsage, compactionCheckpoint }) => ({
            id, role, content, timestamp, isLoading, error, canRetry,
            ...(serverPayloadPending ? { serverPayloadPending: true } : {}),
            ...(hasTransientImages ? { hasTransientImages: true } : {}),
            ...(runId ? { runId } : {}),
            ...(replyTo ? { replyTo } : {}),
            ...(runStatus ? { runStatus } : {}),
            ...(answerStatus ? { answerStatus } : {}),
            ...(contextUsage ? { contextUsage } : {}),
            ...(compactionCheckpoint ? { compactionCheckpoint } : {}),
          }),
        ));
        if (compact.length <= 262_144 && safeLocalStorageSet(storageKey, compact)) {
          writtenRaw = compact;
        } else {
          try { window.localStorage.removeItem(storageKey); } catch { /* 后端同步不依赖本地存储是否可用。 */ }
        }
      }
      setMemoryMessageCache(storageKey, writtenRaw, toSave);
    }
    if (syncBackend) createBackendConversation(sid, toSave);
  };
  
  const appendMessageForSession = (messages: Message[], message: Message): Message[] => {
    return [...messages, message];
  };
  
  const patchMessageForSession = (
    messages: Message[],
    id: string,
    patch: Partial<Message>,
  ): Message[] => {
    return messages.map((m) => (m.id === id ? { ...m, ...patch } : m));
  };
  
  const clearPersistedMessages = (sessionId: string) => {
    const sid = String(sessionId || '').trim();
    if (!sid) return;
    const storageKey = messageStorageKey(sid);
    memoryMessageCache.delete(storageKey);
    if (typeof window === 'undefined') {
      memoryMessageStore.delete(storageKey);
      return;
    }
    window.localStorage.removeItem(storageKey);
  };
  
  const clearPersistedConversation = (sessionId: string) => {
    const sid = String(sessionId || '').trim();
    if (!sid) return;
    const storageKey = messageStorageKey(sid);
    memoryMessageCache.delete(storageKey);
    if (typeof window === 'undefined') {
      memoryMessageStore.delete(storageKey);
      return;
    }
    window.localStorage.removeItem(storageKey);
  };
  return { WELCOME_MESSAGE, conversationSyncs, cancelConversationSync, createBackendConversation, flushConversationSync, deleteBackendConversation, deleteBackendMessage, reconcileConversationAfterConflict, reconcilePendingConflict, markConversationMessagesSynced, getKnownSyncedIdsForDelete, getConversationGeneration, isConversationGenerationCurrent, getSessionVersion, setSessionVersion, loadConversationSummaries, refreshConversationSummaries, cancelConversationList, upsertConversationSummary, loadMessagesForSession, getInitialMessages, needsBackendHistory, hydrateMessagesFromBackend, persistMessages, persistConversationSummaries, appendMessageForSession, patchMessageForSession, clearPersistedMessages, clearPersistedConversation };
};

export type ConversationServices = ReturnType<typeof createConversationServices>;
