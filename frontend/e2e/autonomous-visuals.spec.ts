import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { E2E_SESSION_ID, installAuthenticatedSession } from './helpers/auth';

const output = fileURLToPath(new URL('../test-results/autonomous-visuals/', import.meta.url));
mkdirSync(output, { recursive: true });

function buildQqqRows(count = 260) {
  const rows: Array<Record<string, unknown>> = [];
  const end = Date.parse('2026-12-22T00:00:00Z');
  for (let i = count - 1; i >= 0; i -= 1) {
    const date = new Date(end - i * 86_400_000).toISOString().slice(0, 10);
    const idx = count - 1 - i;
    const close = Number((580 + idx * 0.34 + Math.sin(idx / 9) * 8).toFixed(2));
    const ma20 = Number((576 + idx * 0.34 + Math.sin((idx - 4) / 9) * 5).toFixed(2));
    const ma50 = Number((570 + idx * 0.34).toFixed(2));
    rows.push({ date, close, ma20, ma50 });
  }
  return rows;
}

const QQQ_CHART = {
  artifact_id: 'chart_0123456789abcdef',
  version: 2,
  kind: 'chart',
  title: 'QQQ 每日收盘价与均线走势',
  source_refs: ['S1'],
  metadata: {
    ticker: 'QQQ',
    currency: 'USD',
    as_of: '2026-12-22',
    source: 'tencent',
    price_basis: 'unknown',
    frequency: '1d',
  },
  spec: {
    chart_type: 'area',
    x: 'date',
    default_range: '3mo',
    available_ranges: { covered_ranges: ['1mo', '3mo', '6mo', '1y'], extendable_ranges: [] },
    renderer: 'svg',
    series: [
      { field: 'close', name: 'QQQ 收盘价', unit: 'USD', role: 'primary' },
      { field: 'ma20', name: 'MA20', unit: 'USD', role: 'indicator' },
      { field: 'ma50', name: 'MA50', unit: 'USD', role: 'indicator' },
    ],
  },
  data: { rows: buildQqqRows(370) },
};

const EXTENDABLE_CHART = {
  ...QQQ_CHART,
  artifact_id: 'chart_ext0123456789ab',
  title: 'QQQ 三个月快照（支持按需扩展）',
  spec: {
    ...QQQ_CHART.spec,
    default_range: '3mo',
    available_ranges: { covered_ranges: ['1mo', '3mo'], extendable_ranges: ['1y'] },
  },
  data: { rows: buildQqqRows(93) },
};

const MACRO_SVG = {
  artifact_id: 'svg_fedcba9876543210',
  version: 1,
  kind: 'svg',
  title: '降息预期对科技成长股估值传导路径',
  source_refs: ['S2'],
  data: {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 260"><rect x="24" y="60" width="160" height="72" rx="12" fill="var(--svg-card)" stroke="var(--svg-line)"/><text x="104" y="102" text-anchor="middle" fill="var(--svg-fg)" font-size="15">降息预期升温</text><line x1="184" y1="96" x2="260" y2="96" stroke="var(--svg-accent)" stroke-width="2"/><rect x="260" y="60" width="160" height="72" rx="12" fill="var(--svg-card)" stroke="var(--svg-line)"/><text x="340" y="102" text-anchor="middle" fill="var(--svg-fg)" font-size="15">贴现率下行</text><line x1="420" y1="96" x2="496" y2="96" stroke="var(--svg-accent)" stroke-width="2"/><rect x="496" y="60" width="160" height="72" rx="12" fill="var(--svg-card)" stroke="var(--svg-line)"/><text x="576" y="102" text-anchor="middle" fill="var(--svg-up)" font-size="15">QQQ 估值扩张</text></svg>',
    alt: '展示降息预期通过贴现率传导至 QQQ 估值的逻辑链路',
    caption: '自由矢量传导图解（纯静态白名单重建，Blob img 隔离渲染）',
    view_box: '0 0 680 260',
  },
};

async function readPlottedPointCount(page: import('@playwright/test').Page, chartTitle: string) {
  return page.evaluate(async (title) => {
    const { getInstanceByDom } = await import(/* @vite-ignore */ '/src/components/charts/echartsInstance.ts');
    const fig = document.querySelector(`figure[aria-label="${title}"]`);
    const host = fig?.querySelector('.echarts-for-react') as HTMLElement | null;
    if (!host) return { xLen: -1, seriesLen: -1 };
    const inst = getInstanceByDom(host);
    if (!inst) return { xLen: -1, seriesLen: -1 };
    const opt = inst.getOption() as { xAxis?: Array<{ data?: unknown[] }>; series?: Array<{ data?: unknown[] }> };
    return {
      xLen: opt.xAxis?.[0]?.data?.length ?? -1,
      seriesLen: opt.series?.[0]?.data?.length ?? -1,
    };
  }, chartTitle);
}

for (const dark of [true, false]) {
  for (const narrow of [false, true]) {
    test(`interleaved QQQ SVG chart + isolated freeform SVG (${dark ? 'dark' : 'light'} ${narrow ? 'mobile' : 'desktop'})`, async ({ page }) => {
      await page.setViewportSize(narrow ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await page.addInitScript(({ sessionId, dark }) => {
        localStorage.clear();
        localStorage.setItem('finsight-theme', dark ? 'dark' : 'light');
        localStorage.setItem('finsight-session-id', sessionId);
        sessionStorage.setItem('finsight-welcome-gate-passed', '1');
      }, { sessionId: E2E_SESSION_ID, dark });

      await installAuthenticatedSession(page);
      const chartRangeRequests: Array<{ auth?: string; body: Record<string, unknown> }> = [];
      await page.route('**/api/**', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (!pathname.startsWith('/api/')) return route.fallback();
        if (pathname === '/api/execute/chart-range') {
          chartRangeRequests.push({
            auth: route.request().headers().authorization,
            body: (route.request().postDataJSON() ?? {}) as Record<string, unknown>,
          });
          return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
              ticker: 'QQQ',
              period: '1y',
              as_of: '2026-12-22',
              source: 'tencent',
              price_basis: 'unknown',
              rows: buildQqqRows(367),
            }),
          });
        }
        const payload = pathname === '/api/capabilities' ? { ready: true, features: {} }
          : pathname === '/api/models' ? { models: [], default_model_id: null }
            : { success: true, items: [], count: 0, profile: {}, watchlist: [], conversation: { messages: [] } };
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
      });
      await page.route('**/health', (route) => route.fulfill({ contentType: 'application/json', body: '{"status":"healthy"}' }));

      await page.goto('/chat');
      await expect(page.locator('#chat-input')).toBeVisible();

      await page.evaluate(async ({ chart, svg }) => {
        const { useStore } = await import(/* @vite-ignore */ '/src/store/useStore.ts');
        const p1 = 'QQQ 近期出现反弹，收盘站回 20 日均线上方。';
        const p2 = '从估值机制看，纳斯达克 100 久期偏长，对利率预期高度敏感。';
        const p3 = '后续需重点跟踪 BEA 物价与美联储议息节奏。';
        useStore.setState({
          messages: [
            { id: 'u1', role: 'user', content: '分析 QQQ 走势，并解释利率对它的影响', timestamp: Date.now() - 2000 },
            {
              id: 'a1',
              role: 'assistant',
              runId: 'run-visuals',
              runStatus: 'completed',
              timestamp: Date.now() - 1000,
              content: `${p1}\n\n${p2}\n\n${p3}`,
              evidence_pool: [
                { source_id: 'S1', title: 'QQQ 日线收盘数据', source: 'tencent', url: 'https://gu.qq.com/usQQQ.OQ', as_of: '2026-12-22' },
                { source_id: 'S2', title: '美联储 FOMC 会议日程', source: 'federalreserve', url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', as_of: '2026-12-22' },
              ],
              blocks: [
                { id: 'root_text_1', kind: 'text', content: p1, revision: 0, seq: 1, content_phase: 'answer' },
                { id: 'root_artifact_1', kind: 'artifact', artifact: chart, revision: 1, seq: 2, content_phase: 'answer' },
                { id: 'root_text_2', kind: 'text', content: p2, revision: 0, seq: 3, content_phase: 'answer' },
                { id: 'root_artifact_2', kind: 'artifact', artifact: svg, revision: 1, seq: 4, content_phase: 'answer' },
                { id: 'root_text_3', kind: 'text', content: p3, revision: 0, seq: 5, content_phase: 'answer' },
              ],
            },
          ],
        });
      }, { chart: QQQ_CHART, svg: MACRO_SVG });

      // 1. 验证图表使用 ECharts SVG 渲染器与周期按钮切换（检查真实 ECharts 绘制点数）
      const chartFigure = page.getByRole('figure', { name: QQQ_CHART.title });
      await expect(chartFigure).toHaveAttribute('data-renderer', 'svg');
      await expect(chartFigure.locator('.echarts-for-react svg').first()).toBeVisible();

      await expect.poll(() => readPlottedPointCount(page, QQQ_CHART.title)).toEqual({ xLen: 93, seriesLen: 93 });

      await chartFigure.getByRole('button', { name: '1 个月', exact: true }).click();
      await expect(chartFigure.getByRole('button', { name: '1 个月', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => readPlottedPointCount(page, QQQ_CHART.title)).toEqual({ xLen: 32, seriesLen: 32 });

      await chartFigure.getByRole('button', { name: '1 年', exact: true }).click();
      await expect(chartFigure.getByRole('button', { name: '1 年', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => readPlottedPointCount(page, QQQ_CHART.title)).toEqual({ xLen: 367, seriesLen: 367 });

      await chartFigure.getByRole('button', { name: '全部', exact: true }).click();
      await expect(chartFigure.getByRole('button', { name: '全部', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => readPlottedPointCount(page, QQQ_CHART.title)).toEqual({ xLen: 370, seriesLen: 370 });
      expect(chartRangeRequests).toHaveLength(0);

      // 桌面端额外校验：SVG 渲染模式下点击 PNG 导出必须输出真正的 PNG 文件头（89 50 4E 47）
      if (!narrow) {
        const downloadPromise = page.waitForEvent('download');
        await chartFigure.getByRole('button', { name: 'PNG', exact: true }).click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe(`${QQQ_CHART.artifact_id}.png`);
        const filePath = await download.path();
        expect(filePath).toBeTruthy();
        const headerBytes = readFileSync(filePath!).subarray(0, 8);
        expect(Array.from(headerBytes)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      }

      // 2. 验证自由 SVG 仅通过 Blob <img> 隔离渲染，主 DOM 不注入模型 <svg> 节点
      const svgFigure = page.getByTestId('svg-artifact-view');
      await expect(svgFigure).toBeVisible();
      const svgImg = svgFigure.locator('img');
      await expect(svgImg).toHaveAttribute('src', /^blob:/);
      expect(await svgFigure.locator('svg text').count()).toBe(0);

      // 3. 验证严格的 [文字 -> 图表 -> 文字 -> 图解 -> 文字] 顺序
      const orderOk = await page.evaluate(() => {
        const nodes = [
          document.querySelector('[data-block-id="root_text_1"]'),
          document.querySelector('[aria-label="QQQ 每日收盘价与均线走势"]'),
          document.querySelector('[data-block-id="root_text_2"]'),
          document.querySelector('[data-testid="svg-artifact-view"]'),
          document.querySelector('[data-block-id="root_text_3"]'),
        ];
        if (nodes.some((n) => !n)) return false;
        for (let i = 0; i < nodes.length - 1; i += 1) {
          if (!(nodes[i]!.compareDocumentPosition(nodes[i + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING)) {
            return false;
          }
        }
        return true;
      });
      expect(orderOk).toBe(true);

      // 4. 零横向溢出 + 截屏留存 Gate 2 证据
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({
        path: join(output, `autonomous-visuals-${dark ? 'dark' : 'light'}-${narrow ? 'mobile' : 'desktop'}.png`),
        fullPage: false,
      });
    });
  }
}

test('authenticated chart-range extension sends Bearer token and renders extended points', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.addInitScript(({ sessionId }) => {
    localStorage.clear();
    localStorage.setItem('finsight-theme', 'dark');
    localStorage.setItem('finsight-session-id', sessionId);
    sessionStorage.setItem('finsight-welcome-gate-passed', '1');
  }, { sessionId: E2E_SESSION_ID });

  await installAuthenticatedSession(page, { accessToken: 'e2e-chart-range-token' });
  const requests: Array<{ auth?: string; body: Record<string, unknown> }> = [];
  await page.route('**/api/**', (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (!pathname.startsWith('/api/')) return route.fallback();
    if (pathname === '/api/execute/chart-range') {
      requests.push({
        auth: route.request().headers().authorization,
        body: (route.request().postDataJSON() ?? {}) as Record<string, unknown>,
      });
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          ticker: 'QQQ',
          period: '1y',
          as_of: '2026-12-22',
          source: 'tencent',
          price_basis: 'unknown',
          rows: buildQqqRows(367),
        }),
      });
    }
    const payload = pathname === '/api/capabilities' ? { ready: true, features: {} }
      : pathname === '/api/models' ? { models: [], default_model_id: null }
        : { success: true, items: [], count: 0, profile: {}, watchlist: [], conversation: { messages: [] } };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
  });
  await page.route('**/health', (route) => route.fulfill({ contentType: 'application/json', body: '{"status":"healthy"}' }));

  await page.goto('/chat');
  await expect(page.locator('#chat-input')).toBeVisible();

  await page.evaluate(async ({ chart }) => {
    const { useStore } = await import(/* @vite-ignore */ '/src/store/useStore.ts');
    useStore.setState({
      messages: [
        { id: 'u1', role: 'user', content: '看 QQQ 三个月走势', timestamp: Date.now() - 2000 },
        {
          id: 'a1',
          role: 'assistant',
          runId: 'run-ext',
          runStatus: 'completed',
          timestamp: Date.now() - 1000,
          content: '见下方走势图。',
          blocks: [
            { id: 'root_text_1', kind: 'text', content: '见下方走势图。', revision: 0, seq: 1, content_phase: 'answer' },
            { id: 'root_artifact_1', kind: 'artifact', artifact: chart, revision: 1, seq: 2, content_phase: 'answer' },
          ],
        },
      ],
    });
  }, { chart: EXTENDABLE_CHART });

  const chartFigure = page.getByRole('figure', { name: EXTENDABLE_CHART.title });
  await expect(chartFigure.locator('.echarts-for-react svg').first()).toBeVisible();
  await expect.poll(() => readPlottedPointCount(page, EXTENDABLE_CHART.title)).toEqual({ xLen: 93, seriesLen: 93 });

  await chartFigure.getByRole('button', { name: '1 年', exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0].auth).toMatch(/^Bearer \S+/);
  expect(requests[0].body.period).toBe('1y');
  await expect.poll(() => readPlottedPointCount(page, EXTENDABLE_CHART.title)).toEqual({ xLen: 367, seriesLen: 367 });
});
