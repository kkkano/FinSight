import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../types';

vi.mock('../api/client', () => ({ apiClient: {
  createConversation: vi.fn().mockResolvedValue({ success: true }),
  getConversation: vi.fn().mockResolvedValue({ success: true }),
  deleteConversation: vi.fn().mockResolvedValue({ success: true }),
  getExecutionRun: vi.fn(),
} }));
vi.mock('../api/http', () => ({ buildAuthHeaders: vi.fn().mockResolvedValue({ Authorization: 'Bearer fixture-token' }) }));

const owner = 'persistence-fixture-owner';
const session = `public:${owner}:snapshot`;
let values: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  values = new Map([['finsight-session-id', 'public:anonymous:snapshot']]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
  vi.stubGlobal('window', { localStorage: storage, addEventListener: vi.fn(), matchMedia: () => ({ matches: false }) });
  vi.stubGlobal('document', { documentElement: { classList: { toggle: vi.fn() } } });
});

afterEach(async () => {
  const { flushPersist } = await import('./persistScheduler');
  flushPersist();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('existing store persistence contract', () => {
  it('keeps every storage key and the exact local message projection', async () => {
    const { useStore } = await import('./useStore');
    const state = useStore.getState();
    state.setAuthIdentity({ userId: owner, email: null });
    state.setSessionId(session);
    state.setTheme('light');
    state.setColorConvention('cn');
    state.setLayoutMode('full');
    state.setChatStyle('flat');
    state.setEntryMode('authenticated');
    state.setTraceRawEnabled(true);
    state.setTraceViewMode('dev');
    state.setTraceRawShowRawJson(true);
    state.setWatchlistAutoConfirm(true);
    state.setShowProviderReasoning(true);
    const user: Message = { id: 'snapshot-user', role: 'user', content: '协议问题', timestamp: 1001 };
    const answer: Message = { id: 'snapshot-answer', role: 'assistant', content: '暂存正文', timestamp: 1002,
      isLoading: true, runId: 'snapshot-run', replyTo: user.id, thinking: [], evidence_pool: [], canRetry: false };
    state.addMessage(user);
    state.addMessage(answer);
    const patch = { content: '最终正文', isLoading: false, runStatus: 'completed', answerStatus: 'answered' };
    useStore.getState().updateMessage(answer.id, patch);
    await useStore.getState().flushConversationSync(session);

    expect([...values.keys()].sort()).toEqual([
      'finsight-chat-style', 'finsight-color-convention', 'finsight-conversations', 'finsight-entry-mode',
      'finsight-layout', `finsight-messages:${session}`, `finsight-research-preferences:${owner}`,
      'finsight-session-id', 'finsight-theme', 'finsight-trace-raw-enabled',
      'finsight-trace-raw-show-json', 'finsight-trace-view-mode',
    ].sort());
    expect(Object.fromEntries([...values].filter(([key]) => !key.startsWith('finsight-messages:') && key !== 'finsight-conversations'))).toEqual({
      'finsight-chat-style': 'flat', 'finsight-color-convention': 'cn', 'finsight-entry-mode': 'authenticated',
      'finsight-layout': 'full', [`finsight-research-preferences:${owner}`]: '{"watchlistAutoConfirm":true,"showProviderReasoning":true}',
      'finsight-session-id': session, 'finsight-theme': 'light', 'finsight-trace-raw-enabled': 'true',
      'finsight-trace-raw-show-json': 'true', 'finsight-trace-view-mode': 'dev',
    });
    const persisted = JSON.parse(values.get(`finsight-messages:${session}`)!);
    expect(persisted.find((message: Message) => message.id === answer.id)).toEqual({
      id: answer.id,
      role: answer.role,
      content: patch.content,
      timestamp: answer.timestamp,
      isLoading: patch.isLoading,
      runId: answer.runId,
      replyTo: answer.replyTo,
      canRetry: answer.canRetry,
      runStatus: patch.runStatus,
      answerStatus: patch.answerStatus,
    });
    expect(persisted.find((message: Message) => message.id === user.id)).toEqual(user);
    const summary = JSON.parse(values.get('finsight-conversations')!).find((row: { sessionId: string }) => row.sessionId === session);
    expect(Object.keys(summary).sort()).toEqual(['sessionId', 'title', 'tickers', 'runStatus', 'answerStatus',
      'lastMessagePreview', 'messageCount', 'createdAt', 'updatedAt'].sort());
  });

  it('never writes SVG/chart blocks, reports, thinking, or evidence_pool to localStorage and rehydrates them from server on reload', async () => {
    const svgBlock = {
      id: 'svg-block-1',
      kind: 'artifact' as const,
      seq: 2,
      artifact: {
        artifact_id: 'svg_0123456789abcdef',
        kind: 'svg' as const,
        title: '架构图',
        data: {
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>',
          alt: '架构示意',
          view_box: '0 0 100 100',
        },
        source_refs: [],
      },
    };
    const { useStore } = await import('./useStore');
    const state = useStore.getState();
    state.setAuthIdentity({ userId: owner, email: null });
    state.setSessionId(session);
    const user: Message = { id: 'svg-user', role: 'user', content: '画一张架构图', timestamp: 2001 };
    const answer: Message = {
      id: 'svg-answer',
      role: 'assistant',
      content: '已完成架构图',
      timestamp: 2002,
      runId: 'svg-run',
      replyTo: user.id,
      runStatus: 'completed',
      answerStatus: 'answered',
      isLoading: false,
      blocks: [svgBlock] as unknown as Message['blocks'],
      thinking: [{ stage: 'plan', message: '规划绘制', timestamp: '2026-12-23T00:00:00Z' }],
      evidence_pool: [{ title: '资料1', snippet: '内容', source: 'SEC' }],
      priceLevels: [{ label: '支撑位', price: 100, source_block_id: 'svg-block-1' }],
      requestSnapshot: { query: '画一张架构图', outputMode: 'chat', history: [{ role: 'user', content: '画一张架构图' }] },
    };
    state.addMessage(user);
    state.addMessage(answer);
    await useStore.getState().flushConversationSync(session);

    const raw = values.get(`finsight-messages:${session}`)!;
    expect(raw).not.toContain('<svg');
    expect(raw).not.toContain('blocks');
    expect(raw).not.toContain('thinking');
    expect(raw).not.toContain('evidence_pool');
    expect(raw).not.toContain('priceLevels');
    expect(raw).not.toContain('requestSnapshot');
    const persisted = JSON.parse(raw) as Message[];
    const savedAnswer = persisted.find((message) => message.id === answer.id);
    expect(savedAnswer).toMatchObject({ id: answer.id, content: answer.content, serverPayloadPending: true });

    // 同标签页切换会话从内存无损恢复 blocks/SVG，无需重新请求后端
    state.startNewChat();
    useStore.getState().selectConversation(session);
    expect(useStore.getState().messages.find((m) => m.id === answer.id)?.blocks).toEqual([svgBlock]);

    // 模拟刷新页面（清空模块内存缓存，仅保留 localStorage）：自动从服务端回填完整 SVG/blocks
    vi.resetModules();
    const { apiClient } = await import('../api/client');
    vi.mocked(apiClient.getConversation).mockResolvedValueOnce({
      success: true,
      session_id: session,
      conversation: {
        messages: [
          { id: user.id, role: 'user', content: user.content, timestamp: user.timestamp },
          {
            id: answer.id,
            role: 'assistant',
            content: answer.content,
            timestamp: answer.timestamp,
            run_id: answer.runId,
            run_status: 'completed',
            answer_status: 'answered',
            blocks: [svgBlock],
          },
        ],
      },
    });
    const reloaded = await import('./useStore');
    reloaded.useStore.getState().setAuthIdentity({ userId: owner, email: null });
    await vi.waitFor(() => {
      const hydrated = reloaded.useStore.getState().messages.find((m) => m.id === answer.id);
      expect(hydrated?.blocks).toEqual([svgBlock]);
      expect(hydrated?.serverPayloadPending).toBeUndefined();
    });
  });

  it('retains serverPayloadPending across subsequent text saves and backfills older messages even with newer turns', async () => {
    const heavyBlock = {
      id: 'heavy-1',
      kind: 'artifact' as const,
      seq: 1,
      artifact: { artifact_id: 'chart_heavy', kind: 'chart' as const, title: '估值走势', data: { rows: [] }, source_refs: [] },
    };
    const { useStore } = await import('./useStore');
    const state = useStore.getState();
    state.setAuthIdentity({ userId: owner, email: null });
    state.setSessionId(session);
    state.addMessage({ id: 'u-old', role: 'user', content: '旧提问', timestamp: 10 });
    state.addMessage({
      id: 'a-old', role: 'assistant', content: '旧回答', timestamp: 11, runId: 'r-old',
      runStatus: 'completed', answerStatus: 'answered', isLoading: false,
      hasTransientImages: true,
      blocks: [heavyBlock] as unknown as Message['blocks'],
    });
    // 模拟重进页只剩下本地轻量快照（含 serverPayloadPending + hasTransientImages），又发了一轮新提问但后端尚未拉取到完整载荷
    await useStore.getState().flushConversationSync(session);
    vi.resetModules();
    const { useStore: reloadedStore } = await import('./useStore');
    reloadedStore.getState().setAuthIdentity({ userId: owner, email: null });
    // 添加一条后续轻量纯文字消息并落盘：旧消息的 serverPayloadPending 与 hasTransientImages 不可被擦除
    reloadedStore.getState().addMessage({ id: 'u-new', role: 'user', content: '新提问', timestamp: 20 });
    await reloadedStore.getState().flushConversationSync(session);
    const localAfterNewTurn = JSON.parse(values.get(`finsight-messages:${session}`)!) as Message[];
    const oldPersisted = localAfterNewTurn.find((m) => m.id === 'a-old');
    expect(oldPersisted?.serverPayloadPending).toBe(true);
    expect(oldPersisted?.hasTransientImages).toBe(true);

    // 刷新后，即便 localStorage 有更新的 u-new，也按 message.id 把 a-old 的 heavyBlock 回填进来
    vi.resetModules();
    const { apiClient } = await import('../api/client');
    vi.mocked(apiClient.getConversation).mockResolvedValueOnce({
      success: true,
      session_id: session,
      conversation: {
        messages: [
          { id: 'u-old', role: 'user', content: '旧提问', timestamp: 10 },
          { id: 'a-old', role: 'assistant', content: '旧回答', timestamp: 11, blocks: [heavyBlock], has_transient_images: true },
          { id: 'u-new', role: 'user', content: '新提问', timestamp: 20 },
        ],
      },
    });
    const finalStore = await import('./useStore');
    finalStore.useStore.getState().setAuthIdentity({ userId: owner, email: null });
    await vi.waitFor(() => {
      const hydrated = finalStore.useStore.getState().messages.find((m) => m.id === 'a-old');
      expect(hydrated?.blocks).toEqual([heavyBlock]);
      expect(hydrated?.serverPayloadPending).toBeUndefined();
      expect(finalStore.useStore.getState().messages.some((m) => m.id === 'u-new')).toBe(true);
    });
  });

  it('keeps per-owner research preferences and excludes model credentials', async () => {
    const { useStore, normalizePersistedEntryMode } = await import('./useStore');
    const { useModelSelectionStore } = await import('./modelSelection');
    useStore.getState().setAuthIdentity({ userId: owner, email: null });
    useStore.getState().setWatchlistAutoConfirm(true);
    useStore.getState().setShowProviderReasoning(true);
    useModelSelectionStore.getState().applySelection({ source: 'custom', base_url: 'https://example.invalid/v1',
      api_key: 'fixture-private-selection-key', model: 'fixture-model', context_acknowledged: true }, {
      provider: 'fixture', label: 'Fixture', icon_url: null, effort_options: [], default_effort: null, docs_url: null,
    });
    expect([...values.values()].join('')).not.toContain('fixture-private-selection-key');
    expect(normalizePersistedEntryMode('authenticated')).toBe('pending');
    useStore.getState().setAuthIdentity({ userId: 'other-fixture-owner', email: null });
    expect(useStore.getState().watchlistAutoConfirm).toBe(false);
    expect(useStore.getState().showProviderReasoning).toBe(false);
    useStore.getState().setAuthIdentity({ userId: owner, email: null });
    expect(useStore.getState().watchlistAutoConfirm).toBe(true);
    expect(useStore.getState().showProviderReasoning).toBe(true);
  });
});
