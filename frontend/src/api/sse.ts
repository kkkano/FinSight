import type { RawEventType } from '../types/index';
import type { SSECallbacks } from './contracts';
import { normalizeRuntimeEvent } from '../store/researchStream';

/**
 * P1-2: SSE 读超时（毫秒）。超过该时长未收到任何数据帧（包括后端心跳）
 * 视为连接断开，向用户明确报错而不是让进度条永久卡住。设 0 禁用。
 */
const sseReadTimeoutMs = (): number => {
  const raw = Number(import.meta.env.VITE_SSE_READ_TIMEOUT_MS ?? 30000);
  if (!Number.isFinite(raw)) return 30000;
  return Math.max(0, raw);
};

/** 内部标记：SSE 读超时错误（与业务错误区分） */
const SSE_READ_TIMEOUT_ERROR = 'SSE_READ_TIMEOUT';

export class StreamReadError extends Error {}

export interface StreamOpts {
  traceRawEnabled?: boolean;
  signal?: AbortSignal;
  readTimeoutMs?: number;
  reconnectDelaysMs?: number[];
  onConnectionState?: (state: 'reconnecting' | 'connected' | 'lost', attempt: number) => void;
  shouldCancelRunOnAbort?: () => boolean;
}

export interface GuardedSSECallbacks extends SSECallbacks {
  finish(message?: string): void;
  terminalState(): 'done' | 'error' | null;
}

/** 统一聊天与 Agent SSE 的终态去重和异常结束处理。 */
export function withStreamGuards(
  callbacks: SSECallbacks,
  opts: Pick<StreamOpts, 'signal'> = {},
): GuardedSSECallbacks {
  let terminal: 'done' | 'error' | null = null;
  const guarded: GuardedSSECallbacks = {
    ...callbacks,
    onDone(report, thinking, meta) {
      if (terminal) return;
      terminal = 'done';
      callbacks.onDone?.(report, thinking, meta);
    },
    onError(error, meta) {
      if (terminal) return;
      terminal = 'error';
      if (meta === undefined) callbacks.onError?.(error);
      else callbacks.onError?.(error, meta);
    },
    finish(message = '连接中断，内容可能不完整，请重试') {
      if (!opts.signal?.aborted && !terminal) guarded.onError?.(message);
    },
    terminalState: () => terminal,
  };
  return guarded;
}

type StreamEvent = Record<string, any>;
type ParseOptions = Pick<StreamOpts, 'traceRawEnabled' | 'signal' | 'readTimeoutMs'> & {
  disconnectMode?: 'callback' | 'throw';
  onEnvelope?: (data: Record<string, unknown>) => void;
};

const legacyTypes = new Map([
  ['tool.started', 'tool_start'], ['tool.result', 'tool_end'], ['tool.failed', 'step_error'],
  ['agent.started', 'agent_start'], ['agent.finished', 'agent_done'], ['agent.failed', 'agent_error'],
  ['run.completed', 'done'], ['run.failed', 'error'], ['run.cancelled', 'cancelled'],
]);
const progressTypes = new Set([
  'llm_start', 'llm_end', 'llm_call', 'tool_call', 'cache_hit', 'cache_miss', 'cache_set', 'data_source',
  'api_call', 'agent_step', 'step_start', 'step_done', 'step_error', 'plan_ready', 'pipeline_stage',
  'decision_note', 'system', 'quality_blocked', 'degraded',
]);
const agentTypes = new Set(['supervisor_start', 'agent_start', 'agent_done', 'agent_error', 'forum_start', 'forum_done']);

function progressMessage(data: StreamEvent): string {
  if (data.message) return data.message;
  switch (data.type) {
    case 'step_start':
    case 'step_done':
    case 'step_error': {
      const status = data.type === 'step_start' ? 'started' : data.type.slice(5);
      return `${data.kind || 'step'} ${data.name || data.step_id || ''} ${status}`.trim();
    }
    case 'cache_hit':
    case 'cache_miss':
    case 'cache_set': return `${data.type.replace('_', ' ')}: ${data.key || ''}`;
    case 'api_call': return `${data.method || 'GET'} ${data.endpoint || ''}`;
    case 'data_source': return `${data.source || ''} ${data.query_type || ''}`;
    case 'agent_step': return `${data.agent || ''} ${data.step || ''}`;
    default: return data.type;
  }
}

/** 运行时事件先交付原生消费者，旧消息只接收一次兼容投影。 */
function projectEvent(data: StreamEvent, callbacks: SSECallbacks): StreamEvent | null {
  const runtime = normalizeRuntimeEvent(data);
  if (!runtime) return data;
  callbacks.onRuntimeEvent?.(runtime);
  if (!callbacks.onRuntimeEvent && runtime.type === 'content.delta') {
    callbacks.onToken?.(String(runtime.payload.delta ?? ''));
  }
  const terminal = ['done', 'error', 'cancelled'].includes(data.type);
  if (!terminal && /^(content|reasoning|artifact|snapshot|review|answer|plan)\./.test(runtime.type)) return null;
  const type = terminal ? data.type : legacyTypes.get(runtime.type) ?? runtime.type;
  const event = { ...data, ...runtime.payload, runtime_type: runtime.type, type };
  if (!terminal && (type.startsWith('activity.') || type.startsWith('skill.'))) {
    return { ...event, type: 'trace', visibility: 'user', stage: runtime.type };
  }
  return event;
}

function dispatchEvent(data: StreamEvent, callbacks: SSECallbacks): boolean {
  const step = (stage: string, message: string, result: unknown = data.type === 'thinking' ? data.result : data, eventType = data.type) => {
    callbacks.onThinking?.({
      stage, message, result, eventType, timestamp: data.timestamp || new Date().toISOString(),
      runId: typeof data.run_id === 'string' ? data.run_id : undefined,
      sessionId: typeof data.session_id === 'string' ? data.session_id : undefined,
    });
  };
  switch (data.type) {
    case 'done':
      callbacks.onDone?.(data.report, data.thinking, data);
      return true;
    case 'error':
      callbacks.onError?.(data.message || data.error || '研究没有完成', data);
      return true;
    case 'cancelled':
      step('cancelled', '已停止，保留已生成内容', data, 'trace');
      callbacks.onDone?.(data.report, data.thinking, { ...data, run_status: 'cancelled', answer_status: 'partial' });
      return true;
    case 'token':
      if (data.content) callbacks.onToken?.(data.content);
      break;
    case 'tool_start':
      callbacks.onToolStart?.(data.name);
      step(data.type, data.message || `${data.name || 'tool'} start`);
      break;
    case 'tool_end':
      callbacks.onToolEnd?.();
      step(data.type, data.message || `${data.name || data.tool || 'tool'} end`);
      break;
    case 'trace':
      step(data.stage || 'trace', data.summary || data.title || data.userMessage || data.message || 'trace');
      break;
    case 'thinking':
      step(data.stage || 'any', data.userMessage || data.message);
      break;
    default:
      if (progressTypes.has(data.type)) step(data.stage || data.type, progressMessage(data));
      if (agentTypes.has(data.type)) {
        const agent = data.agent || data.name;
        step(data.type, agent ? `${agent} Agent` : data.message || '', { ...data, agent });
      }
  }
  return false;
}

/** 读取 FinSight 每行一份 JSON 的事件流，连接读超时与运行终态各自处理。 */
export async function parseSSEStream(response: Response, callbacks: SSECallbacks, opts: ParseOptions = {}): Promise<void> {
  const readTimeoutMs = opts.readTimeoutMs ?? sseReadTimeoutMs();
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No reader available');

  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventCounter = 0;

  const logEvent = (rawJson: string, data: StreamEvent) => {
    if (!callbacks.onRawEvent || opts.traceRawEnabled === false) return;
    const type = String(data.type || '').trim() || 'any';
    const stepDone = type === 'thinking' && String(data.stage || '').toLowerCase().includes('step_done');
    callbacks.onRawEvent({
      id: `sse-${data.parseError ? 'err-' : ''}${Date.now()}-${eventCounter++}`,
      timestamp: new Date().toISOString(), eventType: (stepDone ? 'step_done' : type) as RawEventType,
      rawData: rawJson, parsedData: data, size: new Blob([rawJson]).size,
      sessionId: typeof data.session_id === 'string' ? data.session_id : undefined,
      runId: typeof data.run_id === 'string' ? data.run_id : undefined,
    });
  };

  const consumeLine = (line: string) => {
    if (!line.startsWith('data:')) return false;
    const raw = line.slice(5).trimStart();
    let envelope: StreamEvent;
    try {
      envelope = JSON.parse(raw);
    } catch (error) {
      logEvent(raw, { parseError: true, raw, error: String(error) });
      return false;
    }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return false;
    opts.onEnvelope?.(envelope);
    const event = projectEvent(envelope, callbacks);
    if (!event || event.type === 'heartbeat' || event.type === 'keep-alive') return false;
    logEvent(raw, event);
    return dispatchEvent(event, callbacks);
  };

  const readWithTimeout = async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      if (readTimeoutMs <= 0) return await reader.read();
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(SSE_READ_TIMEOUT_ERROR)), readTimeoutMs);
        }),
      ]);
    } catch (error) {
      throw new StreamReadError(error instanceof Error ? error.message : String(error), { cause: error });
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const cancelRead = () => { void reader.cancel().catch(() => undefined); };
  opts.signal?.addEventListener('abort', cancelRead, { once: true });
  try {
    while (!opts.signal?.aborted) {
      const { done, value } = await readWithTimeout();
      if (opts.signal?.aborted) return;
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop() ?? '';
      for (const line of lines) {
        if (opts.signal?.aborted || consumeLine(line)) return;
      }
      if (done) return;
    }
  } catch (error) {
    if (opts.signal?.aborted) return;
    if (!(error instanceof StreamReadError) || error.message !== SSE_READ_TIMEOUT_ERROR) throw error;
    const message = `连接中断：${Math.round(readTimeoutMs / 1000)} 秒未收到服务器数据`;
    if (opts.disconnectMode === 'throw') throw new StreamReadError(message, { cause: error });
    callbacks.onError?.(message);
  } finally {
    opts.signal?.removeEventListener('abort', cancelRead);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
