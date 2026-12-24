const MESSAGE_KEY_PREFIX = 'finsight-messages:';

function evictCachedMessages(storage: Storage): boolean {
  const candidates: Array<{ key: string; size: number }> = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(MESSAGE_KEY_PREFIX)) continue;
    const value = storage.getItem(key) ?? '';
    candidates.push({ key, size: value.length });
  }
  if (!candidates.length) return false;
  // 仅回收最大的本地消息缓存，服务端 PostgreSQL 仍是权威事实源；绝不清理登录态、模型或主题配置。
  candidates.sort((a, b) => b.size - a.size);
  for (const item of candidates) {
    storage.removeItem(item.key);
  }
  return true;
}

export function safeLocalStorageGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeLocalStorageSet(key: string, value: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    try {
      if (!evictCachedMessages(window.localStorage)) return false;
      window.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

export function safeSessionStorageGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSessionStorageSet(key: string, value: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
