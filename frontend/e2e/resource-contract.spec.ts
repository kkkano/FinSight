import { expect, test, type Page, type Route } from '@playwright/test';

import { E2E_USER_ID, installAuthenticatedSession } from './helpers/auth';

const json = (route: Route, payload: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) });

async function setup(page: Page) {
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('finsight-theme', 'light');
    sessionStorage.setItem('finsight-welcome-gate-passed', '1');
  });
  await installAuthenticatedSession(page);
  await page.route(/https:\/\/((?:qt|web\.ifzq)\.gtimg\.cn|(?:[a-z0-9-]+\.)?eastmoney\.com|api\.tickertick\.com)\/.*/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: {}, stories: [] }),
  }));
  await page.route('**/health', (route) => json(route, { status: 'healthy' }));
  await page.route('**://*/api/**', (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith('/api/')) return route.fallback();
    if (url.pathname === '/api/capabilities') return json(route, { status: 'ready', ready: true,
      features: { retrieval: { mode: 'hybrid', full_ready: true } } });
    if (url.pathname === '/api/dashboard') {
      const symbol = url.searchParams.get('symbol') || 'AAPL';
      return json(route, { success: true, state: { active_asset: { symbol, type: 'equity', display_name: symbol }, capabilities: { market_chart: true } },
        data: { snapshot: { currency: 'USD' }, charts: {}, news: {}, meta: {} } });
    }
    if (url.pathname.startsWith('/api/stock/price/')) return json(route, { ticker: 'AAPL', data: {
      data: { price: 100, change: 0, change_percent: 0, currency: 'USD' }, quality: 'trusted', provider: 'fixture', as_of: new Date().toISOString(),
    } });
    if (url.pathname === '/api/predictions/eligibility') return json(route, { eligible: false, available: false });
    return json(route, { items: [], count: 0, profile: {}, messages: [], data: {}, stats: null });
  });
}

test('行情与个股页共用自选，切换后读取最新记录', async ({ page }) => {
  await setup(page);
  let items: Array<{ ticker: string; note: string; added_at: string }> = [];
  await page.route('**/api/watchlist**', (route) => {
    const method = route.request().method();
    if (method === 'POST') {
      const { ticker } = route.request().postDataJSON();
      const item = { ticker, note: '', added_at: new Date().toISOString() };
      items = [...items, item];
      return json(route, { item });
    }
    if (method === 'DELETE') {
      const ticker = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1) || '');
      items = items.filter((item) => item.ticker !== ticker);
      return json(route, {});
    }
    return json(route, { items });
  });
  await page.goto('/today');
  await expect(page.getByRole('heading', { name: '热门股票' })).toBeVisible();
  await page.goto('/dashboard/AAPL');
  await page.getByRole('button', { name: '添加自选', exact: true }).click();
  await page.getByRole('textbox', { name: '股票代码', exact: true }).fill('MSFT');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByRole('button', { name: '从自选列表中删除 MSFT' })).toBeVisible();
  await page.getByTestId('sidebar-nav-dashboard').click();
  await expect(page.getByRole('button', { name: '移出自选 MSFT' })).toBeVisible();
  await page.goto('/dashboard/AAPL');
  await page.getByRole('button', { name: '从自选列表中删除 MSFT' }).click();
  await page.getByTestId('sidebar-nav-dashboard').click();
  await expect(page.getByRole('heading', { name: '热门股票' })).toBeVisible();
  expect(items).toEqual([]);
});

test('侧栏移除自选失败可重试，成功后保留当前个股并同步手机和行情页', async ({ page }) => {
  await setup(page);
  const tickers = new Set(['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'TSLA']);
  let attempts = 0;
  await page.route('**/api/watchlist**', (route) => {
    const req = route.request();
    if (req.method() === 'DELETE') {
      if (++attempts === 1) return json(route, { detail: '保存失败' }, 503);
      tickers.delete(new URL(req.url()).pathname.split('/').at(-1)!);
    }
    if (req.method() === 'POST') tickers.add(req.postDataJSON().ticker);
    return json(route, { items: [...tickers].map((ticker) => ({ ticker })) });
  });
  await page.goto('/dashboard/MSFT');
  const sidebar = page.getByTestId('sidebar');
  const remove = (ticker: string) => sidebar.getByRole('button', { name: `将 ${ticker} 移出自选` });
  await expect(remove('TSLA')).toHaveCount(0);
  await remove('MSFT').click();
  await expect(sidebar.getByRole('alert')).toContainText('移除 MSFT 失败');
  await remove('MSFT').press('Enter');
  await expect(remove('MSFT')).toHaveCount(0);
  await expect(sidebar.getByRole('alert')).toHaveCount(0);
  await expect(remove('TSLA')).toBeVisible();
  await expect(page).toHaveURL('/dashboard/MSFT');
  await expect(page.getByRole('button', { name: '加入自选', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 720 });
  await page.reload();
  await page.getByTestId('mobile-sidebar-toggle').click();
  await expect(remove('TSLA')).toBeVisible();
  await expect(remove('MSFT')).toHaveCount(0);
  await expect(remove('AAPL')).toHaveCSS('width', '44px');
  await remove('AAPL').click();
  await expect(remove('AAPL')).toHaveCount(0);
  await expect(sidebar).toBeVisible();
  await expect(page).toHaveURL('/dashboard/MSFT');
  await page.getByTestId('sidebar-nav-dashboard').click();
  await expect(page.getByRole('heading', { name: '我的自选' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'AAPL' })).toHaveCount(0);
  expect([...tickers]).toEqual(['NVDA', 'GOOGL', 'TSLA']);
});

test('account report directory includes both sessions and retries the failed selected detail', async ({ page }, testInfo) => {
  await setup(page);
  const indexRequests: URL[] = [];
  let detailReads = 0;
  await page.route('**/api/reports/index**', (route) => {
    indexRequests.push(new URL(route.request().url()));
    return json(route, { count: 2, items: [
      { report_id: 'first', session_id: 'session-1', title: '第一会话报告', ticker: 'AAPL' },
      { report_id: 'second', session_id: 'session-2', title: '第二会话报告', ticker: 'MSFT' },
    ] });
  });
  await page.route('**/api/reports/replay/*', (route) => {
    const reportId = new URL(route.request().url()).pathname.split('/').at(-1)!;
    if (reportId === 'second' && ++detailReads === 1) return json(route, { detail: '报告详情临时失败' }, 503);
    return json(route, { report: { report_id: reportId, ticker: 'MSFT', company_name: 'Microsoft', title: '跨会话详情',
      summary: '正文已恢复', sentiment: 'neutral', confidence_score: null, generated_at: '2026-10-08T00:00:00Z', sections: [], citations: [] } });
  });
  await page.goto('/history?report=second');
  await expect(page.getByTestId('report-history-item')).toHaveCount(2);
  await expect(page.getByRole('alert')).toContainText('报告详情临时失败');
  const listReads = indexRequests.length;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByText('总体结论：正文已恢复', { exact: true })).toBeVisible();
  expect(detailReads).toBe(2);
  expect(indexRequests.length).toBe(listReads);
  expect(indexRequests.every((url) => !url.searchParams.has('session_id'))).toBe(true);
  await page.getByLabel('报告会话筛选').selectOption('session-2');
  await expect(page.getByTestId('report-history-item')).toHaveCount(1);
  await expect(page.getByTestId('report-history-item')).toContainText('第二会话报告');
  await page.screenshot({ path: testInfo.outputPath('report-history-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('sidebar')).toBeHidden();
  await expect(page.getByTestId('mobile-sidebar-toggle')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('report-history-mobile.png') });
});

test('lexical retrieval is visible despite successful core health', async ({ page }) => {
  await setup(page);
  await page.route('**/api/capabilities', (route) => json(route, { status: 'ready', ready: true,
    features: { retrieval: { mode: 'lexical', full_ready: false } } }));
  await page.goto('/today');
  await expect(page.getByTestId('workspace-health-banner')).toContainText('当前使用词法检索');
});

test('搜索正文与归档报告定位到同一会话，返回时保留检索位置', async ({ page }) => {
  await setup(page);
  const sid = `public:${E2E_USER_ID}:services`;
  const timestamp = Date.now();
  const question = '服务收入增速放缓一半会怎样？';
  const followup = '不同财期的增速如何比较？';
  const report = { report_id: 'services', title: '服务收入分析', ticker: 'AAPL', summary: '分项增速需要按相同财期比较。', sections: [], citations: [] };
  const messages = [
    { id: 'q2', role: 'user', content: question, timestamp },
    { id: 'a2', role: 'assistant', reply_to: 'q2', run_id: 'services-run', content: report.summary, report, followups: [followup], timestamp: timestamp + 1 },
  ];
  await page.route('**/api/conversations/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/search')) {
      if (url.searchParams.get('q') !== '放缓一半') return json(route, { items: [] });
      const items = Array.from({ length: 20 }, (_, i) => ({ session_id: sid, message_id: i === 19 ? 'q2' : `other-${i}`,
        role: 'user', title: `分项分析 ${i + 1}`, snippet: question, timestamp, symbols: ['AAPL'] }));
      return json(route, { items });
    }
    return json(route, { success: true, session_id: sid, conversation: { messages } });
  });
  await page.route('**/api/reports/replay/*', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('session_id') || !url.pathname.endsWith('/services')) return json(route, {}, 404);
    return json(route, { session_id: sid, trace_digest: { run_id: 'services-run' }, report });
  });
  await page.goto('/history?q=放缓一半');
  const last = page.getByRole('link', { name: /分项分析 20/ });
  await last.click();
  await expect(page.locator('#message-q2')).toBeInViewport();
  await page.goBack();
  await expect(page.getByLabel('搜索对话')).toHaveValue('放缓一半');
  await expect(last).toBeInViewport();
  await page.goto('/chat?report_id=services');
  await expect(page.locator('#message-a2')).toBeInViewport();
  await page.reload();
  const answer = page.locator('#message-a2');
  await expect(answer).toHaveCount(1);
  await expect(answer.getByTestId('chat-report-history-services')).toBeHidden();
  await answer.getByRole('button', { name: followup }).click();
  await expect(page.locator('#chat-input')).toHaveValue(followup);
  await expect(page.getByText(`原回答 · ${question}`)).toBeVisible();
  await answer.getByRole('button', { name: '更多操作' }).click();
  const menu = answer.getByRole('group', { name: '更多回答操作' });
  await menu.getByRole('link', { name: '查看已保存的报告' }).click();
  await expect(page).toHaveURL('/history?report=services');
  await expect(page.getByRole('button', { name: '引用报告继续研究' })).toBeVisible();
  await page.goto('/chat?report_id=missing');
  await expect(page.getByText(/原文已移除/)).toBeVisible();
});

test('new route owns the subject while dashboard data is pending or unavailable', async ({ page }) => {
  await setup(page);
  await page.goto('/dashboard/AAPL');
  await expect(page.getByRole('main')).toContainText('AAPL');
  await page.route('**/api/dashboard?symbol=NVDA', async route => {
    await new Promise(resolve => setTimeout(resolve, 1000));
    await json(route, { detail: '本次来源不可用' }, 503);
  });
  await page.goto('/dashboard/NVDA');
  await expect(page.getByRole('main')).toContainText('NVDA');
  await expect(page.getByRole('heading', { name: 'NVDA', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '盯盘动态' })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('Apple');
  await page.locator('header').getByRole('button', { name: '问 AI', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '输入聊天消息' })).toHaveValue(/NVDA/);
});

test('自选移出支持撤销找回，删空后停留在自选空态不乱跳且可切热门股票连续加回', async ({ page }) => {
  await setup(page);
  const tickers = new Set(['AAPL']);
  await page.route('**/api/watchlist**', (route) => {
    const req = route.request();
    if (req.method() === 'DELETE') tickers.delete(decodeURIComponent(new URL(req.url()).pathname.split('/').at(-1) || ''));
    if (req.method() === 'POST') tickers.add(req.postDataJSON().ticker);
    return json(route, { items: [...tickers].map((ticker) => ({ ticker })) });
  });
  await page.route('**/api/market/trending**', (route) => json(route, {
    items: [
      { symbol: 'AAPL', name: 'Apple Inc.', name_zh: '苹果', exchange: 'NASDAQ', market: 'US', asset_type: 'EQUITY', logo_url: '/api/market/logo/AAPL', hot_rank: 1 },
      { symbol: 'NVDA', name: 'NVIDIA Corporation', name_zh: '英伟达', exchange: 'NASDAQ', market: 'US', asset_type: 'EQUITY', logo_url: '/api/market/logo/NVDA', hot_rank: 2 },
    ],
  }));
  await page.route('**/api/market/search**', (route) => json(route, {
    total: 10339,
    query: '',
    source: 'fixture',
    items: [
      { symbol: 'AMZN', name: 'Amazon.com, Inc.', name_zh: '亚马逊', exchange: 'NASDAQ', market: 'US', asset_type: 'EQUITY', logo_url: '/api/market/logo/AMZN' },
      { symbol: 'META', name: 'Meta Platforms, Inc.', name_zh: 'Meta', exchange: 'NASDAQ', market: 'US', asset_type: 'EQUITY', logo_url: '/api/market/logo/META' },
    ],
  }));
  await page.route('**/api/stock/price/**', (route) => json(route, {}, 503));
  await page.route('**/api/stock/kline/**', (route) => json(route, {}, 503));

  await page.goto('/dashboard');
  const sidebar = page.getByTestId('sidebar');
  // 报价失败行仍保留问 AI 按钮，移出自选后同步清理对比勾选
  const appleRow = page.getByRole('article').filter({ hasText: 'AAPL' });
  await expect(appleRow.getByRole('button', { name: '问 AI' })).toBeVisible();
  await appleRow.getByLabel('选择 AAPL 对比').click({ force: true });
  await expect(page.getByRole('button', { name: '取消对比 AAPL' })).toBeVisible();

  // 点击侧栏移出最后一只后：不突然变脸跳成热门股，稳稳停在自选空态，且右下角弹出“撤销”
  await sidebar.getByRole('button', { name: '将 AAPL 移出自选' }).click();
  await expect(page.getByText('已将 AAPL 移出自选')).toBeVisible();
  await expect(page.getByText('还没有自选标的')).toBeVisible();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.getByRole('heading', { name: '我的自选' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: '将 AAPL 移出自选' })).toBeVisible();

  // 切到“热门股票”标签页，点击加自选后仍停留在热门列表，方便连续挑选，且上方自选计数实时更新
  await page.getByRole('tab', { name: '热门股票' }).click();
  await page.getByRole('button', { name: '加入自选 NVDA' }).click();
  await expect(page.getByRole('tab', { name: '热门股票' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: /我的自选.*2/ })).toBeVisible();

  // 点击搜索框弹出“最近热门 / 全部标的”下拉，可切全部标的并直接加自选不关闭面板
  await page.getByLabel('搜索行情').click();
  const picker = page.getByRole('region', { name: '标的快速选择' });
  await expect(picker.getByRole('tab', { name: '最近热门' })).toBeVisible();
  await expect(picker.getByRole('tab', { name: /全部标的.*10,339/ })).toBeVisible();
  await picker.getByRole('tab', { name: /全部标的/ }).click();
  await picker.getByRole('button', { name: '加入自选 AMZN' }).click();
  await expect(picker.getByRole('button', { name: '移出自选 AMZN' })).toBeVisible();
  await page.keyboard.press('Escape');

  // 切回“我的自选”，移出 AAPL 同步清理对比勾选，进个股页后可返回总表
  await page.getByRole('tab', { name: /我的自选.*3/ }).click();
  await page.getByRole('button', { name: '移出自选 AAPL' }).click();
  await expect(page.getByRole('button', { name: '取消对比 AAPL' })).toHaveCount(0);
  await page.goto('/dashboard/NVDA');
  await page.getByRole('link', { name: '返回自选与行情' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('command palette starts a new session instead of retaining the previous context', async ({ page }) => {
  await setup(page);
  await page.goto('/chat');
  const previous = await page.evaluate(() => localStorage.getItem('finsight-session-id'));
  await page.getByTestId('sidebar-nav-command-palette').click();
  await page.getByRole('option', { name: '新建对话', exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('finsight-session-id'))).not.toBe(previous);
});
