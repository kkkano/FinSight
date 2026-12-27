import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';

const TEST_USER_ID = 'e2e-compact-user';
const DEFAULT_SESSION = `public:${TEST_USER_ID}:default`;

const MODELS = [
  {
    id: 'stepfun:step-5-preview',
    model_id: 'stepfun:step-5-preview',
    label: 'Step 5 Preview',
    model: 'step-5-preview',
    provider: 'stepfun',
    icon_url: '/model-icons/stepfun.png',
    effort_options: ['low', 'medium', 'high'],
    default_effort: 'medium',
    context_window: 1_000_000,
    max_output: 16_384,
    capability_source: 'official_verified',
    vision: true,
    native_tool_calls: true,
    supports_tools: true,
    capability_status: 'supported',
    available: true,
  },
  {
    id: 'system:mini-32k',
    model_id: 'system:mini-32k',
    label: 'Mini 32K Model',
    model: 'mini-32k',
    provider: 'openai_compatible',
    icon_url: null,
    effort_options: ['low', 'high'],
    default_effort: 'low',
    context_window: 32_768,
    max_output: 8_192,
    capability_source: 'runtime_config',
    vision: true,
    native_tool_calls: true,
    supports_tools: true,
    capability_status: 'supported',
    available: true,
  },
];

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

interface ControlledServer {
  conversations: Map<string, Array<Record<string, unknown>>>;
  executePosts: Array<Record<string, unknown>>;
  compactCalls: Array<{ sessionId: string; headers: Record<string, string>; body: Record<string, unknown> }>;
  compactMode: 'auto' | 'noop';
}

async function setupControlledChat(
  page: Page,
  seedConversations?: Record<string, Array<Record<string, unknown>>>,
): Promise<ControlledServer> {
  const server: ControlledServer = {
    conversations: new Map(Object.entries(seedConversations || {})),
    executePosts: [],
    compactCalls: [],
    compactMode: 'auto',
  };

  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url());
    return ['127.0.0.1', 'localhost'].includes(url.hostname)
      ? route.fallback()
      : route.abort('blockedbyclient');
  });
  await page.context().route('**/sw.js*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: "self.addEventListener('install', () => self.skipWaiting());",
    }),
  );

  await page.addInitScript(({ userId, defaultSession }) => {
    if (!sessionStorage.getItem('e2e-compact-initialized')) {
      localStorage.clear();
      sessionStorage.setItem('e2e-compact-initialized', '1');
      sessionStorage.setItem('finsight-welcome-gate-passed', '1');
      localStorage.setItem('finsight-entry-mode', 'pending');
      localStorage.setItem('finsight-session-id', defaultSession);
      localStorage.setItem('finsight-theme', 'light');
    }
    void userId;
  }, { userId: TEST_USER_ID, defaultSession: DEFAULT_SESSION });

  await page.route('**/src/api/supabaseClient.ts*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
        const session = {
          access_token: 'e2e-compact-fake-token',
          user: { id: '${TEST_USER_ID}', email: 'compact@example.test' }
        };
        const client = {
          auth: {
            getSession: async () => ({ data: { session } }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
            signOut: async () => ({ error: null })
          }
        };
        export const getSupabaseClient = () => client;
        export const isSupabaseAuthConfigured = () => true;
      `,
    }),
  );

  await page.route('**/health', (route) => json(route, { status: 'ok' }));
  await page.route('**/diagnostics/**', (route) => json(route, { status: 'ok' }));

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/') || !['fetch', 'xhr'].includes(request.resourceType())) {
      return route.fallback();
    }
    if (pathname === '/api/models') {
      return json(route, { default_model_id: MODELS[0].id, models: MODELS });
    }
    if (pathname === '/api/skills') return json(route, { skills: [] });
    if (pathname === '/api/watchlist') return json(route, { items: [] });
    if (pathname === '/api/dashboard') {
      return json(route, {
        success: true,
        state: { active_asset: { symbol: 'AAPL', display_name: 'Apple', type: 'equity' }, capabilities: {}, watchlist: [] },
        data: { snapshot: {}, valuation: {}, charts: { market_chart: [] }, news: { market: [], impact: [] }, meta: {} },
      });
    }
    if (pathname === '/api/conversations') {
      if (request.method() === 'POST') {
        const body = request.postDataJSON() || {};
        const sid = String(body.session_id || DEFAULT_SESSION);
        if (Array.isArray(body.messages)) {
          server.conversations.set(sid, body.messages);
        } else if (!server.conversations.has(sid)) {
          server.conversations.set(sid, []);
        }
        return json(route, {
          success: true,
          session_id: sid,
          conversation: { session_id: sid, messages: server.conversations.get(sid) || [] },
        });
      }
      const items = [...server.conversations.entries()]
        .filter(([, msgs]) => msgs.some((m) => m.id !== 'welcome'))
        .map(([sid, msgs]) => ({
          session_id: sid,
          title: '压缩与移动端测试会话',
          message_count: msgs.length,
          last_message_preview: String(msgs.at(-1)?.content || ''),
          created_at: 1,
          updated_at: 2,
        }));
      return json(route, { success: true, items, count: items.length });
    }
    if (pathname.startsWith('/api/conversations/') && pathname.endsWith('/compact')) {
      const sid = decodeURIComponent(pathname.slice('/api/conversations/'.length, -'/compact'.length));
      const body = (request.postDataJSON() || {}) as Record<string, unknown>;
      server.compactCalls.push({ sessionId: sid, headers: request.headers(), body });
      const msgs = server.conversations.get(sid) || (Array.isArray(body.history) ? (body.history as Array<Record<string, unknown>>) : []);
      if (server.compactMode === 'noop') {
        return json(route, {
          success: true,
          status: 'noop',
          reason: 'nothing_to_compact',
          message: '当前对话较短或已整理完成，无需重复压缩。',
          compaction: null,
        });
      }
      const assistants = msgs.filter((m) => m.role === 'assistant');
      const targetMsg = assistants.at(-2) || assistants[0];
      const targetId = String(targetMsg?.id || 'a-2');
      const checkpoint = {
        version: 1,
        covered_through_message_id: targetId,
        covered_message_count: 4,
        tokens_before: 4200,
        tokens_after: 540,
        saved_tokens: 3660,
        trigger: 'manual',
        ...(body.focus ? { focus: String(body.focus) } : {}),
        summary: {
          user_constraints: [body.focus ? `重点约束：${String(body.focus)}` : '保留核心财务指标'],
          confirmed_facts: [
            {
              fact: 'AAPL 季度营收与毛利率已从受控财报核对',
              ticker: 'AAPL',
              metric: 'revenue',
              period: 'Q4',
              source_refs: [{ run_id: 'r-2', source_id: '1' }],
            },
          ],
          open_questions: [],
        },
      };
      server.conversations.set(
        sid,
        msgs.map((m) => (m.id === targetId ? { ...m, compaction_checkpoint: checkpoint } : m)),
      );
      server.compactMode = 'noop';
      return json(route, {
        success: true,
        status: 'compacted',
        target_message_id: targetId,
        compaction: checkpoint,
        context_usage: {
          context_window: 1_000_000,
          max_output: 16_384,
          used_tokens: 540,
          estimated_input_tokens: 540,
          system_tokens: 0,
          history_tokens: 540,
          tool_tokens: 0,
          assistant_tokens: 0,
          measurement_source: 'estimated_input',
        },
      });
    }
    if (pathname.includes('/messages/') && request.method() === 'DELETE') {
      return json(route, { success: true, deleted: true });
    }
    if (pathname.startsWith('/api/conversations/') && request.method() === 'GET') {
      const sid = decodeURIComponent(pathname.slice('/api/conversations/'.length));
      return json(route, {
        success: true,
        session_id: sid,
        conversation: { session_id: sid, messages: server.conversations.get(sid) || [] },
      });
    }
    if (pathname === '/api/execute' && request.method() === 'POST') {
      const post = (request.postDataJSON() || {}) as Record<string, unknown>;
      server.executePosts.push(post);
      const sid = String(post.session_id || DEFAULT_SESSION);
      const userMsgId = String(post.client_user_message_id || `u-${Date.now()}`);
      const assistantMsgId = String(post.client_assistant_message_id || `a-${Date.now()}`);
      const runId = String(post.run_id || `run-${Date.now()}`);
      const answer = `已回复：${String(post.query || '')}`;
      const contextUsage = {
        context_window: 1_000_000,
        max_output: 16_384,
        used_tokens: 12_000,
        estimated_input_tokens: 12_000,
        system_tokens: 2_400,
        history_tokens: 4_600,
        tool_tokens: 4_200,
        current_input_tokens: 500,
        assistant_tokens: 300,
        provider_prompt_tokens: 12_000,
        provider_completion_tokens: 180,
        measurement_source: 'provider_usage',
        model: 'step-5-preview',
        effort: 'medium',
        run_id: runId,
        session_id: sid,
      };
      const existing = server.conversations.get(sid) || [];
      server.conversations.set(sid, [
        ...existing,
        { id: userMsgId, role: 'user', content: String(post.query || ''), timestamp: Date.now() },
        {
          id: assistantMsgId,
          role: 'assistant',
          content: answer,
          timestamp: Date.now() + 1,
          run_id: runId,
          reply_to: userMsgId,
          run_status: 'completed',
          answer_status: 'answered',
          context_usage: contextUsage,
        },
      ]);
      const doneEvent = {
        type: 'done',
        run_id: runId,
        session_id: sid,
        run_status: 'completed',
        answer_status: 'answered',
        persistence_status: 'saved',
        response: answer,
        metrics: { context_usage: contextUsage, tool_calls: 0 },
      };
      return route.fulfill({
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify(doneEvent)}\n\n`,
      });
    }
    return json(route, { success: true, items: [], count: 0, messages: [] });
  });

  await page.goto('/chat');
  await expect(page.locator('#chat-input')).toBeVisible();
  return server;
}

test.describe('mobile composer layout, context window switch, compaction and persistence', () => {
  test.beforeEach(async () => {
    // 确保每次用例独立
  });

  test('renders mobile composer toolbar cleanly without overlap or off-screen popovers across 320px/360px/390px', async ({ page }) => {
    await setupControlledChat(page);

    for (const viewport of [
      { width: 320, height: 568 },
      { width: 360, height: 780 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const docOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(docOverflow).toBeLessThanOrEqual(1);

      const controls = [
        page.getByRole('button', { name: '添加PNG图片' }),
        page.getByRole('button', { name: '选择研究技能' }),
        page.getByTestId('chat-report-toggle-btn'),
        page.getByTestId('context-usage-ring'),
        page.getByTestId('chat-model-switcher'),
        page.getByTestId('chat-send-btn'),
      ];
      const boxes = [];
      for (const locator of controls) {
        await expect(locator).toBeVisible();
        const box = await locator.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 0.5);
        boxes.push(box!);
      }
      // 工具栏控件左右有序不重叠
      for (let idx = 1; idx < boxes.length; idx += 1) {
        expect(boxes[idx].x).toBeGreaterThanOrEqual(boxes[idx - 1].x + boxes[idx - 1].width - 1.5);
      }
      // 移动端“深研”标签保持单行不竖向折行
      const reportBtnBox = boxes[2];
      expect(reportBtnBox.height).toBeLessThan(48);

      // 上下文圆环弹层严格落在视口内
      await page.getByTestId('context-usage-ring').click();
      const ringPopover = page.getByTestId('context-usage-popover');
      await expect(ringPopover).toBeVisible();
      const ringBox = await ringPopover.boundingBox();
      expect(ringBox).not.toBeNull();
      expect(ringBox!.x).toBeGreaterThanOrEqual(0);
      expect(ringBox!.x + ringBox!.width).toBeLessThanOrEqual(viewport.width + 0.5);
      await page.keyboard.press('Escape');
      await expect(ringPopover).toBeHidden();

      // 模型选择器弹层严格落在视口内
      await page.getByTestId('chat-model-switcher').click();
      const modelPopover = page.getByTestId('model-effort-popover');
      await expect(modelPopover).toBeVisible();
      const modelBox = await modelPopover.boundingBox();
      expect(modelBox).not.toBeNull();
      expect(modelBox!.x).toBeGreaterThanOrEqual(0);
      expect(modelBox!.x + modelBox!.width).toBeLessThanOrEqual(viewport.width + 0.5);
      await page.keyboard.press('Escape');
      await expect(modelPopover).toBeHidden();
    }
  });

  test('syncs context ring denominator immediately on 1M to 32K model switch and restores across reload', async ({ page }) => {
    await setupControlledChat(page);

    await page.locator('#chat-input').fill('查看当前上下文计量');
    await page.getByTestId('chat-send-btn').click();
    await expect(page.locator('#chat-scroll-container').getByText('已回复：查看当前上下文计量')).toBeVisible();

    await page.getByTestId('context-usage-ring').click();
    await expect(page.getByTestId('context-usage-window')).toContainText('1.0M');
    await expect(page.getByTestId('context-usage-source')).toHaveText('当前预计占用');
    await expect(page.getByTestId('context-usage-effective-budget')).toContainText('72.0k');
    await expect(page.getByTestId('context-usage-provider-prompt')).toContainText('12.0k');
    await page.keyboard.press('Escape');

    // 从 1M 模型切换到 32K 模型
    await page.getByTestId('chat-model-switcher').click();
    await page.getByTestId('quick-model-system:mini-32k').click();
    await page.keyboard.press('Escape');

    await page.getByTestId('context-usage-ring').click();
    await expect(page.getByTestId('context-usage-window')).toContainText('32.8k');
    await expect(page.getByTestId('context-usage-source')).toHaveText('已切模型 · 实时估算');
    await expect(page.getByTestId('context-usage-window')).not.toContainText('1.0M');
    await page.keyboard.press('Escape');

    await page.reload();
    await expect(page.locator('#chat-scroll-container').getByText('已回复：查看当前上下文计量')).toBeVisible();
    await page.getByTestId('context-usage-ring').click();
    await expect(page.getByTestId('context-usage-window')).toContainText('32.8k');
  });

  test('handles /compact command and ring compact button with persistent divider and idempotent noop', async ({ page }) => {
    const server = await setupControlledChat(page, {
      [DEFAULT_SESSION]: [
        { id: 'u-1', role: 'user', content: '第一问：AAPL 基本面', timestamp: 10 },
        { id: 'a-1', role: 'assistant', content: '第一答：营收稳健', timestamp: 11, run_id: 'r-1', reply_to: 'u-1', run_status: 'completed', answer_status: 'answered' },
        { id: 'u-2', role: 'user', content: '第二问：对比毛利率', timestamp: 12 },
        { id: 'a-2', role: 'assistant', content: '第二答：毛利率 46%', timestamp: 13, run_id: 'r-2', reply_to: 'u-2', run_status: 'completed', answer_status: 'answered' },
        { id: 'u-3', role: 'user', content: '第三问：现金流分析', timestamp: 14 },
        { id: 'a-3', role: 'assistant', content: '第三答：自由现金流充沛', timestamp: 15, run_id: 'r-3', reply_to: 'u-3', run_status: 'completed', answer_status: 'answered' },
        { id: 'u-4', role: 'user', content: '第四问：近端估值', timestamp: 16 },
        { id: 'a-4', role: 'assistant', content: '第四答：PE 约 30 倍', timestamp: 17, run_id: 'r-4', reply_to: 'u-4', run_status: 'completed', answer_status: 'answered' },
      ],
    });

    await expect(page.locator('#chat-scroll-container').getByText('第二答：毛利率 46%')).toBeVisible();

    // 显式选择模型以验证 /compact 请求携带 x-finsight-model 选择头
    await page.getByTestId('chat-model-switcher').click();
    await page.getByTestId('quick-model-system:mini-32k').click();
    await page.keyboard.press('Escape');

    // 输入 /compact 保留关键财务约束 并发送（不弹技能报错，调用 POST /api/conversations/{sid}/compact）
    await page.locator('#chat-input').fill('/compact 保留关键财务约束');
    await expect(page.getByTestId('chat-send-btn')).toBeEnabled();
    await page.getByTestId('chat-send-btn').click();

    await expect.poll(() => server.compactCalls.length).toBe(1);
    expect(server.compactCalls[0].body.focus).toBe('保留关键财务约束');
    const encodedModel = server.compactCalls[0].headers['x-finsight-model'];
    expect(encodedModel).toBeTruthy();
    expect(JSON.parse(Buffer.from(encodedModel, 'base64').toString('utf8'))).toMatchObject({
      source: 'system',
      model_id: 'system:mini-32k',
    });

    const divider = page.getByTestId('compaction-divider');
    await expect(divider).toBeVisible();
    await expect(divider).toContainText('已压缩 4 条历史');
    await expect(divider).toContainText('手动压缩');
    // 展开只读摘要并确认原消息仍全部保留
    await divider.locator('summary').click();
    await expect(divider).toContainText('重点约束：保留关键财务约束');
    await expect(divider).toContainText('r-2:1');
    await expect(page.locator('#chat-scroll-container').getByText('第一答：营收稳健')).toBeVisible();
    await expect(page.locator('#chat-scroll-container').getByText('第四答：PE 约 30 倍')).toBeVisible();

    // 刷新页面后，服务端 checkpoint 恢复使分隔条依然存在
    await page.reload();
    await expect(page.getByTestId('compaction-divider')).toBeVisible();
    await expect(page.getByTestId('compaction-divider')).toContainText('已压缩 4 条历史');

    // 从上下文圆环再次点击 [ 压缩上下文 ] 按钮触发 noop 提示，无多余改动
    await page.getByTestId('context-usage-ring').click();
    await page.getByTestId('compact-context-btn').click();
    await expect.poll(() => server.compactCalls.length).toBe(2);
    await expect(page.getByText('无需压缩', { exact: true })).toBeVisible();
    await expect(page.getByTestId('compaction-divider')).toBeVisible();
  });

  test('blocks zero-image retry after reload via server flag and never resurrects cleared context', async ({ page }) => {
    const server = await setupControlledChat(page, {
      [DEFAULT_SESSION]: [
        { id: 'img-u1', role: 'user', content: '分析我上传的财报截图', timestamp: 10 },
        {
          id: 'img-a1',
          role: 'assistant',
          content: '图表中关键增速如下。',
          timestamp: 11,
          run_id: 'img-run-1',
          reply_to: 'img-u1',
          run_status: 'completed',
          answer_status: 'answered',
          has_transient_images: true,
        },
      ],
    });

    await expect(page.locator('#chat-scroll-container').getByText('图表中关键增速如下。')).toBeVisible();
    // 1. 重试带图历史回答 -> 弹窗提示重新附图，回填草稿，且发 0 个 /api/execute 请求
    await page.getByRole('button', { name: '重新研究' }).first().click();
    await expect(page.getByText('请重新附图', { exact: true })).toBeVisible();
    await expect(page.locator('#chat-input')).toHaveValue('分析我上传的财报截图');
    expect(server.executePosts).toHaveLength(0);

    // 2. 清空上下文并刷新 -> 切换到干净新会话，旧消息不复活
    await page.getByRole('button', { name: '清空上下文' }).click();
    await expect(page.getByText('今天想研究什么？')).toBeVisible();
    await expect(page.locator('#chat-scroll-container').getByText('图表中关键增速如下。')).toHaveCount(0);

    await page.reload();
    await expect(page.getByText('今天想研究什么？')).toBeVisible();
    await expect(page.locator('#chat-scroll-container').getByText('图表中关键增速如下。')).toHaveCount(0);
  });

  test('preserves newly sent question and streamed answer on 360px mobile when prior message delete returns 409 conflict', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await setupControlledChat(page, {
      [DEFAULT_SESSION]: [
        { id: 'uq', role: 'user', content: '前次问题甲', timestamp: 1 },
        {
          id: 'aa',
          role: 'assistant',
          content: '上轮回答甲',
          timestamp: 2,
          reply_to: 'uq',
          run_status: 'completed',
          answer_status: 'answered',
          run_id: 'ra',
        },
      ],
    });
    const chat = page.locator('#chat-scroll-container');
    const previousAnswer = chat.getByText('上轮回答甲', { exact: true });
    const currentAnswer = chat.getByText('已回复：这次问题乙', { exact: true });
    await expect(previousAnswer).toBeVisible();

    let resolveDeleteResponse!: () => void;
    let resolveDeleteStarted!: () => void;
    const deleteResponseReady = new Promise<void>((resolve) => {
      resolveDeleteResponse = resolve;
    });
    const deleteStarted = new Promise<void>((resolve) => {
      resolveDeleteStarted = resolve;
    });

    await page.route('**/api/conversations/**/messages/**', async (route) => {
      resolveDeleteStarted();
      await deleteResponseReady;
      await json(route, { detail: { code: 'conversation_version_conflict', message: '版本冲突' } }, 409);
    });

    try {
      await chat.getByRole('button', { name: '更多操作', exact: true }).first().click({ timeout: 4500 });
      await chat.getByRole('button', { name: '删除回答', exact: true }).click();
      await expect(previousAnswer).toHaveCount(0);
      await deleteStarted;

      await page.locator('#chat-input').fill('这次问题乙');
      await page.getByTestId('chat-send-btn').click();
      await expect(currentAnswer).toBeVisible();
    } finally {
      resolveDeleteResponse();
    }

    await expect(previousAnswer).toBeVisible();
    await expect(currentAnswer).toBeVisible();
  });

  test('aborts /compact without sending session B history when switching during sync and sends expected_version without history', async ({ page }) => {
    const secondSession = `public:${TEST_USER_ID}:other`;
    const server = await setupControlledChat(page, {
      [DEFAULT_SESSION]: [{ id: 'a1', role: 'user', content: 'A-original', timestamp: 1 }],
      [secondSession]: [{ id: 'b1', role: 'user', content: 'B-only', timestamp: 2 }],
    });
    server.compactMode = 'noop';

    const chat = page.locator('#chat-scroll-container');
    await expect(chat.getByText('A-original')).toBeVisible();

    let resolveSnapshotStarted!: () => void;
    let releaseSnapshot!: () => void;
    const snapshotStarted = new Promise<void>((resolve) => {
      resolveSnapshotStarted = resolve;
    });
    const snapshotGate = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });

    await page.route('**/api/conversations', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      resolveSnapshotStarted();
      await snapshotGate;
      const body = (route.request().postDataJSON() || {}) as { session_id?: string; messages?: Array<Record<string, unknown>> };
      const sid = body.session_id || DEFAULT_SESSION;
      if (Array.isArray(body.messages)) server.conversations.set(sid, body.messages);
      return json(route, {
        success: true,
        session_id: sid,
        conversation: { session_id: sid, version: 3, messages: server.conversations.get(sid) || [] },
      });
    });
    await page.route(`**/api/conversations/${encodeURIComponent(secondSession)}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return json(route, {
        success: true,
        session_id: secondSession,
        conversation: { session_id: secondSession, version: 5, messages: server.conversations.get(secondSession) || [] },
      });
    });

    await page.locator('#chat-input').fill('A-next');
    await page.getByTestId('chat-send-btn').click();
    await expect(chat.getByText('已回复：A-next')).toBeVisible();
    await snapshotStarted;

    await page.locator('#chat-input').fill('/compact');
    await page.getByTestId('chat-send-btn').click();
    expect(server.compactCalls).toHaveLength(0);

    await page.getByRole('button', { name: /更早/ }).click();
    await page.locator(`[data-session-id="${secondSession}"] button`).first().click();
    await expect(chat.getByText('B-only')).toBeVisible();

    releaseSnapshot();
    await page.waitForTimeout(300);
    expect(server.compactCalls).toHaveLength(0);

    // 切到会话 B 后主动执行 /compact：请求必须指向 B 且只发送 expected_version，不重复传 history
    await page.locator('#chat-input').fill('/compact 关注 B');
    await page.getByTestId('chat-send-btn').click();
    await expect.poll(() => server.compactCalls.length).toBe(1);
    expect(server.compactCalls[0].sessionId).toBe(secondSession);
    expect(server.compactCalls[0].body.expected_version).toBe(5);
    expect(server.compactCalls[0].body.focus).toBe('关注 B');
    expect(server.compactCalls[0].body.history).toBeUndefined();
  });
});
