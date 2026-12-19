import axios from 'axios';
import { API_BASE_URL } from '../config/runtime';
import { getSupabaseClient } from './supabaseClient';
import { getModelSelectionHeaders, MODEL_SELECTION_HEADER, useModelSelectionStore } from '../store/modelSelection';
import { usesModelSelection } from './modelRequestScope';

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
  },
  timeout: 30_000, // 普通 REST 请求 30s；长任务（聊天/报告/执行）走 SSE 通道不受此限，个别长耗时 POST 在调用处显式覆写
});

function checkedModelHeaders(path: string, accessToken: string | null): Record<string, string> {
  if (!usesModelSelection(path)) return {};
  const { selection, pendingCustom } = useModelSelectionStore.getState();
  if (!accessToken && (selection || pendingCustom)) {
    throw new StreamRequestError('auth_required', '登录状态已失效，请重新登录后使用已选择的模型。', 401);
  }
  return accessToken ? getModelSelectionHeaders() : {};
}

/**
 * 与 axios 拦截器同源的鉴权头构造，供绕过 axios 的流式 fetch 复用（FE-05）。
 */
export async function buildAuthHeaders(path?: string): Promise<Record<string, string>> {
  const client = getSupabaseClient();
  let accessToken: string | null = null;

  if (client) {
    try {
      const { data } = await client.auth.getSession();
      accessToken = data.session?.access_token || null;
    } catch {
      // Session probing is best-effort; unauthenticated requests continue without a token.
    }
  }

  return {
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    ...checkedModelHeaders(path || '', accessToken),
  };
}

api.interceptors.request.use(async (config) => {
  config.headers.delete(MODEL_SELECTION_HEADER);
  const client = getSupabaseClient();
  let accessToken: string | null = null;

  if (client) {
    try {
      const { data } = await client.auth.getSession();
      accessToken = data.session?.access_token || null;
    } catch {
      // Session probing is best-effort; unauthenticated requests continue without a token.
    }
  }

  const modelHeaders = checkedModelHeaders(config.url || '', accessToken);
  if (!accessToken) return config;

  const headers: any = config.headers ?? {};
  if (usesModelSelection(config.url || '')) {
    for (const [name, value] of Object.entries(modelHeaders)) {
      if (typeof headers.set === 'function') headers.set(name, value);
      else headers[name] = value;
    }
  }
  const hasAuthorization = typeof headers.get === 'function'
    ? Boolean(headers.get('Authorization'))
    : Boolean(headers.Authorization);

  if (!hasAuthorization) {
    if (typeof headers.set === 'function') {
      headers.set('Authorization', `Bearer ${accessToken}`);
    } else {
      headers.Authorization = `Bearer ${accessToken}`;
    }
  }

  config.headers = headers;
  return config;
});

// ---------------------------------------------------------------------------
// P1-8: 429 限流全局事件 — UI 层（RateLimitToastListener）监听后弹 toast
// ---------------------------------------------------------------------------

/** 429 限流事件名（CustomEvent，detail: { retryAfterSeconds: number | null }） */
export const RATE_LIMIT_EVENT = 'finsight:rate-limited';

/**
 * 限流事件总线。
 * 用独立 EventTarget 而非 window：拦截器/fetch 不在 React 内无法用 useToast，
 * 且独立总线在测试/SSR 环境下也能工作。
 */
export const rateLimitEvents = new EventTarget();

/** 解析 Retry-After 响应头（秒数格式），无效时返回 null */
export function parseRetryAfter(value: string | null | undefined): number | null {
  if (!value) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

/** 派发全局限流事件，UI 层（RateLimitToastListener）监听后弹 toast */
export function emitRateLimitEvent(retryAfterSeconds: number | null): void {
  try {
    rateLimitEvents.dispatchEvent(
      new CustomEvent(RATE_LIMIT_EVENT, { detail: { retryAfterSeconds } }),
    );
  } catch {
    // CustomEvent 不可用的环境（极老运行时）忽略，不阻断错误处理主流程
  }
}

// 响应拦截器：处理后端返回的非 200 错误
api.interceptors.response.use(
  (response) => response,
  (error) => {
    // P1-8: 429 限流 → 派发全局事件，UI 弹 toast 提示
    if (error.response?.status === 429) {
      emitRateLimitEvent(parseRetryAfter(error.response.headers?.['retry-after']));
    }
    for (const config of [error.config, error.response?.config]) {
      if (!config) continue;
      if (typeof config.headers?.delete === 'function') config.headers.delete(MODEL_SELECTION_HEADER);
      else if (config.headers) delete config.headers[MODEL_SELECTION_HEADER];
      if (/\/api\/models\/test(?:\?|$)/.test(config.url || '')) config.data = '[redacted]';
    }
    if (error.code !== 'ERR_CANCELED') console.error('API Error:', error.response?.status || 'network_error');
    return Promise.reject(error);
  }
);

/**
 * 检查流式 fetch 响应，429 时派发限流事件并抛出友好错误。
 * 其他非 2xx 状态抛出通用 HTTP 错误。
 */
export class StreamRequestError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'StreamRequestError';
    this.code = code;
    this.status = status;
  }
}

export async function ensureStreamResponseOk(response: Response): Promise<void> {
  if (response.ok) return;
  if (response.status === 429) {
    emitRateLimitEvent(parseRetryAfter(response.headers.get('retry-after')));
    throw new Error('请求过于频繁，服务器限流中，请稍后再试');
  }
  try {
    const payload = await response.clone().json();
    if (['model_unavailable', 'model_account_verification_required', 'model_not_available'].includes(payload?.detail?.code)) {
      throw new StreamRequestError('model_unavailable',
        typeof payload.detail.message === 'string' && payload.detail.message.trim()
          ? payload.detail.message : '当前模型暂时不可用，请检查模型设置或稍后重试。', response.status);
    }
  } catch (error) {
    if (error instanceof StreamRequestError) throw error;
  }
  throw new Error(`HTTP error! status: ${response.status}`);
}

// ---------------------------------------------------------------------------
