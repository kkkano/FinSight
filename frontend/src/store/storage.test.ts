import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeLocalStorageSet } from './storage';
import { useStore } from './useStore';

class QuotaMockStorage implements Storage {
  private map = new Map<string, string>();
  private readonly maxBytes: number;
  private readonly alwaysThrow: boolean;
  constructor(maxBytes: number, alwaysThrow = false) {
    this.maxBytes = maxBytes;
    this.alwaysThrow = alwaysThrow;
  }

  get length() {
    return this.map.size;
  }

  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }

  getItem(key: string) {
    return this.map.get(key) ?? null;
  }

  removeItem(key: string) {
    this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }

  setItem(key: string, value: string) {
    if (this.alwaysThrow) {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    }
    const currentBytes = [...this.map.entries()]
      .filter(([k]) => k !== key)
      .reduce((sum, [k, v]) => sum + k.length + v.length, 0);
    if (currentBytes + key.length + value.length > this.maxBytes) {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    }
    this.map.set(key, value);
  }
}

describe('safeLocalStorageSet and auth quota resilience', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('evicts cached message blobs without touching auth/theme keys on quota errors', () => {
    const storage = new QuotaMockStorage(160);
    storage.setItem('sb-project-auth-token', 'keep-token');
    storage.setItem('finsight-theme', 'dark');
    storage.setItem('finsight-messages:public:u1:old', 'x'.repeat(60));
    vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage });

    const written = safeLocalStorageSet('finsight-entry-mode', 'authenticated');

    expect(written).toBe(true);
    expect(storage.getItem('finsight-entry-mode')).toBe('authenticated');
    expect(storage.getItem('sb-project-auth-token')).toBe('keep-token');
    expect(storage.getItem('finsight-theme')).toBe('dark');
    expect(storage.getItem('finsight-messages:public:u1:old')).toBeNull();
  });

  it('allows setEntryMode and setAuthIdentity to succeed in memory even when storage always throws', () => {
    const storage = new QuotaMockStorage(0, true);
    vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage });

    expect(() => useStore.getState().setEntryMode('authenticated')).not.toThrow();
    expect(useStore.getState().entryMode).toBe('authenticated');

    expect(() => useStore.getState().setAuthIdentity({ userId: 'quota-user', email: 'u@example.com' })).not.toThrow();
    expect(useStore.getState().authIdentity?.userId).toBe('quota-user');
    useStore.getState().setAuthIdentity(null);
  });
});
