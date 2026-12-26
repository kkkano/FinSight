import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiClient } from '../api/client';
import * as http from '../api/http';
import { zh } from '../locales/zh';
import { useStore } from './useStore';

const legacyRecoveryFixture = () => {
  const query = '分析一下 英特尔 的最新基本面、技术面、催化剂与主要风险';
  const prefix = Array.from({ length: 8 }, (_, index) => ({ id: `legacy-history-${index}`,
    role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
    content: `Earlier saved turn ${index}`, timestamp: index + 1 }));
  const legacyUser = { id: 'legacy-question-id', role: 'user' as const, content: query, timestamp: 1000 };
  const canonicalUser = { id: 'canonical-question-id', role: 'user' as const, content: query,
    timestamp: 1000 + 9 * 3600000, run_id: 'saved-legacy-run' };
  const answer = { id: 'canonical-answer-id', role: 'assistant' as const, content: 'Recovered INTC canonical analysis',
    timestamp: canonicalUser.timestamp + 1, run_id: canonicalUser.run_id, reply_to: canonicalUser.id };
  return { prefix, legacyUser, canonicalUser, answer, backend: [...prefix, legacyUser, canonicalUser, answer] };
};

const openLegacyRecovery = async () => {
  const fixture = legacyRecoveryFixture();
  const state = useStore.getState();
  const sid = state.sessionId;
  useStore.setState({ messages: [] });
  for (const message of [...fixture.prefix, fixture.legacyUser]) state.addMessage(message);
  state.addMessage({ id: 'legacy-empty-answer', role: 'assistant', content: '', timestamp: 1001, isLoading: true });
  await state.flushConversationSync(sid);
  state.startNewChat();
  await state.flushConversationSync(useStore.getState().sessionId);
  vi.clearAllMocks();
  return { sid, fixture };
};

describe('useStore conversation lifecycle', () => {
  afterEach(() => {
    useStore.getState().setAuthIdentity(null);
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    vi.spyOn(http, 'buildAuthHeaders').mockResolvedValue({ Authorization: 'Bearer fixture-token' });
    vi.spyOn(apiClient, 'createConversation').mockResolvedValue({
      success: true,
      session_id: 'public:test-user:default',
    });
    vi.spyOn(apiClient, 'getConversation').mockResolvedValue({
      success: true,
      session_id: 'public:test-user:default',
    });
    vi.spyOn(apiClient, 'deleteConversation').mockResolvedValue({
      success: true,
      session_id: 'public:test-user:default',
    });
    if (typeof window !== 'undefined') {
      window.localStorage.clear();
    }
    const state = useStore.getState();
    state.setAuthIdentity(null);
    state.setAuthIdentity({ userId: 'test-user', email: null });
    state.clearConversationContext();
    state.setSessionId('public:test-user:default');
    await useStore.getState().flushConversationSync(useStore.getState().sessionId);
    vi.clearAllMocks();
  });

  it('ignores a server history response from the previous account', async () => {
    let resolveList!: (rows: Array<Record<string, unknown>>) => void;
    const list = vi.spyOn(apiClient, 'listConversationSummaries').mockImplementation(
      () => new Promise((resolve) => { resolveList = resolve; }),
    );
    const pending = useStore.getState().refreshConversationSummaries();
    useStore.getState().setAuthIdentity({ userId: 'another-user', email: null });
    expect(list.mock.calls[0][0]?.aborted).toBe(true);
    resolveList([{ session_id: 'public:test-user:server-saved', title: 'Private previous thread',
      message_count: 2, updated_at: 60, created_at: 59 }]);
    await pending;
    expect(useStore.getState().conversationSummaries.map((summary) => summary.title)).not.toContain('Private previous thread');
    expect(useStore.getState().conversationListStatus).toBe('idle');
  });

  it('clears the current conversation context by rotating to a clean session id and keeping old history isolated', async () => {
    const state = useStore.getState();
    const controller = new AbortController();

    state.addMessage({ id: 'user-1', role: 'user', content: 'AAPL outlook', timestamp: 1 });
    state.setDraft('draft query');
    state.setTicker('AAPL');
    state.setStatus('Running');
    state.setExecutionState('Searching', 42);
    state.setLoading(true);
    state.setAbortController(controller);
    await state.flushConversationSync('public:test-user:default');
    vi.clearAllMocks();

    state.clearConversationContext();

    const next = useStore.getState();
    expect(controller.signal.aborted).toBe(true);
    expect(next.sessionId).not.toBe('public:test-user:default');
    expect(next.messages).toHaveLength(1);
    expect(next.messages[0].id).toBe('welcome');
    expect(next.draft).toBe('');
    expect(next.currentTicker).toBeNull();
    expect(next.isChatLoading).toBe(false);
    expect(next.statusMessage).toBeNull();
    expect(next.executionProgress).toBeNull();
    expect(next.abortController).toBeNull();
    await next.flushConversationSync(next.sessionId);
    expect(apiClient.createConversation).not.toHaveBeenCalledWith('public:test-user:default', expect.anything(), expect.anything());
    expect(next.conversationSummaries.some((item) => item.sessionId === 'public:test-user:default' && item.messageCount > 0)).toBe(true);
  });

  it('keeps anonymous sessions local without calling protected conversation APIs', async () => {
    const createConversation = vi.mocked(apiClient.createConversation);
    const getConversation = vi.mocked(apiClient.getConversation);

    useStore.getState().setAuthIdentity(null);
    useStore.getState().setSessionId('public:anonymous:test');
    await Promise.resolve();

    expect(createConversation).not.toHaveBeenCalled();
    expect(getConversation).not.toHaveBeenCalled();
  });

  it('does not trust a user-shaped session id without an authenticated identity', async () => {
    const createConversation = vi.mocked(apiClient.createConversation);
    const getConversation = vi.mocked(apiClient.getConversation);

    useStore.getState().setAuthIdentity(null);
    useStore.getState().setSessionId('public:stale-user:default');
    await Promise.resolve();

    expect(useStore.getState().sessionId).toMatch(/^public:anonymous:/);
    expect(createConversation).not.toHaveBeenCalled();
    expect(getConversation).not.toHaveBeenCalled();
  });

  it('does not treat an anonymous session from another tenant as local', async () => {
    const createConversation = vi.mocked(apiClient.createConversation);
    const getConversation = vi.mocked(apiClient.getConversation);

    useStore.getState().setAuthIdentity(null);
    useStore.getState().setSessionId('tenant:anonymous:default');
    await Promise.resolve();

    expect(useStore.getState().sessionId).toMatch(/^public:anonymous:/);
    expect(createConversation).not.toHaveBeenCalled();
    expect(getConversation).not.toHaveBeenCalled();
  });

  it('does not let an authenticated user select or sync another user session', async () => {
    const createConversation = vi.mocked(apiClient.createConversation);
    const getConversation = vi.mocked(apiClient.getConversation);
    const ownSessionId = useStore.getState().sessionId;

    useStore.getState().setSessionId('public:other-user:private');
    useStore.getState().selectConversation('public:other-user:private');
    await Promise.resolve();

    expect(useStore.getState().sessionId).toBe(ownSessionId);
    expect(createConversation).not.toHaveBeenCalledWith(
      'public:other-user:private',
      expect.anything(),
    );
    expect(getConversation).not.toHaveBeenCalledWith('public:other-user:private');
  });

  it('isolates local conversations and late stream updates when the account changes', () => {
    const aliceSessionId = useStore.getState().sessionId;
    const controller = new AbortController();
    useStore.getState().addMessage({
      id: 'alice-private',
      role: 'user',
      content: 'Alice private research',
      timestamp: 1,
    });
    useStore.getState().setSessionAbortController(aliceSessionId, controller);

    useStore.getState().setAuthIdentity({ userId: 'bob', email: null });

    const switched = useStore.getState();
    expect(controller.signal.aborted).toBe(true);
    expect(switched.sessionId).toBe('public:bob:default');
    expect(switched.messages).toHaveLength(1);
    expect(switched.messages[0].id).toBe('welcome');
    expect(switched.conversationSummaries.every((item) => item.sessionId.startsWith('public:bob:'))).toBe(true);

    switched.addMessageToSession(aliceSessionId, {
      id: 'late-alice-response',
      role: 'assistant',
      content: 'Late response',
      timestamp: 2,
    });
    expect(useStore.getState().conversationSummaries.some((item) => item.sessionId === aliceSessionId)).toBe(false);
  });

  it('reads an authenticated conversation without overwriting its saved history', async () => {
    const createConversation = vi.mocked(apiClient.createConversation);
    const getConversation = vi.mocked(apiClient.getConversation);

    useStore.getState().setSessionId('public:test-user:second');
    await Promise.resolve();

    expect(createConversation).not.toHaveBeenCalled();
    expect(getConversation).toHaveBeenCalledOnce();
  });

  it('shows interrupted empty assistant slots as retryable after reopening', () => {
    const sid = useStore.getState().sessionId;
    useStore.getState().addMessage({ id: 'pending-user', role: 'user', content: 'INTC research', timestamp: 1 });
    useStore.getState().addMessage({ id: 'pending-assistant', role: 'assistant', content: '', timestamp: 2, isLoading: true });
    useStore.getState().startNewChat();
    useStore.getState().selectConversation(sid);
    const answer = useStore.getState().messages.find((message) => message.id === 'pending-assistant');
    expect(answer).toMatchObject({ content: zh.chat.savedAnswerInterrupted, error: zh.chat.savedAnswerInterrupted,
      isLoading: false, canRetry: true });
  });

  it('restores a completed backend answer for a missing local reply', async () => {
    const sid = useStore.getState().sessionId;
    useStore.getState().addMessage({ id: 'research-user', role: 'user', content: 'INTC research', timestamp: 1 });
    useStore.getState().startNewChat();
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid, conversation: {
      messages: [{ id: 'research-user', role: 'user', content: 'INTC research', timestamp: 1 },
        { id: 'saved-answer', role: 'assistant', content: 'Verified INTC answer', timestamp: 2 }],
    } });
    // 等待原会话的在途写入，新建的空草稿不发起同步。
    await useStore.getState().flushConversationSync(sid);
    vi.clearAllMocks();
    useStore.getState().selectConversation(sid);
    expect(useStore.getState().messages.at(-1)?.error).toBe(zh.chat.missingSavedAnswer);
    await Promise.resolve();
    await Promise.resolve();
    expect(useStore.getState().messages.at(-1)).toMatchObject({ content: 'Verified INTC answer', error: undefined, canRetry: false });
    expect(useStore.getState().messages.at(-1)).not.toHaveProperty('blocks');
    expect(apiClient.createConversation).not.toHaveBeenCalled();
  });

  it('reconciles every stale backend loading slot instead of leaving older timers running', async () => {
    const sid = 'public:test-user:stale-loading';
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid, conversation: {
      messages: [{ id: 'u', role: 'user', content: '为什么英特尔暴跌', timestamp: 1000 },
        { id: 'a-old', role: 'assistant', content: '正在生成回答...', timestamp: 1001,
          run_id: 'old-run', answer_status: 'running', isLoading: true },
        { id: 'a-latest', role: 'assistant', content: '', timestamp: 1002,
          run_id: 'latest-run', answer_status: 'running', isLoading: true }],
    } });
    const getRun = vi.spyOn(apiClient, 'getExecutionRun').mockImplementation(async (runId) => ({
      run_id: runId, session_id: sid, user_message_id: 'u',
      assistant_message_id: runId === 'old-run' ? 'a-old' : 'a-latest',
      status: 'completed', created_at: 1794200000,
      result: { type: 'done', response: `已恢复 ${runId}`, answer_status: 'answered' },
    }));
    useStore.getState().setSessionId(sid);
    await vi.waitFor(() => {
      expect(getRun).toHaveBeenCalledTimes(2);
      const messages = useStore.getState().messages.filter((message) => message.role === 'assistant');
      expect(messages).toHaveLength(2);
      expect(messages.every((message) => !message.isLoading && message.content.startsWith('已恢复'))).toBe(true);
      expect(messages.every((message) => message.timestamp === 1794200000000)).toBe(true);
      expect(messages.every((message) => !Object.hasOwn(message, 'blocks'))).toBe(true);
      expect(useStore.getState().chatLoadingBySession[sid]).toBe(false);
    });
  });

  it.each(['assistant_message', 'result', 'current'] as const)('keeps explicit empty v2 blocks from %s while recovering the same saved run', async (source) => {
    const sid = `public:test-user:v2-${source}`;
    const reviewRevision = { source_message_id: 'prior-answer', source_run_id: 'prior-run', review_id: 'prior-review',
      answer: '修订前正文', findings: [], coverage: [] };
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid, conversation: {
      messages: [{ id: 'v2-user', role: 'user', content: '协议问题', timestamp: 1000 },
        { id: 'v2-answer', role: 'assistant', content: '', timestamp: 1001,
          run_id: 'v2-run', reply_to: 'v2-user', answer_status: 'running', isLoading: true,
          ...(source === 'current' ? { blocks: [], review_revision: reviewRevision } : {}) }],
    } });
    vi.spyOn(apiClient, 'getExecutionRun').mockResolvedValue({ run_id: 'v2-run', session_id: sid,
      user_message_id: 'v2-user', assistant_message_id: 'v2-answer', status: 'completed', created_at: 1794200000,
      result: { type: 'done', response: '协议正文', answer_status: 'answered',
        tickers: ['AAPL', 'MSFT'], followups: ['两家的现金流有何不同？'], research_ref: { kind: 'report', report_id: 'previous' },
        ...(source === 'result' ? { blocks: [], review_revision: reviewRevision } : {}),
        ...(source === 'assistant_message' ? { assistant_message: { content: '协议正文', blocks: [], review_revision: reviewRevision } } : {}) },
    });
    useStore.getState().setSessionId(sid);
    await vi.waitFor(() => {
      const answer = useStore.getState().messages.find((message) => message.id === 'v2-answer');
      expect(answer).toMatchObject({ content: '协议正文', blocks: [], runId: 'v2-run', replyTo: 'v2-user',
        tickers: ['AAPL', 'MSFT'], followups: ['两家的现金流有何不同？'], researchRef: { kind: 'report', report_id: 'previous' },
        timestamp: 1794200000000, isLoading: false, runStatus: 'completed', answerStatus: 'answered', reviewRevision });
      expect(answer).toHaveProperty('blocks');
      expect(useStore.getState().sessionId).toBe(sid);
      expect(useStore.getState().authIdentity?.userId).toBe('test-user');
    });
  });

  it('preserves real v2 block identity revision and sequence during backend hydration', async () => {
    const sid = useStore.getState().sessionId;
    useStore.getState().addMessage({ id: 'v2-source-user', role: 'user', content: '协议问题', timestamp: 1 });
    useStore.getState().startNewChat();
    const blocks = [{ id: 'saved-block', kind: 'text', content: '完整正文', revision: 3, seq: 27 }];
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid, conversation: {
      messages: [{ id: 'v2-source-user', role: 'user', content: '协议问题', timestamp: 1 },
        { id: 'v2-source-answer', role: 'assistant', content: '完整正文', timestamp: 2, blocks }],
    } });
    await useStore.getState().flushConversationSync(useStore.getState().sessionId);
    useStore.getState().selectConversation(sid);
    await vi.waitFor(() => {
      expect(useStore.getState().messages.at(-1)).toMatchObject({ id: 'v2-source-answer', content: '完整正文', blocks });
    });
  });

  it('restores review blocks and preserves the exact answer whitespace used by quote locations', async () => {
    const sid = 'public:test-user:review-restore';
    const content = '  原值 10.25 美元。\n\n';
    const review = { status: 'completed', review_id: 'saved-review', verdict: 'revise',
      findings: [{ quote: '  原值 10.25 美元。', issue: '核对价格', evidence: '报价记录', suggestion: '更正价格' }],
      coverage: [{ requirement: '价格', met: true }] };
    const blocks = [{ id: 'saved-answer', kind: 'text', content, revision: 0, seq: 1 },
      { id: review.review_id, kind: 'review', review, revision: 1, seq: 2 }];
    const revision = { source_message_id: 'earlier-answer', source_run_id: 'earlier-run', review_id: 'earlier-review',
      answer: '旧价格 10 美元。', findings: [{ quote: '10 美元', issue: '核对价格', evidence: '报价记录', suggestion: '更正价格' }], coverage: [] };
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid, conversation: {
      messages: [{ id: 'saved-question', role: 'user', content: '核对价格', timestamp: 1 },
        { id: 'saved-answer', role: 'assistant', content, timestamp: 2, run_id: 'saved-run', run_status: 'completed', blocks, review_revision: revision }],
    } });
    useStore.getState().setSessionId(sid);
    await vi.waitFor(() => {
      expect(useStore.getState().messages.at(-1)).toMatchObject({ content, blocks, runId: 'saved-run', reviewRevision: revision });
    });
  });

  it('keeps failed history recovery retryable without reviving the persisted spinner', async () => {
    const sid = 'public:test-user:recovery-network';
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid, conversation: {
      messages: [{ id: 'u', role: 'user', content: 'INTC', timestamp: 1000 },
        { id: 'a', role: 'assistant', content: '正在生成回答...', timestamp: 1001,
          run_id: 'lost-run', answer_status: 'running', isLoading: true }],
    } });
    const getRun = vi.spyOn(apiClient, 'getExecutionRun').mockRejectedValue(new Error('network'));
    useStore.getState().setSessionId(sid);
    await vi.waitFor(() => {
      expect(getRun).toHaveBeenCalledOnce();
      expect(useStore.getState().messages.at(-1)).toMatchObject({
        isLoading: false, canRetry: true, error: zh.chat.savedAnswerInterrupted,
      });
      expect(useStore.getState().chatLoadingBySession[sid]).toBe(false);
    });
  });

  it('does not replace newly sent messages with late backend recovery', async () => {
    const sid = useStore.getState().sessionId;
    useStore.getState().addMessage({ id: 'research-user', role: 'user', content: 'INTC research', timestamp: 1 });
    useStore.getState().startNewChat();
    let resolve: (value: Awaited<ReturnType<typeof apiClient.getConversation>>) => void = () => undefined;
    vi.mocked(apiClient.getConversation).mockReturnValue(new Promise((complete) => { resolve = complete; }));
    useStore.getState().selectConversation(sid);
    useStore.getState().addMessage({ id: 'new-user', role: 'user', content: 'New question', timestamp: 3 });
    resolve({ success: true, session_id: sid, conversation: { messages: [
      { id: 'research-user', role: 'user', content: 'INTC research', timestamp: 1 },
      { id: 'saved-answer', role: 'assistant', content: 'Old recovered answer', timestamp: 2 },
    ] } });
    await Promise.resolve();
    expect(useStore.getState().messages.at(-1)?.id).toBe('new-user');
  });

  it('restores an eleven-message legacy snapshot through its adjacent canonical reply without clock matching or remote writes', async () => {
    const { sid, fixture } = await openLegacyRecovery();
    expect(fixture.backend).toHaveLength(11);
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid,
      conversation: { messages: fixture.backend } });
    useStore.getState().selectConversation(sid);
    await Promise.resolve();
    await Promise.resolve();
    const restored = useStore.getState().messages;
    expect(restored).toHaveLength(10);
    expect(restored.at(-2)?.id).toBe(fixture.canonicalUser.id);
    expect(restored.at(-1)).toMatchObject({ id: fixture.answer.id, content: fixture.answer.content,
      runId: fixture.canonicalUser.run_id, replyTo: fixture.canonicalUser.id, isLoading: false });
    expect(restored.some((message) => message.id === fixture.legacyUser.id)).toBe(false);
    expect(apiClient.createConversation).not.toHaveBeenCalled();
  });

  it('restores thirteen legacy messages while retaining both genuinely repeated canonical research runs', async () => {
    const { sid, fixture } = await openLegacyRecovery();
    const repeatedUser = { ...fixture.canonicalUser, id: 'canonical-repeat-user', run_id: 'saved-repeat-run' };
    const repeatedAnswer = { ...fixture.answer, id: 'canonical-repeat-answer', content: 'Second saved INTC research answer',
      run_id: repeatedUser.run_id, reply_to: repeatedUser.id };
    const backend = [...fixture.backend, repeatedUser, repeatedAnswer];
    expect(backend).toHaveLength(13);
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid,
      conversation: { messages: backend } });
    useStore.getState().selectConversation(sid);
    await Promise.resolve();
    await Promise.resolve();
    const restored = useStore.getState().messages;
    expect(restored).toHaveLength(12);
    expect(restored.filter((message) => message.role === 'user' && message.content === fixture.legacyUser.content))
      .toHaveLength(2);
    expect(restored.some((message) => message.content === fixture.answer.content)).toBe(true);
    expect(restored.at(-1)).toMatchObject({ id: repeatedAnswer.id, content: repeatedAnswer.content,
      runId: repeatedUser.run_id, replyTo: repeatedUser.id });
    expect(restored.some((message) => message.id === fixture.legacyUser.id)).toBe(false);
    expect(apiClient.createConversation).not.toHaveBeenCalled();
  });

  it.each(['different-query', 'unbound-user', 'running-answer', 'error-answer', 'incomplete-tail'])('rejects a multi-run legacy tail with %s', async (reason) => {
    const { sid, fixture } = await openLegacyRecovery();
    const repeatedUser = { ...fixture.canonicalUser, id: 'repeat-user', run_id: 'repeat-run',
      ...(reason === 'different-query' ? { content: 'A different INTC question' } : {}),
      ...(reason === 'unbound-user' ? { run_id: '' } : {}) };
    const repeatedAnswer = { ...fixture.answer, id: 'repeat-answer', run_id: 'repeat-run', reply_to: repeatedUser.id,
      ...(reason === 'running-answer' ? { answer_status: 'running' } : {}),
      ...(reason === 'error-answer' ? { error: 'Incomplete research' } : {}) };
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true, session_id: sid,
      conversation: { messages: [...fixture.backend, repeatedUser, ...(reason === 'incomplete-tail' ? [] : [repeatedAnswer])] } });
    useStore.getState().selectConversation(sid);
    await Promise.resolve();
    await Promise.resolve();
    expect(useStore.getState().messages.some((message) => message.id === fixture.answer.id)).toBe(false);
    expect(useStore.getState().messages.some((message) => message.id === fixture.legacyUser.id)).toBe(true);
    expect(apiClient.createConversation).not.toHaveBeenCalled();
  });

  it.each(['query', 'run', 'reply', 'bound-legacy', 'later-question', 'session'])('rejects an unsafe adjacent legacy recovery: %s', async (reason) => {
    const { sid, fixture } = await openLegacyRecovery();
    let backend: Array<Record<string, unknown>> = fixture.backend;
    if (reason === 'query') backend = [...fixture.prefix, fixture.legacyUser,
      { ...fixture.canonicalUser, content: 'A different INTC question' }, fixture.answer];
    if (reason === 'run') backend = [...fixture.prefix, fixture.legacyUser, fixture.canonicalUser,
      { ...fixture.answer, run_id: 'another-run' }];
    if (reason === 'reply') backend = [...fixture.prefix, fixture.legacyUser, fixture.canonicalUser,
      { ...fixture.answer, reply_to: fixture.legacyUser.id }];
    if (reason === 'bound-legacy') backend = [...fixture.prefix,
      { ...fixture.legacyUser, run_id: 'real-earlier-run' }, fixture.canonicalUser, fixture.answer];
    if (reason === 'later-question') backend = [...fixture.backend,
      { id: 'later-real-question', role: 'user', content: fixture.legacyUser.content, timestamp: 99999999 }];
    vi.mocked(apiClient.getConversation).mockResolvedValue({ success: true,
      session_id: reason === 'session' ? 'public:other-user:default' : sid, conversation: { messages: backend } });
    useStore.getState().selectConversation(sid);
    await Promise.resolve();
    await Promise.resolve();
    expect(useStore.getState().messages.some((message) => message.id === fixture.answer.id)).toBe(false);
    expect(useStore.getState().messages.some((message) => message.id === fixture.legacyUser.id)).toBe(true);
    expect(apiClient.createConversation).not.toHaveBeenCalled();
  });

  it.each(['new-message', 'new-owner'])('does not let late legacy hydration override %s', async (change) => {
    const { sid, fixture } = await openLegacyRecovery();
    let resolve: (value: Awaited<ReturnType<typeof apiClient.getConversation>>) => void = () => undefined;
    vi.mocked(apiClient.getConversation).mockReturnValue(new Promise((complete) => { resolve = complete; }));
    useStore.getState().selectConversation(sid);
    if (change === 'new-message') useStore.getState().addMessage({ id: 'new-local-question', role: 'user', content: 'New research request', timestamp: 2 });
    else useStore.getState().setAuthIdentity({ userId: 'another-user', email: null });
    resolve({ success: true, session_id: sid, conversation: { messages: fixture.backend } });
    await Promise.resolve();
    expect(useStore.getState().messages.some((message) => message.id === fixture.answer.id)).toBe(false);
    if (change === 'new-message') expect(useStore.getState().messages.at(-1)?.id).toBe('new-local-question');
    else expect(useStore.getState().authIdentity?.userId).toBe('another-user');
  });

  it('still saves the answer remotely when local storage fails', async () => {
    const setItem = vi.fn(() => { throw new Error('QuotaExceededError'); });
    vi.stubGlobal('window', { localStorage: { setItem, getItem: () => null } });
    try {
      useStore.getState().addMessage({ id: 'answer-without-storage', role: 'assistant', content: 'Answer survives quota', timestamp: 4 });
      await useStore.getState().flushConversationSync(useStore.getState().sessionId);
      expect(apiClient.createConversation).toHaveBeenCalledWith(useStore.getState().sessionId,
        expect.objectContaining({ messages: expect.arrayContaining([expect.objectContaining({ content: 'Answer survives quota' })]) }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the selected conversation on same-owner token and profile updates', () => {
    useStore.getState().selectConversation('public:test-user:selected-thread');
    useStore.getState().setAuthIdentity({ userId: 'test-user', email: 'updated@example.com' });
    expect(useStore.getState().sessionId).toBe('public:test-user:selected-thread');
  });

  it('restores the initial persisted thread only when its owner matches authenticated identity', () => {
    useStore.setState({ authIdentity: null, sessionId: 'public:test-user:saved-thread' });
    useStore.getState().setAuthIdentity({ userId: 'test-user', email: null });
    expect(useStore.getState().sessionId).toBe('public:test-user:saved-thread');
    useStore.setState({ authIdentity: null, sessionId: 'public:another-user:private-thread' });
    useStore.getState().setAuthIdentity({ userId: 'test-user', email: null });
    expect(useStore.getState().sessionId).toBe('public:test-user:default');
  });

  it('serializes snapshots and merges waiting updates before confirming final persistence', async () => {
    let releaseFirst: () => void = () => undefined;
    let savedMessages: Array<Record<string, unknown>> = [];
    vi.mocked(apiClient.createConversation).mockImplementationOnce((_sid, payload) => new Promise((resolve) => {
      releaseFirst = () => { savedMessages = payload?.messages || []; resolve({ success: true, session_id: _sid! }); };
    })).mockImplementation(async (sid, payload) => {
      savedMessages = payload?.messages || [];
      return { success: true, session_id: sid! };
    });
    const state = useStore.getState();
    const sid = state.sessionId;
    state.addMessage({ id: 'serial-user', role: 'user', content: 'INTC analysis', timestamp: 1 });
    await vi.waitFor(() => expect(apiClient.createConversation).toHaveBeenCalledOnce());
    state.addMessage({ id: 'serial-assistant', role: 'assistant', content: '', timestamp: 2, isLoading: true });
    state.updateMessageInSession(sid, 'serial-assistant', { content: 'Completed answer', isLoading: false });
    let confirmed = false;
    const completed = state.flushConversationSync(sid).then((saved) => { confirmed = saved; });
    await Promise.resolve();
    expect(confirmed).toBe(false);
    expect(apiClient.createConversation).toHaveBeenCalledOnce();
    releaseFirst();
    await completed;
    expect(apiClient.createConversation).toHaveBeenCalledTimes(2);
    expect(confirmed).toBe(true);
    expect(savedMessages.at(-1)).toMatchObject({ role: 'assistant', content: 'Completed answer' });
  });

  it('preserves completed local content when remote persistence rejects', async () => {
    vi.mocked(apiClient.createConversation).mockRejectedValueOnce(new Error('fixture network failure'));
    const state = useStore.getState();
    state.addMessage({ id: 'unsynced-answer', role: 'assistant', content: 'Generated answer remains', timestamp: 1 });
    expect(await state.flushConversationSync(state.sessionId)).toBe(false);
    expect(useStore.getState().messages.at(-1)?.content).toBe('Generated answer remains');
  });

  it('discards old-owner pending snapshots after asynchronous token lookup', async () => {
    let resolveHeaders: (headers: Record<string, string>) => void = () => undefined;
    vi.mocked(http.buildAuthHeaders).mockReturnValueOnce(new Promise((resolve) => { resolveHeaders = resolve; }));
    useStore.getState().addMessage({ id: 'old-owner', role: 'user', content: 'Private request', timestamp: 1 });
    await Promise.resolve();
    useStore.getState().setAuthIdentity({ userId: 'new-user', email: null });
    resolveHeaders({ Authorization: 'Bearer fixture-old-owner' });
    await Promise.resolve();
    await Promise.resolve();
    expect(apiClient.createConversation).not.toHaveBeenCalled();
  });

  it('aborts old-owner in-flight persistence and clears later queued snapshots on account change', async () => {
    let requestSignal: AbortSignal | undefined;
    let finish: () => void = () => undefined;
    vi.mocked(apiClient.createConversation).mockImplementation((_sid, _payload, options) => new Promise((resolve) => {
      requestSignal = options?.signal;
      finish = () => resolve({ success: true, session_id: _sid! });
    }));
    useStore.getState().addMessage({ id: 'queued-user', role: 'user', content: 'Old account', timestamp: 1 });
    await vi.waitFor(() => expect(apiClient.createConversation).toHaveBeenCalledOnce());
    useStore.getState().addMessage({ id: 'queued-answer', role: 'assistant', content: 'Old account answer', timestamp: 2 });
    useStore.getState().setAuthIdentity({ userId: 'new-user', email: null });
    expect(requestSignal?.aborted).toBe(true);
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(apiClient.createConversation).toHaveBeenCalledOnce();
  });

  it('starts a new chat by rotating session id and resetting transient state', () => {
    const before = useStore.getState();
    before.addMessage({ id: 'user-1', role: 'user', content: 'TSLA news', timestamp: 1 });
    before.setDraft('draft query');
    before.setTicker('TSLA');

    before.startNewChat();

    const next = useStore.getState();
    expect(next.sessionId).not.toBe('public:test-user:default');
    expect(next.messages).toHaveLength(1);
    expect(next.messages[0].id).toBe('welcome');
    expect(next.draft).toBe('');
    expect(next.currentTicker).toBeNull();
    expect(next.isChatLoading).toBe(false);
  });

  it('keeps previous chats selectable after starting a new chat', () => {
    const before = useStore.getState();
    before.addMessage({ id: 'user-1', role: 'user', content: 'TSLA news', timestamp: 10 });
    const originalSession = before.sessionId;

    before.startNewChat();

    const afterNew = useStore.getState();
    expect(afterNew.sessionId).not.toBe(originalSession);
    expect(afterNew.conversationSummaries.some((item) => item.sessionId === originalSession)).toBe(true);
    expect(afterNew.conversationSummaries.some((item) => item.sessionId === afterNew.sessionId)).toBe(true);

    afterNew.selectConversation(originalSession);

    const restored = useStore.getState();
    expect(restored.sessionId).toBe(originalSession);
    expect(restored.messages.some((message) => message.content === 'TSLA news')).toBe(true);
  });

  it('keeps an in-flight conversation alive when switching to another chat', () => {
    const state = useStore.getState();
    const controller = new AbortController();
    const originalSession = state.sessionId;
    state.addMessage({ id: 'user-1', role: 'user', content: 'NVDA news', timestamp: 10 });
    state.addMessageToSession(originalSession, {
      id: 'ai-1',
      role: 'assistant',
      content: '',
      timestamp: 11,
      isLoading: true,
    });
    state.setSessionLoading(originalSession, true);
    state.setSessionAbortController(originalSession, controller);

    state.startNewChat();

    const afterNew = useStore.getState();
    expect(controller.signal.aborted).toBe(false);
    expect(afterNew.sessionId).not.toBe(originalSession);
    expect(afterNew.isChatLoading).toBe(false);

    afterNew.updateMessageInSession(originalSession, 'ai-1', {
      content: 'Final NVDA answer',
      isLoading: false,
    });

    useStore.getState().selectConversation(originalSession);
    const restored = useStore.getState();
    expect(restored.messages.some((message) => message.content === 'Final NVDA answer')).toBe(true);
    expect(restored.isChatLoading).toBe(true);

    restored.setSessionLoading(originalSession, false);
    expect(useStore.getState().isChatLoading).toBe(false);
  });

  it('restores streamed partial content when returning to an in-flight conversation', () => {
    const state = useStore.getState();
    const originalSession = state.sessionId;

    state.addMessage({ id: 'user-stream', role: 'user', content: '今天 NVDA 有什么新闻', timestamp: 20 });
    state.addMessageToSession(originalSession, {
      id: 'ai-stream',
      role: 'assistant',
      content: '',
      timestamp: 21,
      isLoading: true,
    });
    state.setSessionLoading(originalSession, true);
    state.updateMessageInSession(originalSession, 'ai-stream', {
      content: 'NVDA 今天主要消息是',
      isLoading: true,
    });

    state.startNewChat();
    expect(useStore.getState().sessionId).not.toBe(originalSession);

    useStore.getState().selectConversation(originalSession);

    const restored = useStore.getState();
    const streamingMessage = restored.messages.find((message) => message.id === 'ai-stream');
    expect(streamingMessage?.content).toBe('NVDA 今天主要消息是');
    expect(streamingMessage?.isLoading).toBe(true);
    expect(restored.isChatLoading).toBe(true);
  });

  it('restores execution status per conversation instead of leaking global progress', () => {
    const state = useStore.getState();
    const originalSession = state.sessionId;
    state.setSessionLoading(originalSession, true);
    state.setStatus('Streaming response...');
    state.setExecutionState('Searching news', 42);

    state.startNewChat();
    const nextSession = useStore.getState().sessionId;
    expect(nextSession).not.toBe(originalSession);
    expect(useStore.getState().statusMessage).toBeNull();
    expect(useStore.getState().currentStep).toBeNull();
    expect(useStore.getState().executionProgress).toBeNull();

    useStore.getState().selectConversation(originalSession);
    expect(useStore.getState().statusMessage).toBe('Streaming response...');
    expect(useStore.getState().currentStep).toBe('Searching news');
    expect(useStore.getState().executionProgress).toBe(42);

    useStore.getState().setSessionLoading(originalSession, false);
    expect(useStore.getState().statusMessage).toBeNull();
    expect(useStore.getState().currentStep).toBeNull();
    expect(useStore.getState().executionProgress).toBeNull();
  });

  it('keeps draft text isolated per conversation while switching', () => {
    const state = useStore.getState();
    const originalSession = state.sessionId;
    state.setDraft('分析这两张图 [Image #1] [Image #2]');

    state.startNewChat();
    const newSession = useStore.getState().sessionId;
    expect(newSession).not.toBe(originalSession);
    expect(useStore.getState().draft).toBe('');

    useStore.getState().setDraft('NVDA news');
    useStore.getState().selectConversation(originalSession);
    expect(useStore.getState().draft).toBe('分析这两张图 [Image #1] [Image #2]');

    useStore.getState().selectConversation(newSession);
    expect(useStore.getState().draft).toBe('NVDA news');
  });

  it('deletes a stored conversation from the switcher', () => {
    const state = useStore.getState();
    state.addMessage({ id: 'user-1', role: 'user', content: 'AAPL outlook', timestamp: 10 });
    const originalSession = state.sessionId;
    state.setPendingChatHandoffContext(originalSession, {
      sessionId: originalSession,
      sourceView: 'dashboard',
      sourceTab: 'overview',
    });
    state.startNewChat();

    useStore.getState().deleteConversation(originalSession);

    const next = useStore.getState();
    expect(next.sessionId).not.toBe(originalSession);
    expect(next.conversationSummaries.some((item) => item.sessionId === originalSession)).toBe(false);
    expect(next.pendingChatHandoffContextBySession[originalSession]).toBeUndefined();
  });

  it('takes one-shot handoff context atomically and only from the matching session', () => {
    const state = useStore.getState();
    const firstSession = state.sessionId;
    const secondSession = 'public:test-user:second';
    state.setPendingChatHandoffContext(firstSession, {
      sessionId: firstSession,
      sourceView: 'dashboard',
      sourceTab: 'overview',
    });
    state.setPendingChatHandoffContext(firstSession, {
      sessionId: firstSession,
      sourceView: 'dashboard',
      sourceTab: 'technical',
    });
    state.setPendingChatHandoffContext(secondSession, {
      sessionId: secondSession,
      sourceView: 'command_palette',
    });

    expect(state.takePendingChatHandoffContext(firstSession)).toMatchObject({ sourceTab: 'technical' });
    expect(state.takePendingChatHandoffContext(firstSession)).toBeUndefined();
    expect(useStore.getState().pendingChatHandoffContextBySession[secondSession]).toMatchObject({
      sourceView: 'command_palette',
    });
  });

  it('ignores a late async message patch after its conversation was deleted', () => {
    const state = useStore.getState();
    const deletedSession = state.sessionId;
    state.addMessage({ id: 'user-late', role: 'user', content: 'AAPL 图表', timestamp: 10 });
    state.addMessageToSession(deletedSession, {
      id: 'ai-late',
      role: 'assistant',
      content: 'Final answer',
      timestamp: 11,
      isLoading: false,
    });
    state.startNewChat();

    useStore.getState().deleteConversation(deletedSession);
    useStore.getState().updateMessageInSession(deletedSession, 'ai-late', {
      content: 'Final answer\n\n[CHART:AAPL:line]',
    });

    const next = useStore.getState();
    expect(next.conversationSummaries.some((item) => item.sessionId === deletedSession)).toBe(false);
    if (typeof window !== 'undefined') {
      expect(window.localStorage.getItem(`finsight-messages:${deletedSession}`)).toBeNull();
    }
  });

  it('marks chat stream as stopped when cancelling active generation', () => {
    const state = useStore.getState();
    const controller = new AbortController();
    state.setLoading(true);
    state.setStatus('Streaming response...');
    state.setExecutionState('Searching', 40);
    state.setAbortController(controller);

    state.cancelChatStream();

    const next = useStore.getState();
    expect(controller.signal.aborted).toBe(true);
    expect(next.isChatLoading).toBe(false);
    expect(next.statusMessage).toBe(zh.chat.stopped);
    expect(next.currentStep).toBe(zh.chat.stoppedLabel);
    expect(next.executionProgress).toBe(40);
    expect(next.abortController).toBeNull();
  });

  it('recovers a lost assistant slot only for the still-owned run and matching question', () => {
    const state = useStore.getState();
    const sid = state.sessionId;
    const controller = new AbortController();
    state.addMessage({ id: 'owned-question', role: 'user', content: 'INTC research', timestamp: 1 });
    state.setSessionLoading(sid, true);
    state.setSessionAbortController(sid, controller);
    state.updateMessageInSession(sid, 'lost-answer', { content: 'Recovered canonical answer', isLoading: false }, {
      syncBackend: false, recovery: { ownerId: 'test-user', runId: 'owned-run', userMessageId: 'owned-question', controller, timestamp: 2 },
    });
    expect(useStore.getState().messages.at(-1)).toMatchObject({ id: 'lost-answer', content: 'Recovered canonical answer',
      runId: 'owned-run', replyTo: 'owned-question' });
  });

  it.each(['clear', 'delete', 'account', 'abort', 'question', 'other-run'])('never resurrects a revoked slot after %s', (reason) => {
    const state = useStore.getState();
    const sid = state.sessionId;
    const controller = new AbortController();
    state.addMessage({ id: 'revoked-question', role: 'user', content: 'INTC research', timestamp: 1 });
    state.setSessionLoading(sid, true);
    state.setSessionAbortController(sid, controller);
    if (reason === 'clear') state.clearConversationContext();
    if (reason === 'delete') state.deleteConversation(sid);
    if (reason === 'account') state.setAuthIdentity({ userId: 'other-user', email: null });
    if (reason === 'abort') controller.abort();
    if (reason === 'question') state.removeMessage('revoked-question');
    if (reason === 'other-run') state.addMessage({ id: 'new-answer', role: 'assistant', content: 'New run answer',
      timestamp: 2, runId: 'new-run', replyTo: 'revoked-question' });
    state.updateMessageInSession(sid, 'lost-answer', { content: 'Must not return', isLoading: false }, {
      syncBackend: false, recovery: { ownerId: 'test-user', runId: 'revoked-run', userMessageId: 'revoked-question', controller, timestamp: 3 },
    });
    expect(useStore.getState().messages.some((message) => message.content === 'Must not return')).toBe(false);
    expect(useStore.getState().conversationSummaries.some((summary) => summary.lastMessagePreview === 'Must not return')).toBe(false);
  });

  it('updates the same-run canonical slot without creating a duplicate', () => {
    const state = useStore.getState();
    const sid = state.sessionId;
    const controller = new AbortController();
    state.addMessage({ id: 'canonical-question', role: 'user', content: 'INTC research', timestamp: 1 });
    state.addMessage({ id: 'server-answer', role: 'assistant', content: 'Saved answer', timestamp: 2,
      runId: 'same-run', replyTo: 'canonical-question' });
    state.setSessionLoading(sid, true);
    state.setSessionAbortController(sid, controller);
    state.updateMessageInSession(sid, 'client-answer', { content: 'Canonical final text', isLoading: false }, {
      syncBackend: false, recovery: { ownerId: 'test-user', runId: 'same-run', userMessageId: 'canonical-question', controller, timestamp: 2 },
    });
    expect(useStore.getState().messages.filter((message) => message.replyTo === 'canonical-question')).toHaveLength(1);
    expect(useStore.getState().messages.at(-1)?.content).toBe('Canonical final text');
  });

  it('deletes a single message via backend API and invalidates stale local compaction checkpoints', async () => {
    const deleteMessageSpy = vi.spyOn(apiClient, 'deleteConversationMessage').mockResolvedValue({
      success: true,
      session_id: 'public:test-user:default',
      message_id: 'u1',
      deleted: true,
    });
    useStore.setState({ messages: [] });
    const state = useStore.getState();
    state.addMessage({ id: 'u1', role: 'user', content: '第1问', timestamp: 1 });
    state.addMessage({
      id: 'a1',
      role: 'assistant',
      content: '第1答',
      timestamp: 2,
      compactionCheckpoint: {
        version: 1,
        covered_through_message_id: 'a1',
        covered_message_count: 2,
        tokens_before: 1000,
        tokens_after: 200,
        summary: { user_constraints: [], confirmed_facts: [], open_questions: [] },
      },
    });
    state.addMessage({
      id: 'a2',
      role: 'assistant',
      content: '第2答',
      timestamp: 3,
      compactionCheckpoint: {
        version: 1,
        covered_through_message_id: 'a1',
        covered_message_count: 2,
        tokens_before: 1000,
        tokens_after: 200,
        summary: { user_constraints: [], confirmed_facts: [], open_questions: [] },
      },
    });

    const deletePromise = state.removeMessage('u1');
    const remaining = useStore.getState().messages;
    expect(remaining.some((m) => m.id === 'u1')).toBe(false);
    expect(remaining.every((m) => m.compactionCheckpoint === undefined)).toBe(true);

    expect(await deletePromise).toBe(true);
    expect(deleteMessageSpy).toHaveBeenCalledWith('public:test-user:default', 'u1');
  });

  it('rolls back local message removal and compaction checkpoints if backend deletion fails', async () => {
    vi.spyOn(apiClient, 'deleteConversationMessage').mockRejectedValueOnce(new Error('network error'));
    useStore.setState({ messages: [] });
    const state = useStore.getState();
    state.addMessage({ id: 'u1', role: 'user', content: '第1问', timestamp: 1 });
    state.addMessage({
      id: 'a1',
      role: 'assistant',
      content: '第1答',
      timestamp: 2,
      compactionCheckpoint: {
        version: 1,
        covered_through_message_id: 'a1',
        covered_message_count: 2,
        tokens_before: 1000,
        tokens_after: 200,
        summary: { user_constraints: [], confirmed_facts: [], open_questions: [] },
      },
    });

    const ok = await state.removeMessage('u1');

    expect(ok).toBe(false);
    const restored = useStore.getState().messages;
    expect(restored.some((m) => m.id === 'u1')).toBe(true);
    expect(restored.find((m) => m.id === 'a1')?.compactionCheckpoint?.covered_through_message_id).toBe('a1');
  });

  it('serializes message deletion behind in-flight snapshot sync and uses refreshed session version', async () => {
    let resolveCreate: ((value: Awaited<ReturnType<typeof apiClient.createConversation>>) => void) | undefined;
    vi.spyOn(apiClient, 'createConversation').mockImplementation(
      () => new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    const deleteMessageSpy = vi.spyOn(apiClient, 'deleteConversationMessage').mockResolvedValue({
      success: true,
      session_id: 'public:test-user:default',
      message_id: 'u1',
      deleted: true,
      conversation: { session_id: 'public:test-user:default', version: 6 },
    });
    useStore.setState({ messages: [] });
    const state = useStore.getState();
    state.addMessage({ id: 'u1', role: 'user', content: '第1问', timestamp: 1 });
    state.addMessage({ id: 'a1', role: 'assistant', content: '第1答', timestamp: 2 });

    await vi.waitFor(() => {
      expect(resolveCreate).toBeTypeOf('function');
    });
    const pendingDelete = state.removeMessage('u1');
    await Promise.resolve();
    expect(deleteMessageSpy).not.toHaveBeenCalled();

    resolveCreate!({
      success: true,
      session_id: 'public:test-user:default',
      conversation: { session_id: 'public:test-user:default', version: 5 },
    });
    expect(await pendingDelete).toBe(true);
    expect(deleteMessageSpy).toHaveBeenCalledTimes(1);
    expect(deleteMessageSpy).toHaveBeenCalledWith('public:test-user:default', 'u1', 5);
    expect(useStore.getState().getConversationVersion('public:test-user:default')).toBe(6);
  });

  it('preserves newly added questions and answers added during an in-flight failed delete (local surgical rollback)', async () => {
    const state = useStore.getState();
    useStore.setState({ messages: [] });
    state.addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    await state.flushConversationSync(state.sessionId);

    let rejectDelete!: (err: Error) => void;
    const deleteSpy = vi.spyOn(apiClient, 'deleteConversationMessage').mockImplementation(
      () => new Promise((_, reject) => {
        rejectDelete = reject;
      }),
    );

    const pendingDelete = state.removeMessage('A');
    await vi.waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(rejectDelete).toBeTypeOf('function');
    });

    state.addMessage({ id: 'B', role: 'user', content: 'B', timestamp: 2 });
    expect(useStore.getState().messages.map((m) => m.id)).toEqual(['B']);

    rejectDelete(new Error('offline'));
    expect(await pendingDelete).toBe(false);
    await state.flushConversationSync(state.sessionId);
    expect(useStore.getState().messages.map((m) => m.id)).toEqual(['A', 'B']);
  });

  it('keeps delete queue lock intact after prior snapshot settles so subsequent writes wait and carry incremented version', async () => {
    const state = useStore.getState();
    useStore.setState({ messages: [] });
    let resolveCreate!: (value: Awaited<ReturnType<typeof apiClient.createConversation>>) => void;
    let resolveDelete!: (value: Awaited<ReturnType<typeof apiClient.deleteConversationMessage>>) => void;
    const writeSpy = vi.spyOn(apiClient, 'createConversation').mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    const deleteSpy = vi.spyOn(apiClient, 'deleteConversationMessage').mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveDelete = resolve;
      }),
    );

    state.addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    await vi.waitFor(() => {
      expect(writeSpy).toHaveBeenCalledTimes(1);
      expect(resolveCreate).toBeTypeOf('function');
    });

    const pendingDelete = state.removeMessage('A');
    resolveCreate({
      success: true,
      session_id: state.sessionId,
      conversation: { session_id: state.sessionId, version: 5 },
    });
    await vi.waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(resolveDelete).toBeTypeOf('function');
    });

    state.addMessage({ id: 'B', role: 'user', content: 'B', timestamp: 2 });
    await new Promise((resolve) => setTimeout(resolve, 15));
    const writesBeforeDeleteSettled = writeSpy.mock.calls.length;

    resolveDelete({
      success: true,
      deleted: true,
      message_id: 'A',
      session_id: state.sessionId,
      conversation: { session_id: state.sessionId, version: 6 },
    });
    expect(await pendingDelete).toBe(true);
    await state.flushConversationSync(state.sessionId);

    expect(writesBeforeDeleteSettled).toBe(1);
    expect(writeSpy).toHaveBeenCalledTimes(2);
    expect(writeSpy.mock.calls[1][1]?.expected_version).toBe(6);
  });

  it('drops messages deleted on another device during 409 reconciliation (including empty authoritative session)', async () => {
    const sid = 'public:test-user:reconcile-409';
    useStore.getState().setSessionId(sid);
    const state = useStore.getState();
    useStore.setState({ messages: [] });
    state.setConversationVersion(sid, 1);
    state.addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    state.addMessage({ id: 'B', role: 'user', content: 'B', timestamp: 2 });
    await state.flushConversationSync(sid);

    // 场景 1：另一设备已删除 A，服务器仅剩 B
    vi.spyOn(apiClient, 'deleteConversationMessage').mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    vi.spyOn(apiClient, 'getConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid,
      conversation: {
        session_id: sid,
        version: 2,
        messages: [{ id: 'B', role: 'user', content: 'B', timestamp: 2 }],
      },
    });
    expect(await state.removeMessage('A')).toBe(false);
    await vi.waitFor(() => {
      expect(useStore.getState().messages.map((m) => m.id)).toEqual(['B']);
    });

    // 场景 2：另一设备已清空全部消息，服务器返回空数组
    useStore.setState({
      messages: [
        { id: 'A', role: 'user', content: 'A', timestamp: 1 },
        { id: 'B', role: 'user', content: 'B', timestamp: 2 },
      ],
    });
    vi.spyOn(apiClient, 'deleteConversationMessage').mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    vi.spyOn(apiClient, 'getConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid,
      conversation: { session_id: sid, version: 3, messages: [] },
    });
    expect(await state.removeMessage('A')).toBe(false);
    await vi.waitFor(() => {
      expect(useStore.getState().messages).toEqual([]);
      expect(state.getConversationVersion(sid)).toBe(3);
    });
  });

  it('ignores stale lower-version reconciliation responses and late delete rollbacks after deleting conversation', async () => {
    const sid = 'public:test-user:reconcile-stale';
    useStore.getState().setSessionId(sid);
    const state = useStore.getState();
    useStore.setState({ messages: [] });
    state.setConversationVersion(sid, 8);
    state.addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    await state.flushConversationSync(sid);

    // 场景 3：迟到的版本 7 对账响应不得让版本从 8 回退到 7
    const deleteMsgSpy = vi.spyOn(apiClient, 'deleteConversationMessage')
      .mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    vi.spyOn(apiClient, 'getConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid,
      conversation: {
        session_id: sid,
        version: 7,
        messages: [{ id: 'OLD', role: 'user', content: 'OLD', timestamp: 1 }],
      },
    });
    expect(await state.removeMessage('A')).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.getConversationVersion(sid)).toBe(8);
    expect(useStore.getState().messages.map((m) => m.id)).toEqual(['A']);

    // 场景 4：删除单条消息期间删除整个会话，随后单条删除失败不得复活会话
    deleteMsgSpy.mockClear();
    let rejectDelete!: (err: Error) => void;
    deleteMsgSpy.mockImplementationOnce(
      () => new Promise((_, reject) => {
        rejectDelete = reject;
      }),
    );
    const pendingDelete = state.removeMessage('A');
    await vi.waitFor(() => {
      expect(deleteMsgSpy).toHaveBeenCalledTimes(1);
      expect(rejectDelete).toBeTypeOf('function');
    });

    vi.spyOn(apiClient, 'deleteConversation').mockResolvedValueOnce({ success: true, session_id: sid });
    state.deleteConversation(sid);
    expect(useStore.getState().conversationSummaries.some((item) => item.sessionId === sid)).toBe(false);

    rejectDelete(new Error('offline'));
    expect(await pendingDelete).toBe(false);
    expect(useStore.getState().conversationSummaries.some((item) => item.sessionId === sid)).toBe(false);
  });

  it('handles all four 409 sync/delete races without losing new messages or resurrecting deletions', async () => {
    // 竞态 1：发送新消息 B 的 POST 遇 409（另一设备已删 A），A 不复活、B 保留并按新版本自动重传
    const sid1 = 'public:test-user:race-post-409';
    useStore.getState().setSessionId(sid1);
    const s1 = useStore.getState();
    useStore.setState({ messages: [] });
    s1.setConversationVersion(sid1, 1);
    const writeSpy = vi.spyOn(apiClient, 'createConversation');
    writeSpy.mockResolvedValueOnce({
      success: true,
      session_id: sid1,
      conversation: { session_id: sid1, version: 2, messages: [{ id: 'A', role: 'user', content: 'A', timestamp: 1 }] },
    });
    s1.addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    await s1.flushConversationSync(sid1);

    writeSpy.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    vi.spyOn(apiClient, 'getConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid1,
      conversation: { session_id: sid1, version: 3, messages: [] },
    });
    writeSpy.mockResolvedValueOnce({
      success: true,
      session_id: sid1,
      conversation: { session_id: sid1, version: 4, messages: [{ id: 'B', role: 'user', content: 'B', timestamp: 2 }] },
    });
    s1.addMessage({ id: 'B', role: 'user', content: 'B', timestamp: 2 });
    await s1.flushConversationSync(sid1);
    await vi.waitFor(() => {
      expect(useStore.getState().messages.map((m) => m.id)).toEqual(['B']);
      expect(s1.getConversationVersion(sid1)).toBe(4);
    });
    expect(writeSpy.mock.calls.at(-1)?.[1]?.expected_version).toBe(3);

    // 竞态 2：排队上传 B 期间删除 A，delete 不清空 B 的 pending，删完按新版本上传 B
    const sid2 = 'public:test-user:race-delete-keeps-pending';
    useStore.getState().setSessionId(sid2);
    const s2 = useStore.getState();
    useStore.setState({ messages: [] });
    s2.setConversationVersion(sid2, 5);
    let resolveFirstWrite!: (val: { success: boolean; session_id: string; conversation: { session_id: string; version: number; messages: Array<Record<string, unknown>> } }) => void;
    const writeSpy2 = vi.spyOn(apiClient, 'createConversation')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirstWrite = resolve; }))
      .mockResolvedValueOnce({
        success: true,
        session_id: sid2,
        conversation: { session_id: sid2, version: 8, messages: [{ id: 'B', role: 'user', content: 'B', timestamp: 2 }] },
      });
    const delSpy2 = vi.spyOn(apiClient, 'deleteConversationMessage').mockResolvedValueOnce({
      success: true,
      deleted: true,
      message_id: 'A',
      session_id: sid2,
      conversation: { session_id: sid2, version: 7 },
    });
    s2.addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    await vi.waitFor(() => {
      expect(resolveFirstWrite).toBeTypeOf('function');
    });
    s2.addMessage({ id: 'B', role: 'user', content: 'B', timestamp: 2 });
    const pendingDel2 = s2.removeMessage('A');
    resolveFirstWrite({
      success: true,
      session_id: sid2,
      conversation: { session_id: sid2, version: 6, messages: [{ id: 'A', role: 'user', content: 'A', timestamp: 1 }] },
    });
    expect(await pendingDel2).toBe(true);
    await s2.flushConversationSync(sid2);
    expect(delSpy2).toHaveBeenCalledWith(sid2, 'A', 6);
    expect(writeSpy2.mock.calls.at(-1)?.[1]?.expected_version).toBe(7);
    expect((writeSpy2.mock.calls.at(-1)?.[1]?.messages ?? []).map((m) => m.id)).toEqual(['B']);

    // 竞态 3：存在未同步新消息 B 时删除 A 遇 409（另一设备已删 A 并新增 C），结果保留 [C, B]
    const sid3 = 'public:test-user:race-delete-409-keeps-unsynced';
    useStore.getState().setSessionId(sid3);
    const s3 = useStore.getState();
    useStore.setState({ messages: [] });
    s3.setConversationVersion(sid3, 1);
    vi.spyOn(apiClient, 'createConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid3,
      conversation: { session_id: sid3, version: 2, messages: [{ id: 'A', role: 'user', content: 'A', timestamp: 1 }] },
    });
    s3.addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    await s3.flushConversationSync(sid3);

    useStore.setState({
      messages: [
        { id: 'A', role: 'user', content: 'A', timestamp: 1 },
        { id: 'B', role: 'user', content: 'B', timestamp: 2 },
      ],
    });
    vi.spyOn(apiClient, 'deleteConversationMessage').mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    vi.spyOn(apiClient, 'getConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid3,
      conversation: { session_id: sid3, version: 3, messages: [{ id: 'C', role: 'user', content: 'C', timestamp: 3 }] },
    });
    expect(await s3.removeMessage('A')).toBe(false);
    expect(useStore.getState().messages.map((m) => m.id)).toEqual(['C', 'B']);

    // 竞态 4：删除 A 在途时若 POST 遇 409 返回仍含 A 的快照，不得复活正在删除的 A
    const sid4 = 'public:test-user:race-inflight-delete-no-resurrect';
    useStore.getState().setSessionId(sid4);
    const s4 = useStore.getState();
    useStore.setState({ messages: [] });
    s4.setConversationVersion(sid4, 1);
    let rejectPost4!: (err: Error) => void;
    let resolveDel4!: (val: { success: boolean; deleted: boolean; message_id: string; session_id: string; conversation: { session_id: string; version: number } }) => void;
    vi.spyOn(apiClient, 'createConversation').mockImplementationOnce(
      () => new Promise((_, reject) => { rejectPost4 = reject; }),
    );
    vi.spyOn(apiClient, 'deleteConversationMessage').mockImplementationOnce(
      () => new Promise((resolve) => { resolveDel4 = resolve; }),
    );
    vi.spyOn(apiClient, 'getConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid4,
      conversation: { session_id: sid4, version: 2, messages: [{ id: 'A', role: 'user', content: 'A', timestamp: 1 }] },
    });
    s4.addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    await vi.waitFor(() => {
      expect(rejectPost4).toBeTypeOf('function');
    });
    const pendingDel4 = s4.removeMessage('A');
    rejectPost4(Object.assign(new Error('conflict'), { status: 409 }));
    await vi.waitFor(() => {
      expect(resolveDel4).toBeTypeOf('function');
    });
    expect(useStore.getState().messages.map((m) => m.id)).toEqual([]);
    resolveDel4({
      success: true,
      deleted: true,
      message_id: 'A',
      session_id: sid4,
      conversation: { session_id: sid4, version: 3 },
    });
    expect(await pendingDel4).toBe(true);
    expect(useStore.getState().messages.map((m) => m.id)).toEqual([]);
  });

  it('reconciles pending 409 conflicts after stream ends and tracks SSE-saved message IDs', async () => {
    const sid = 'public:test-user:round5-stream-reconcile';
    vi.spyOn(apiClient, 'createConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid,
      conversation: { session_id: sid, version: 6, messages: [{ id: 'A', role: 'user', content: 'A', timestamp: 1 }, { id: 'B', role: 'user', content: 'B', timestamp: 2 }] },
    });
    useStore.getState().setSessionId(sid);
    useStore.setState({ messages: [] });
    useStore.getState().addMessage({ id: 'A', role: 'user', content: 'A', timestamp: 1 });
    useStore.getState().addMessage({ id: 'B', role: 'user', content: 'B', timestamp: 2 });
    await useStore.getState().flushConversationSync(sid);

    // 1. 模拟生成期间快照写入遇 409 -> 标记待对账，流结束后 reconcilePendingConflict 拉取权威会话
    vi.mocked(apiClient.createConversation).mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    vi.spyOn(apiClient, 'getConversation').mockResolvedValueOnce({
      success: true,
      session_id: sid,
      conversation: {
        session_id: sid,
        version: 9,
        messages: [
          { id: 'B', role: 'user', content: 'B', timestamp: 2 },
          { id: 'E', role: 'user', content: 'E', timestamp: 3 },
          { id: 'C', role: 'user', content: 'C', timestamp: 4 },
          { id: 'Ans1', role: 'assistant', content: 'Answer', timestamp: 5 },
        ],
      },
    });
    useStore.getState().setSessionLoading(sid, true);
    useStore.getState().addMessage({ id: 'C', role: 'user', content: 'C', timestamp: 4 });
    useStore.getState().addMessage({ id: 'Ans1', role: 'assistant', content: 'Answer', timestamp: 5 });
    await useStore.getState().flushConversationSync(sid);
    useStore.getState().setSessionLoading(sid, false);
    await useStore.getState().reconcilePendingConflict(sid);
    expect(useStore.getState().messages.map((m) => m.id)).toEqual(['B', 'E', 'C', 'Ans1']);
    expect(useStore.getState().getConversationVersion(sid)).toBe(9);
    expect(await useStore.getState().flushConversationSync(sid)).toBe(true);

    // 2. SSE 已确认保存的新消息 ID 被另一设备删除后，下一次 409 合并不再重新上传该消息
    useStore.getState().markConversationMessagesSynced(sid, {
      version: 10,
      messageIds: ['Q2', 'Ans2'],
    });
    useStore.getState().addMessage({ id: 'Q2', role: 'user', content: 'Q2', timestamp: 6 });
    useStore.getState().addMessage({ id: 'Ans2', role: 'assistant', content: 'Ans2', timestamp: 7 });
    const write = vi.mocked(apiClient.createConversation)
      .mockClear()
      .mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }))
      .mockResolvedValueOnce({
        success: true,
        session_id: sid,
        conversation: { session_id: sid, version: 12 },
      });
    vi.mocked(apiClient.getConversation).mockResolvedValueOnce({
      success: true,
      session_id: sid,
      conversation: {
        session_id: sid,
        version: 11,
        messages: [
          { id: 'B', role: 'user', content: 'B', timestamp: 2 },
          { id: 'Q2', role: 'user', content: 'Q2', timestamp: 6 },
        ],
      },
    });
    useStore.getState().addMessage({ id: 'D', role: 'user', content: 'D', timestamp: 8 });
    expect(await useStore.getState().flushConversationSync(sid)).toBe(true);
    const uploadedIds = (write.mock.calls.at(-1)?.[1]?.messages ?? []).map((m: { id?: string }) => m.id);
    expect(uploadedIds).not.toContain('Ans2');
    expect(useStore.getState().messages.map((m) => m.id)).toEqual(['B', 'Q2', 'D']);

    // 3. 迟到的低版本 SSE saved 标记不得覆盖已同步版本或已同步消息 ID
    expect(useStore.getState().markConversationMessagesSynced(sid, { version: 5, messageIds: ['stale'] })).toBe(false);
    expect(useStore.getState().getConversationVersion(sid)).toBe(12);
    // 无待同步队列的会话 flushConversationSync 返回 true
    expect(await useStore.getState().flushConversationSync('public:test-user:never-synced')).toBe(true);
  });
});
