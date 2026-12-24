import type { StateCreator } from 'zustand';
import type { AppState } from './stateTypes';
import type { ConversationServices } from './conversationPersistence';
import { sessionBelongsToIdentity, buildNewConversationSessionId, ownedSessionOrFallback } from './sessionIdentity';
import { EMPTY_CHAT_SESSION_STATUS, statusForSession, createInitialAgentStatuses } from './chatSession';
import { cancelPersist, flushPersist } from './persistScheduler';
import { safeLocalStorageSet } from './storage';
import { useContextUsageStore } from './contextUsage';

export type ConversationsSlice = Pick<AppState, "conversationSummaries" | "conversationListStatus" | "refreshConversationSummaries" | "sessionId" | "flushConversationSync" | "setConversationVersion" | "getConversationVersion" | "getConversationGeneration" | "markConversationMessagesSynced" | "reconcilePendingConflict" | "clearConversationContext" | "startNewChat" | "setSessionId" | "selectConversation" | "deleteConversation">;

export const createConversationsSlice = (services: ConversationServices, initialSessionId: string): StateCreator<AppState, [], [], ConversationsSlice> => (set, get) => {
  const useStore = { getState: get, setState: set };
  const { WELCOME_MESSAGE, cancelConversationSync, createBackendConversation, flushConversationSync, deleteBackendConversation, getSessionVersion, setSessionVersion, getConversationGeneration, markConversationMessagesSynced, reconcilePendingConflict, loadConversationSummaries, upsertConversationSummary, loadMessagesForSession, getInitialMessages, needsBackendHistory, hydrateMessagesFromBackend, persistConversationSummaries, clearPersistedConversation } = services;
  return {
conversationSummaries: loadConversationSummaries(initialSessionId, getInitialMessages(initialSessionId)),
conversationListStatus: 'idle',
refreshConversationSummaries: services.refreshConversationSummaries,

sessionId: initialSessionId,

flushConversationSync,

setConversationVersion: (sessionId, version) => setSessionVersion(sessionId, version),

getConversationVersion: (sessionId) => getSessionVersion(sessionId),

getConversationGeneration: (sessionId) => getConversationGeneration(sessionId),

markConversationMessagesSynced: (sessionId, options) => markConversationMessagesSynced(sessionId, options),

reconcilePendingConflict: (sessionId) => reconcilePendingConflict(sessionId),

clearConversationContext: () => {
    const previousSessionId = useStore.getState().sessionId;
    flushPersist(previousSessionId);
    return set((state) => {
      const activeController = state.abortControllersBySession[state.sessionId] || state.abortController;
      activeController?.abort();
      cancelPersist(state.sessionId);
      cancelConversationSync(state.sessionId);
      const hasContent = state.messages.some((m) => m.id !== WELCOME_MESSAGE.id);
      const nextSessionId = buildNewConversationSessionId(state.authIdentity);
      safeLocalStorageSet('finsight-session-id', nextSessionId);
      useContextUsageStore.getState().clearSessionUsage(nextSessionId);
      // 旧会话保留在历史列表与存储中，不向旧 sessionId 发送空消息覆盖，防止刷新或研究恢复回流旧数据；
      // 新建空页不预发空 POST，等用户实际提问后再创建权威会话记录。
      const baseSummaries = hasContent
        ? upsertConversationSummary(state.conversationSummaries, state.sessionId, state.messages)
        : state.conversationSummaries;
      const conversationSummaries = upsertConversationSummary(baseSummaries, nextSessionId, [WELCOME_MESSAGE]);
      return {
        sessionId: nextSessionId,
        messages: [WELCOME_MESSAGE],
        conversationSummaries,
        isChatLoading: false,
        chatLoadingBySession: {
          ...state.chatLoadingBySession,
          [state.sessionId]: false,
          [nextSessionId]: false,
        },
        chatStatusBySession: {
          ...state.chatStatusBySession,
          [state.sessionId]: EMPTY_CHAT_SESSION_STATUS,
          [nextSessionId]: EMPTY_CHAT_SESSION_STATUS,
        },
        statusMessage: null,
        statusSince: null,
        executionProgress: null,
        currentStep: null,
        abortController: null,
        abortControllersBySession: {
          ...state.abortControllersBySession,
          [state.sessionId]: null,
          [nextSessionId]: null,
        },
        currentTicker: null,
        draft: '',
        draftBySession: {
          ...state.draftBySession,
          [nextSessionId]: '',
        },
        agentLogs: [],
        agentStatuses: createInitialAgentStatuses(),
        rawEvents: [],
        requestMetrics: {
          llmTotalCalls: 0,
          toolTotalCalls: 0,
          updatedAt: null,
        },
      };
    });
  },

startNewChat: () => {
    // FE-01：切走前把当前会话 pending 的去抖写盘落定（此刻 state 仍指向旧会话，能正确落盘）
    flushPersist(useStore.getState().sessionId);
    return set((state) => {
      const nextSessionId = buildNewConversationSessionId(state.authIdentity);
      safeLocalStorageSet('finsight-session-id', nextSessionId);
      createBackendConversation(nextSessionId, [WELCOME_MESSAGE]);
      const conversationSummaries = upsertConversationSummary(
        state.conversationSummaries,
        nextSessionId,
        [WELCOME_MESSAGE],
      );
      const sessionStatus = statusForSession(state.chatStatusBySession, nextSessionId);
      return {
        sessionId: nextSessionId,
        messages: [WELCOME_MESSAGE],
        conversationSummaries,
        isChatLoading: Boolean(state.chatLoadingBySession[nextSessionId]),
        statusMessage: sessionStatus.statusMessage,
        statusSince: sessionStatus.statusSince,
        executionProgress: sessionStatus.executionProgress,
        currentStep: sessionStatus.currentStep,
        abortController: state.abortControllersBySession[nextSessionId] || null,
        currentTicker: null,
        draft: state.draftBySession[nextSessionId] || '',
        agentLogs: [],
        agentStatuses: createInitialAgentStatuses(),
        rawEvents: [],
        requestMetrics: {
          llmTotalCalls: 0,
          toolTotalCalls: 0,
          updatedAt: null,
        },
      };
    });
  },

setSessionId: (sessionId) => {
    let needHydrate = false;
    let hydrateSid = '';
    set((state) => {
      const normalized = ownedSessionOrFallback(sessionId, state.authIdentity);
      const messages = loadMessagesForSession(normalized, { preserveLoading: Boolean(state.chatLoadingBySession[normalized]) });
      safeLocalStorageSet('finsight-session-id', normalized);
      const latestUsage = [...messages].reverse().find((item) => item.contextUsage)?.contextUsage;
      if (latestUsage) useContextUsageStore.getState().setSessionUsage(normalized, latestUsage);
      // 空历史或中断回答只读取服务器快照，不能用旧本地内容覆盖它。
      if (needsBackendHistory(messages) && !state.chatLoadingBySession[normalized]) {
        needHydrate = true;
        hydrateSid = normalized;
      }
      const sessionStatus = statusForSession(state.chatStatusBySession, normalized);
      const nextUnread = state.unreadBySession[normalized]
        ? Object.fromEntries(Object.entries(state.unreadBySession).filter(([key]) => key !== normalized))
        : state.unreadBySession;
      return {
        sessionId: normalized,
        messages,
        unreadBySession: nextUnread,
        conversationSummaries: needHydrate && state.conversationSummaries.some((item) => item.sessionId === normalized && item.messageCount > 0)
          ? state.conversationSummaries : upsertConversationSummary(state.conversationSummaries, normalized, messages),
        isChatLoading: Boolean(state.chatLoadingBySession[normalized]),
        statusMessage: sessionStatus.statusMessage,
        statusSince: sessionStatus.statusSince,
        executionProgress: sessionStatus.executionProgress,
        currentStep: sessionStatus.currentStep,
        abortController: state.abortControllersBySession[normalized] || null,
        draft: state.draftBySession[normalized] || '',
      };
    });
    if (needHydrate) hydrateMessagesFromBackend(hydrateSid);
  },

selectConversation: (sessionId) => {
    // FE-01：切走前先把旧会话的 pending 去抖写盘落定，防止读到半新半旧
    flushPersist(useStore.getState().sessionId);
    let needHydrate = false;
    let hydrateSid = '';
    set((state) => {
      const normalized = String(sessionId || '').trim();
      if (!normalized || !sessionBelongsToIdentity(normalized, state.authIdentity)) return {};
      const messages = loadMessagesForSession(normalized, { preserveLoading: Boolean(state.chatLoadingBySession[normalized]) });
      safeLocalStorageSet('finsight-session-id', normalized);
      const latestUsage = [...messages].reverse().find((item) => item.contextUsage)?.contextUsage;
      if (latestUsage) useContextUsageStore.getState().setSessionUsage(normalized, latestUsage);
      if (needsBackendHistory(messages) && !state.chatLoadingBySession[normalized]) {
        needHydrate = true;
        hydrateSid = normalized;
      }
      const sessionStatus = statusForSession(state.chatStatusBySession, normalized);
      const nextUnread = state.unreadBySession[normalized]
        ? Object.fromEntries(Object.entries(state.unreadBySession).filter(([key]) => key !== normalized))
        : state.unreadBySession;
      return {
        sessionId: normalized,
        messages,
        unreadBySession: nextUnread,
        conversationSummaries: needHydrate && state.conversationSummaries.some((item) => item.sessionId === normalized && item.messageCount > 0)
          ? state.conversationSummaries : upsertConversationSummary(state.conversationSummaries, normalized, messages),
        isChatLoading: Boolean(state.chatLoadingBySession[normalized]),
        statusMessage: sessionStatus.statusMessage,
        statusSince: sessionStatus.statusSince,
        executionProgress: sessionStatus.executionProgress,
        currentStep: sessionStatus.currentStep,
        abortController: state.abortControllersBySession[normalized] || null,
        currentTicker: null,
        draft: state.draftBySession[normalized] || '',
        agentLogs: [],
        agentStatuses: createInitialAgentStatuses(),
        rawEvents: [],
        requestMetrics: {
          llmTotalCalls: 0,
          toolTotalCalls: 0,
          updatedAt: null,
        },
      };
    });
    if (needHydrate) hydrateMessagesFromBackend(hydrateSid);
  },

deleteConversation: (sessionId) =>
    set((state) => {
      const normalized = String(sessionId || '').trim();
      if (!normalized || !sessionBelongsToIdentity(normalized, state.authIdentity)) return {};
      if (normalized === state.sessionId) {
        const activeController = state.abortControllersBySession[normalized] || state.abortController;
        activeController?.abort();
      }
      cancelPersist(normalized); // FE-01：丢弃 pending 写盘，防止定时器把已删会话写回
      cancelConversationSync(normalized);
      deleteBackendConversation(normalized);
      clearPersistedConversation(normalized);
      const remaining = state.conversationSummaries
        .filter((item) => item.sessionId !== normalized)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const nextSessionId = normalized === state.sessionId
        ? (remaining[0]?.sessionId || buildNewConversationSessionId(state.authIdentity))
        : state.sessionId;
      const nextMessages = normalized === state.sessionId
        ? loadMessagesForSession(nextSessionId)
        : state.messages;
      const nextSummaries = remaining.length > 0 || nextSessionId === state.sessionId
        ? remaining
        : upsertConversationSummary([], nextSessionId, nextMessages);
      persistConversationSummaries(nextSummaries);
      safeLocalStorageSet('finsight-session-id', nextSessionId);
      if (normalized === state.sessionId && nextSessionId !== normalized) {
        createBackendConversation(nextSessionId, nextMessages);
      }
      const nextSessionStatus = statusForSession(state.chatStatusBySession, nextSessionId);
      const pendingChatHandoffContextBySession = { ...state.pendingChatHandoffContextBySession };
      delete pendingChatHandoffContextBySession[normalized];
      const nextUnread = { ...state.unreadBySession };
      delete nextUnread[normalized];
      if (normalized === state.sessionId) delete nextUnread[nextSessionId];
      return {
        sessionId: nextSessionId,
        messages: nextMessages,
        unreadBySession: nextUnread,
        conversationSummaries: nextSummaries,
        isChatLoading: normalized === state.sessionId ? Boolean(state.chatLoadingBySession[nextSessionId]) : state.isChatLoading,
        chatLoadingBySession: {
          ...state.chatLoadingBySession,
          [normalized]: false,
        },
        chatStatusBySession: {
          ...state.chatStatusBySession,
          [normalized]: EMPTY_CHAT_SESSION_STATUS,
        },
        statusMessage: normalized === state.sessionId ? nextSessionStatus.statusMessage : state.statusMessage,
        statusSince: normalized === state.sessionId ? nextSessionStatus.statusSince : state.statusSince,
        executionProgress: normalized === state.sessionId ? nextSessionStatus.executionProgress : state.executionProgress,
        currentStep: normalized === state.sessionId ? nextSessionStatus.currentStep : state.currentStep,
        abortController: normalized === state.sessionId ? (state.abortControllersBySession[nextSessionId] || null) : state.abortController,
        abortControllersBySession: {
          ...state.abortControllersBySession,
          [normalized]: null,
        },
        currentTicker: normalized === state.sessionId ? null : state.currentTicker,
        draft: normalized === state.sessionId ? (state.draftBySession[nextSessionId] || '') : state.draft,
        draftBySession: {
          ...state.draftBySession,
          [normalized]: '',
        },
        pendingChatHandoffContextBySession,
        agentLogs: normalized === state.sessionId ? [] : state.agentLogs,
        agentStatuses: normalized === state.sessionId ? createInitialAgentStatuses() : state.agentStatuses,
        rawEvents: normalized === state.sessionId ? [] : state.rawEvents,
      };
    })
  };
};
