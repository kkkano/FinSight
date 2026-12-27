import { expect, test, type Page, type Route } from '@playwright/test';

import { E2E_USER_ID, installAuthenticatedSession } from './helpers/auth';

const fulfillJson = (route: Route, payload: unknown, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  body: JSON.stringify(payload),
});

const installCommonRoutes = async (page: Page) => {
  await page.route(/https:\/\/(web\.ifzq\.gtimg\.cn|datacenter\.eastmoney\.com)\/.*/, (route) => route.abort());
  await page.route('**/health', (route) => fulfillJson(route, { status: 'healthy' }));
  await page.route('**/api/user/profile**', (route) => fulfillJson(route, { profile: {} }));
  await page.route('**/api/reports/index**', (route) => fulfillJson(route, { count: 0, items: [] }));
};

test('新访客点击一次直接看行情，浏览过程只读公开接口', async ({ page }) => {
  const personalRequests: string[] = [];
  await installCommonRoutes(page);
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith('/api/')) return route.fallback();
    if (/^\/api\/(watchlist|predictions|conversations|reports|user|monitor)\b/.test(path)) personalRequests.push(path);
    if (path === '/api/dashboard') return fulfillJson(route, {
      state: { active_asset: { symbol: 'GOOGL', display_name: '谷歌', type: 'equity' }, capabilities: {} },
      data: { snapshot: {}, charts: {}, news: {}, meta: {} },
    });
    return fulfillJson(route, { items: [], data: {}, count: 0 });
  });
  await page.goto('/');
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByText('直接看行情').click();
  await expect(page).toHaveURL(/\/dashboard\/GOOGL$/);
  await expect(page.getByRole('heading', { name: '谷歌' })).toBeVisible();
  await page.getByTestId('dashboard-tab-research').click();
  await expect(page.getByText('登录查看与 GOOGL 有关的研究')).toBeVisible();
  expect(personalRequests).toEqual([]);
});

test('新访客无需登录可在欢迎页查看真实苹果跨季财报复核并核对 SEC 原表', async ({ page }) => {
  const personalRequests: string[] = [];
  await installCommonRoutes(page);
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith('/api/')) return route.fallback();
    if (/^\/api\/(watchlist|predictions|conversations|reports|user|monitor)\b/.test(path)) personalRequests.push(path);
    return fulfillJson(route, { github: false, email: false, status: 'unavailable' });
  });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/welcome');
    await expect(page.getByRole('tab', { name: '真实财报复核 · AAPL' })).toBeVisible();
    await page.getByRole('tab', { name: '真实财报复核 · AAPL' }).click();
    await expect(page.getByText('剔除 iPad 后其余产品合计仍同比 −3.91 亿')).toBeVisible();
    await expect(page.getByRole('link', { name: /FY2024 Q2 8-K 附件 99\.1/ })).toHaveAttribute(
      'href',
      'https://www.sec.gov/Archives/edgar/data/320193/000032019324000067/a8-kex991q2202403302024.htm',
    );
    await expect(page.getByRole('link', { name: /FY2024 Q3 8-K 附件 99\.1/ })).toHaveAttribute(
      'href',
      'https://www.sec.gov/Archives/edgar/data/320193/000032019324000080/a8-kex991q3202406292024.htm',
    );
    await page.getByRole('button', { name: '2024-05 · Q2 原判断' }).click();
    await expect(page.getByText('42.0%').first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
  expect(personalRequests).toEqual([]);
});

test('root symbol query redirects to the matching dashboard', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    sessionStorage.setItem('finsight-welcome-gate-passed', '1');
  });
  await installCommonRoutes(page);
  await page.route('**/api/dashboard**', (route) => fulfillJson(route, { ticker: 'AAPL', data: {} }));

  await page.goto('/?symbol=AAPL');

  await expect(page).toHaveURL(/\/dashboard\/AAPL\?symbol=AAPL$/);
});

test('空账号默认进入新对话，旧今日链接打开行情', async ({ page }) => {
  await installAuthenticatedSession(page);
  await installCommonRoutes(page);
  await page.route('**/api/conversations**', (route) => fulfillJson(route, { items: [], conversation: { messages: [] } }));
  await page.route('**/api/watchlist**', (route) => fulfillJson(route, { items: [] }));
  await page.goto('/');
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.locator('#chat-input')).toBeEditable();
  await expect(page.getByLabel('快捷研究模板').getByRole('button')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: /跟踪变化|继续研究/ })).toHaveCount(0);
  await page.goto('/today');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { name: '热门股票' })).toBeVisible();
  await expect(page.getByLabel('搜索行情')).toBeEditable();
  for (const symbol of ['AAPL', 'MSFT', 'NVDA', 'GOOGL']) {
    const image = page.getByRole('article').filter({ hasText: symbol }).locator('img');
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  }
});

test('首页停留期间同步已完成的研究、跟踪变化和其他设备的已读状态', async ({ page }) => {
  const start = Date.now();
  const session = `public:${E2E_USER_ID}:recent`;
  const predictionId = '11111111-1111-4111-8111-111111111111';
  const filing = { id: 'quarter', title: '最新季报', kind: 'filing', source: 'SEC EDGAR',
    published_at: new Date(start + 90_000).toISOString() };
  let complete = false;
  let read = false;
  await page.clock.install({ time: new Date(start) });
  await installAuthenticatedSession(page);
  await installCommonRoutes(page);
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith('/api/')) return route.fallback();
    if (pathname === '/api/conversations') return fulfillJson(route, { success: true, items: [{
      session_id: session, title: '利润率变化', message_count: 2, current_focus: 'AAPL',
      updated_at: start / 1000 + (complete ? 20 : 0), run_status: complete ? 'completed' : 'running',
      last_message_preview: complete ? '利润率上升了两个百分点' : '',
    }] });
    if (pathname === '/api/conversations/search') return fulfillJson(route, { items: [{
      session_id: session, message_id: 'answer', symbols: ['AAPL'], prediction_ids: [predictionId],
      tracking: { focus: '利润率', symbol: 'AAPL', since: start - 1_000, paused: false, later: [], read: read ? [filing.id] : [] },
    }] });
    if (pathname === '/api/conversations/changes') return fulfillJson(route, { items: complete ? [filing] : [] });
    if (pathname === `/api/predictions/${predictionId}`) return fulfillJson(route, {
      prediction: { symbol: 'AAPL', prediction_id: predictionId },
      outcome: complete ? { status: 'hit_target', resolved_at: new Date(start + 30_000).toISOString() } : null,
    });
    return fulfillJson(route, { success: true, items: [], models: [], conversation: { messages: [] } });
  });
  const firstFeed = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/conversations/changes');
  const firstPrediction = page.waitForResponse(`**/api/predictions/${predictionId}`);
  await page.goto('/chat');
  await Promise.all([firstFeed, firstPrediction]);
  const recent = page.getByRole('region', { name: '继续研究' });
  const updates = page.getByRole('region', { name: '跟踪变化' });
  await expect(recent).toContainText('研究中');
  await expect(page.getByText('正在更新跟踪变化…')).toHaveCount(0);
  await expect(updates).toHaveCount(0);
  complete = true;
  await page.clock.fastForward(61_000);
  await expect(recent).toContainText('利润率上升了两个百分点');
  await expect(recent).not.toContainText('研究中');
  await page.clock.fastForward(241_000);
  await expect(updates).toContainText(filing.title);
  await expect(updates).toContainText('达到目标');
  read = true;
  await page.clock.fastForward(61_000);
  await expect(updates).not.toContainText(filing.title);
  await expect(updates).toContainText('达到目标');
});

test('一个报价失败时其余行可用，按行重试', async ({ page }) => {
  await installAuthenticatedSession(page);
  await installCommonRoutes(page);
  await page.route('**/api/watchlist**', (route) => fulfillJson(route, { items: [{ ticker: 'MSFT' }, { ticker: 'AAPL' }] }));
  let fail = true;
  await page.route('**/api/stock/price/**', (route) => {
    const symbol = new URL(route.request().url()).pathname.split('/').at(-1);
    if (fail && symbol === 'MSFT') return fulfillJson(route, {}, 503);
    return fulfillJson(route, { ticker: symbol, data: { data: { price: 233.42, change_percent: 1.08, currency: 'USD' },
      provider: 'fixture', as_of: '2026-09-15T01:30:00Z', quality: 'trusted' } });
  });
  await page.route('**/api/stock/kline/**', (route) => fulfillJson(route, {}, 503));
  await page.goto('/dashboard');
  const apple = page.getByRole('article').filter({ hasText: 'AAPL' });
  const microsoft = page.getByRole('article').filter({ hasText: 'MSFT' });
  await expect(apple).toContainText('233.42');
  await expect(apple).toContainText('fixture');
  await expect(apple).toContainText('2026-09-15');
  await expect(microsoft).toContainText('报价不可用');
  fail = false;
  await microsoft.getByRole('button', { name: /重试/ }).click();
  await expect(microsoft).toContainText('233.42');
  await apple.getByRole('link').click();
  await expect(page).toHaveURL(/\/dashboard\/AAPL$/);
});

test('个人预测失败时可从全部研究重试', async ({ page }) => {
  await installAuthenticatedSession(page);
  await installCommonRoutes(page);
  await page.route('**/api/watchlist**', (route) => fulfillJson(route, { items: [] }));
  await page.route('**/api/predictions/history**', (route) => fulfillJson(route, {
    error: { code: 'prediction_store_unavailable', message: '研究假设暂时不可用' },
  }, 503));
  await page.route('**/api/predictions/stats**', (route) => fulfillJson(route, { stats: null }));
  await page.goto('/history?view=predictions');
  await expect(page.getByRole('button', { name: /重试/ }).first()).toBeVisible();
});
