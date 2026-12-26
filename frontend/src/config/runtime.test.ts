import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  { dev: false, base: undefined, expected: '' },
  { dev: false, base: '', expected: '' },
  { dev: true, base: undefined, expected: 'http://127.0.0.1:8000' },
  { dev: false, base: ' https://api.example.com/ ', expected: 'https://api.example.com' },
])('构建配置 dev=$dev、API 地址 $base 下的行情和研究入口', async ({ dev, base, expected }) => {
  vi.stubEnv('DEV', dev);
  vi.stubEnv('VITE_API_BASE_URL', base);
  const { API_BASE_URL, buildApiUrl } = await import('./runtime');
  expect(API_BASE_URL).toBe(expected);
  expect(buildApiUrl('/api/stock/price/AAPL')).toBe(`${expected}/api/stock/price/AAPL`);
  expect(buildApiUrl('api/execute')).toBe(`${expected}/api/execute`);
});
