import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { ToastProvider } from '../ui';
import { WelcomePage } from './WelcomePage';

vi.mock('../../api/supabaseClient', () => ({
  getSupabaseClient: () => null,
  isSupabaseAuthConfigured: () => false,
}));

const renderWelcomeText = (path: string) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider>
          <WelcomePage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  ).replace(/\s+/g, ' ');
};

describe('WelcomePage', () => {
  it('uses the shared application skin', () => {
    const markup = renderWelcomeText('/welcome?from=/chat');

    expect(markup).not.toContain('--bb-');
    expect(markup).not.toContain('linear-gradient(135deg');
    expect(markup).toContain('welcome-page');
    expect(markup).toContain('welcome-title');
  });

  it('offers authenticated login and read-only market access', () => {
    const text = renderWelcomeText('/welcome?from=/chat');

    expect(text).toContain('直接看行情');
    expect(text).toContain('使用 GitHub 登录');
    expect(text).toContain('邮箱验证码登录');
    expect(text).not.toContain('股价走势');
    expect(text).not.toContain('选择股票');
    expect(text).not.toContain('GOOGL');
    expect(text).toContain('示例数据');
    expect(text).toContain('NVDA · NVIDIA');
  });

  it('does not advertise removed product surfaces', () => {
    const text = renderWelcomeText('/welcome?from=/chat');

    expect(text).not.toContain('RAG Inspector');
    expect(text).not.toContain('邮件预警');
    expect(text).not.toContain('7 个研究智能体');
  });
});
