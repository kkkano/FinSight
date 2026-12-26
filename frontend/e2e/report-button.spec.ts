import { expect, test } from '@playwright/test';

import { E2E_SESSION_ID, installAuthenticatedSession } from './helpers/auth';

const SESSION_ID = E2E_SESSION_ID;

const fulfillJson = async (route: any, payload: unknown, status = 200) => {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  });
};

const dashboardPayload = (symbol = 'AAPL') => ({
  success: true,
  state: {
    active_asset: { symbol, type: 'equity', display_name: symbol },
    capabilities: {
      revenue_trend: true,
      segment_mix: true,
      sector_weights: true,
      top_constituents: true,
      holdings: true,
      market_chart: true,
    },
    watchlist: [{ symbol: 'AAPL', type: 'equity', name: 'Apple' }],
    layout_prefs: { hidden_widgets: [], order: [] },
    news_mode: { mode: 'market' },
    debug: {},
  },
  data: {
    snapshot: { revenue: 100, eps: 3.2, gross_margin: 40, fcf: 10 },
    valuation: { trailing_pe: 32.1 },
    meta: { valuation: { provider: 'e2e', as_of: '2026-12-23T21:00:00Z' } },
    charts: {
      market_chart: [
        { time: 1783814400, open: 178, high: 183, low: 177, close: 181, volume: 1_100_000 },
        { time: 1783900800, open: 181, high: 184, low: 180, close: 182, volume: 1_250_000 },
      ],
      revenue_trend: [],
      segment_mix: [],
      sector_weights: [],
      top_constituents: [],
      holdings: [],
    },
    news: {
      market: [],
      impact: [{
        title: 'Apple launches major AI update',
        url: 'https://example.com/apple-ai',
        source: 'E2E News',
        ts: new Date().toISOString(),
        summary: 'Apple announced a major AI update.',
      }],
    },
  },
});

const parseBody = (route: any): Record<string, any> => {
  try {
    return JSON.parse(route.request().postData() || '{}');
  } catch {
    return {};
  }
};

const fulfillDoneStream = async (route: any, payload: Record<string, unknown> = {}) => {
  await route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: [
      `data: ${JSON.stringify({ type: 'token', content: 'ok' })}\n\n`,
      `data: ${JSON.stringify({ type: 'done', ...payload })}\n\n`,
    ].join(''),
  });
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript((sessionId) => {
    localStorage.clear();
    sessionStorage.setItem('finsight-welcome-gate-passed', '1');
    localStorage.setItem('finsight-session-id', String(sessionId));
    localStorage.setItem(
      'fs_dashboard_active_v1',
      JSON.stringify({ symbol: 'AAPL', type: 'equity', display_name: 'Apple' }),
    );
    localStorage.setItem('fs_dashboard_layout_v1', JSON.stringify({ hidden_widgets: [], order: [] }));
    localStorage.setItem('fs_dashboard_news_mode_v1', JSON.stringify('market'));
  }, SESSION_ID);
  await installAuthenticatedSession(page);

  await page.route('**/api/execute', (route) => fulfillDoneStream(route));
  await page.route('**/api/dashboard**', async (route) => {
    if (!new URL(route.request().url()).pathname.startsWith('/api/')) return route.fallback();
    const symbol = new URL(route.request().url()).searchParams.get('symbol') || 'AAPL';
    await fulfillJson(route, dashboardPayload(symbol));
  });
  await page.route('**/api/user/profile**', (route) => fulfillJson(route, {
    profile: { name: 'E2E User', watchlist: ['AAPL'] },
  }));
  await page.route('**/api/watchlist**', (route) => fulfillJson(route, {
    items: [{ ticker: 'AAPL', note: '', added_at: '2026-07-16T08:00:00Z' }],
  }));
  await page.route('**/api/stock/price/**', (route) => fulfillJson(route, {
    ticker: 'AAPL',
    data: { price: 182, change_percent: 1.1, provider: 'e2e', as_of: '2026-07-16T08:00:00Z' },
  }));
  await page.route('**/api/predictions/latest**', (route) => fulfillJson(route, {
    prediction: null,
    outcome: null,
  }));
  await page.route('**/api/reports/index**', (route) => fulfillJson(route, {
    session_id: SESSION_ID,
    count: 0,
    items: [],
  }));
  await page.route('**/health', (route) => fulfillJson(route, { status: 'ok' }));
});

test('报告模式通过唯一 Chat 执行入口发送', async ({ page }) => {
  let captured: Record<string, any> | null = null;
  await page.unroute('**/api/execute');
  await page.route('**/api/execute', async (route) => {
    captured = parseBody(route);
    await fulfillDoneStream(route);
  });

  await page.goto('/chat');
  await page.locator('#chat-input').fill('分析 AAPL 影响');
  await page.getByTestId('chat-report-toggle-btn').click();
  await page.getByTestId('chat-send-btn').click();

  await expect.poll(() => captured).not.toBeNull();
  expect(captured?.options?.output_mode).toBe('investment_report');
});

test('Dashboard 不挂载第二套聊天输入，Chat 保留唯一发送控件', async ({ page }) => {
  await page.goto('/dashboard/AAPL');
  await expect(page.getByTestId('mini-chat-input')).toHaveCount(0);
  await expect(page.getByTestId('mini-chat-send-btn')).toHaveCount(0);

  await page.goto('/chat');
  await expect(page.getByTestId('chat-send-btn')).toBeVisible();
  await expect(page.getByTestId('chat-report-toggle-btn')).toBeVisible();
});

test('侧边栏只在当前产品路由间切换', async ({ page }) => {
  await page.goto('/chat');
  await page.getByTestId('sidebar-nav-dashboard').click();
  await expect(page).toHaveURL('/dashboard');

  await page.getByTestId('sidebar-nav-chat').click();
  await expect(page).toHaveURL('/chat');
  await page.getByTestId('sidebar-all-research').click();
  await expect(page).toHaveURL('/history');
});

test('指标转入保留独立草稿，发送后新会话没有旧股票或历史', async ({ page }) => {
  const requests: Record<string, any>[] = [];
  await page.route('**/api/execute', async (route) => {
    requests.push(parseBody(route));
    await fulfillDoneStream(route, { response: '市盈率来自该日的样例快照。' });
  });
  await page.goto('/chat');
  const chat = page.locator('#chat-input');
  await chat.fill('原稿仍要保留');
  await page.getByTestId('sidebar-nav-dashboard').click();
  await page.getByLabel('搜索行情').waitFor();
  await page.locator('main article').filter({ hasText: 'AAPL' }).getByRole('link').click();
  await page.getByRole('button', { name: '问 AI · 市盈率' }).click();
  await expect(page.locator('[title*="32.1倍"]')).toContainText('2026-12-23');
  await page.getByTestId('chat-send-btn').click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0].context).toMatchObject({ active_symbol: 'AAPL', selected_metric: { id: 'trailing_pe', value: 32.1 },
    time_range: { end: '2026-12-23T21:00:00Z' } });
  await page.getByTestId('sidebar-nav-chat').click();
  await expect(chat).toHaveValue('');
  await chat.fill('研究 MSFT 的收入增长');
  await page.getByTestId('chat-send-btn').click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1].session_id).not.toBe(requests[0].session_id);
  expect(requests[1].history).toEqual([]);
  expect(requests[1].context?.active_symbol).toBeUndefined();
  expect(requests[1].context?.selected_metric).toBeUndefined();
  await page.getByTestId('sidebar').getByText(/原稿仍要保留/).click();
  await expect(chat).toHaveValue('原稿仍要保留');
});

test('Dashboard 新闻 handoff 进入同一 Chat 会话并保留选择上下文', async ({ page }) => {
  let captured: Record<string, any> | null = null;
  await page.unroute('**/api/execute');
  await page.route('**/api/execute', async (route) => {
    captured = parseBody(route);
    await fulfillDoneStream(route);
  });

  await page.goto('/dashboard/AAPL');
  await page.getByTestId('dashboard-tab-news').click();
  await page.locator('[data-testid^="news-ask-"]').first().click();

  await expect(page).toHaveURL(/\/chat(?:\?|$)/);
  await expect(page.locator('#chat-input')).toHaveValue(/请结合已选内容分析 AAPL/);
  await page.getByTestId('chat-send-btn').click();

  await expect.poll(() => captured).not.toBeNull();
  expect(captured?.session_id).toBe(SESSION_ID);
  expect(captured?.context).toEqual(expect.objectContaining({
    active_symbol: 'AAPL',
    source_view: 'dashboard',
    source_tab: 'news',
  }));
  expect(captured?.context?.selection?.type).toBe('news');
});
