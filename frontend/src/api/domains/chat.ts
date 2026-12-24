import { buildApiUrl } from '../../config/runtime';
import { api, buildAuthHeaders, ensureStreamResponseOk } from '../http';
import { parseSSEStream, StreamReadError, withStreamGuards } from '../sse';
import type { StreamOpts } from '../sse';
import type * as Contracts from '../contracts';
import type { ResearchSkill } from '../../types/runtime';

function waitForReconnect(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export const chatApi = {
  async getResearchSkills(signal?: AbortSignal): Promise<ResearchSkill[]> {
    const response = await api.get<{ skills: ResearchSkill[] }>('/api/skills', { signal });
    if (!Array.isArray(response.data.skills)) throw new Error('技能目录格式无效，请稍后重试。');
    return response.data.skills;
  },
  async confirmRunAction(runId: string, actionId: string, payloadHash: string, confirmed: boolean): Promise<{ status: 'completed' | 'cancelled' | 'expired' }> {
    const response = await api.post('/api/execute/runs/' + encodeURIComponent(runId) + '/actions/' + encodeURIComponent(actionId) + '/confirm', {
      payload_hash: payloadHash, confirmed,
    });
    return response.data;
  },
  async sendRunInstruction(runId: string, instruction: string, instructionId: string): Promise<{ status: string; instruction_id: string }> {
    const response = await api.post('/api/execute/runs/' + encodeURIComponent(runId) + '/instructions', {
      instruction, instruction_id: instructionId,
    });
    return response.data;
  },
  async getExecutionRun(runId: string, signal?: AbortSignal): Promise<Contracts.ExecutionRunRecord> {
    const response = await api.get(`/api/execute/runs/${encodeURIComponent(runId)}`, { signal });
    return response.data;
  },
  async listConversationSummaries(signal?: AbortSignal): Promise<Array<Record<string, unknown>>> {
    const { data } = await api.get('/api/conversations', { params: { summary_only: true }, signal });
    if (data.success !== true || !Array.isArray(data.items)) throw new Error('会话列表格式无效');
    return data.items;
  },
async createConversation(
    sessionId?: string,
    payload?: {
      title?: string;
      messages?: Array<Record<string, unknown>>;
      pinned?: boolean;
      archived?: boolean;
      expected_version?: number;
    },
    options?: { headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<{
    success: boolean;
    session_id: string;
    conversation?: Record<string, unknown>;
  }> {
    const response = await api.post('/api/conversations', {
      ...(payload || {}),
      ...(sessionId ? { session_id: sessionId } : {}),
    }, options);
    return response.data;
  },

/**
   * 读取后端会话快照 —— GET /api/conversations/{id}。
   * 用作 localStorage 为空时的回退真相源（换设备 / 清缓存后找回历史消息）。
   * conversation.messages 形如 [{ id, role, content, timestamp }]（后端已 sanitize）。
   */
  async getConversation(sessionId: string): Promise<{
    success: boolean;
    session_id: string;
    conversation?: Record<string, unknown>;
  }> {
    const response = await api.get(
      `/api/conversations/${encodeURIComponent(sessionId)}`,
    );
    return response.data;
  },

async patchConversation(
    sessionId: string,
    payload: {
      title?: string;
      messages?: Array<Record<string, unknown>>;
      pinned?: boolean;
      archived?: boolean;
    },
  ): Promise<{
    success: boolean;
    session_id: string;
    conversation?: Record<string, unknown>;
  }> {
    const response = await api.patch(`/api/conversations/${encodeURIComponent(sessionId)}`, payload);
    return response.data;
  },

async deleteConversation(sessionId: string): Promise<{
    success: boolean;
    session_id: string;
    cleared?: Record<string, unknown>;
  }> {
    const response = await api.delete(`/api/conversations/${encodeURIComponent(sessionId)}`);
    return response.data;
  },

async deleteConversationMessage(sessionId: string, messageId: string, expectedVersion?: number): Promise<{
    success: boolean;
    session_id: string;
    message_id: string;
    deleted?: boolean;
    conversation?: Record<string, unknown>;
  }> {
    const response = await api.delete(
      `/api/conversations/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}`,
      typeof expectedVersion === 'number' ? { params: { expected_version: expectedVersion } } : undefined,
    );
    return response.data;
  },

  async compactConversation(
    sessionId: string,
    payload: {
      focus?: string;
      history?: Array<{ id?: string; role: string; content: string }>;
      expected_version?: number;
    } = {},
  ): Promise<{
    success: boolean;
    status: 'compacted' | 'noop';
    reason?: string;
    message?: string;
    target_message_id?: string;
    compaction?: Record<string, unknown> | null;
    context_usage?: Record<string, unknown> | null;
    conversation_version?: number;
  }> {
    const response = await api.post(`/api/conversations/${encodeURIComponent(sessionId)}/compact`, payload, {
      timeout: 95_000,
    });
    return response.data;
  },

// 流式发送消息 - SSE 逐字输出
  async sendMessageStream(
    body: Contracts.SendMessageBody,
    callbacks: Contracts.SSECallbacks,
    opts: StreamOpts = {},
  ): Promise<void> {
    let response = await fetch(buildApiUrl('/api/execute'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await buildAuthHeaders('/api/execute')) },
      body: JSON.stringify(body),
      signal: opts.signal,
    });

    await ensureStreamResponseOk(response);
    const guarded = withStreamGuards(callbacks, opts);
    const reconnectDelays = opts.reconnectDelaysMs ?? [1000, 3000, 6000, 10000];
    let runId = response.headers.get('X-Run-Id');
    let lastSeq = 0;

    const cancelRun = () => {
      if (!runId || guarded.terminalState() || opts.shouldCancelRunOnAbort?.() === false) return;
      const url = buildApiUrl(`/api/execute/runs/${encodeURIComponent(runId)}/cancel`);
      void buildAuthHeaders().then((headers) => fetch(url, { method: 'POST', headers })).catch(() => undefined);
    };
    const rememberCursor = (data: Record<string, unknown>) => {
      if (typeof data.run_id === 'string' && data.run_id) runId = data.run_id;
      if (typeof data.seq === 'number' && Number.isFinite(data.seq)) lastSeq = Math.max(lastSeq, data.seq);
    };

    opts.signal?.addEventListener('abort', cancelRun, { once: true });
    try {
      if (opts.signal?.aborted) return cancelRun();
      let attempt = 0;
      for (const delay of [0, ...reconnectDelays]) {
        if (attempt > 0 && runId) {
          opts.onConnectionState?.('reconnecting', attempt);
          await waitForReconnect(delay, opts.signal);
          if (opts.signal?.aborted) return;
          try {
            response = await fetch(buildApiUrl(`/api/execute/runs/${encodeURIComponent(runId)}/events?after_seq=${lastSeq}`), {
              method: 'GET', headers: await buildAuthHeaders(), signal: opts.signal,
            });
            await ensureStreamResponseOk(response);
          } catch {
            if (opts.signal?.aborted) return;
            if (attempt === reconnectDelays.length) break;
            attempt += 1;
            continue;
          }
          opts.onConnectionState?.('connected', attempt);
        }
        try {
          await parseSSEStream(response, guarded, { ...opts, disconnectMode: 'throw', onEnvelope: rememberCursor });
        } catch (error) {
          if (!(error instanceof StreamReadError)) throw error;
        }
        if (opts.signal?.aborted || guarded.terminalState()) return;
        if (!runId || attempt === reconnectDelays.length) break;
        attempt += 1;
      }
      opts.onConnectionState?.('lost', attempt);
      guarded.finish(response.status === 410
        ? '连接已过期，内容可能不完整，请重试'
        : '连接中断，内容可能不完整，请重试');
    } finally {
      opts.signal?.removeEventListener('abort', cancelRun);
    }
  },

/**
   * Trigger a non-chat agent execution via ``POST /api/execute``.
   *
   * Returns an SSE stream with the same event format as
   * ``sendMessageStream`` so any consumer can treat both identically.
   *
   * Supports an optional ``AbortSignal`` for cancellation.
   */
  async executeAgent(
    request: Contracts.ExecuteRequest & Record<string, unknown>,
    callbacks: Contracts.SSECallbacks,
    opts: Contracts.ExecuteAgentOptions = {},
  ): Promise<void> {
    const response = await fetch(buildApiUrl(opts.endpoint ?? '/api/execute'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await buildAuthHeaders(opts.endpoint ?? '/api/execute')) },
      body: JSON.stringify(request),
      signal: opts.signal,
    });

    await ensureStreamResponseOk(response);
    const guarded = withStreamGuards(callbacks, opts);
    await parseSSEStream(response, guarded, opts);
    guarded.finish();
  }
};
