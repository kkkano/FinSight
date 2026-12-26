// 仅本机启动。与正式应用共用页面，只为这个 Vite 进程提供演示身份、内存记录和流式样例。
import { createServer } from 'vite';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { makeTrackRecordFixture } from '../src/pages/trackRecord.fixtures.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
// Tailwind 从进程工作目录查找配置和扫描源码，允许在仓库根目录直接启动演示。
process.chdir(root);

const fixtures = new Map();
const names = { AAPL: '苹果', MSFT: '微软', NVDA: '英伟达', GOOGL: '谷歌', AMZN: '亚马逊', TSLA: '特斯拉', META: 'Meta' };
const prices = { AAPL: 214.27, MSFT: 458.31, NVDA: 137.92, GOOGL: 191.14, AMZN: 224.72, TSLA: 278.66, META: 612.23 };
const multiple = (symbol) => symbol === 'AAPL' ? 32.1 : 36.2;
const moment = Date.parse('2026-12-23T21:00:00Z');
const day = 86400000;
const date = (offset = 0) => new Date(moment + offset * day).toISOString();
const subject = '服务收入的增长能抵消硬件下滑吗？';
const table = '\n\n| 项目（亿美元） | 上年同期 | 本期 | 变化 |\n|---|---:|---:|---:|\n| 服务收入 | 250 | 280 | +30 |\n| 硬件收入 | 750 | 730 | −20 |\n| 营收合计 | 1,000 | 1,010 | +10 |';
const basis = `**按这组演示数据，服务收入增加的 30 亿美元足以覆盖硬件减少的 20 亿美元。** 合计营收同比增长 1%，但安全余量只有 10 亿美元。[S1]${table}\n\n若服务收入增速降至 8%，增量刚好是 20 亿美元。低于这一水平，硬件下滑就会拖累整体收入。毛利率还需要分项成本才能判断。`;
const evidence = [{ source_id: 'S1', title: '季度收入分项 · 演示财报', source: 'FinSight 演示数据', as_of: date(-21), url: 'http://127.0.0.1:5174/sample/filing' }];
const artifact = {
  artifact_id: 'quarterly-services', kind: 'chart', title: '服务收入增长与硬件缺口（亿美元）', source_refs: ['S1'], dataset_refs: ['quarterly'],
  spec: { chart_type: 'line', x: 'date', series: [{ field: '服务增量', unit: '亿美元' }, { field: '硬件缺口', unit: '亿美元' }] },
  data: { rows: [12, 16, 17, 23, 19, 22, 27, 30].map((value, i) => ({ date: `${2024 + Math.floor((i + 3) / 4)}-${['12', '03', '06', '09'][i % 4]}-28`, 服务增量: value, 硬件缺口: [19, 14, 21, 20, 14, 18, 21, 20][i] })) },
  limitations: ['虚构的同比变化额，仅用于交互演示。'],
};
const followups = ['如果服务增速放缓一半，结果会怎样？', '按服务毛利率 70% 做敏感性分析'];
const blocks = (text, chart = false) => [{ kind: 'text', id: 'answer', content: text, content_phase: 'answer' }, ...(chart ? [{ kind: 'artifact', id: 'chart', artifact }] : [])];
function pair(id, ticker, query, text, days, chart = false) {
  const timestamp = moment + days * day;
  return [{ id: `q-${id}`, role: 'user', content: query, timestamp },
    { id, role: 'assistant', content: text, timestamp: timestamp + 2000, run_id: `run-${id}`, reply_to: `q-${id}`, run_status: 'completed',
      answer_status: 'complete', tickers: [ticker], blocks: blocks(text, chart), evidence_pool: chart ? evidence : [], followups: chart ? followups : [] }];
}
function prediction(symbol, direction, days, status, ref, id = randomUUID()) {
  const close = prices[symbol] || 100;
  const hit = status === 'hit_target';
  const price = hit ? close - 12 : close;
  const long = direction === 'long';
  const prediction = { prediction_id: id, symbol, run_id: `run-${id}`, direction, status, source_type: 'ai',
    created_at: date(days), evidence_as_of: date(days), evidence_provider: '演示日线', prompt_version: 'sample-1',
    confidence: 0.58, thesis: long ? '若放量站上前高，观察主营业务增长带来的估值修复。' : '若跌破区间下沿，估值溢价可能继续收窄。',
    entry_type: 'stop', entry: price + (long ? 2 : -2), stop: price + (long ? -7 : 7), invalidation_price: price + (long ? -8 : 8),
    target1: price + (long ? 12 : -12), target2: price + (long ? 18 : -18), anchor: { price, time: date(days) },
    scenarios: [{ name: '趋势延续', probability: 55, invalidation: '收盘价越过约定的失效位。' },
      { name: '区间震荡', probability: 45, invalidation: '放量突破最近的价格区间。' }] };
  return { prediction, research_ref: ref || null, outcome: { status, prediction_id: id, algorithm_version: '演示日线', evaluated_through: date(),
    market_provider: '演示日线', resolved_at: hit || status === 'invalidated' ? date(-1) : null,
    entry_time: hit ? date(days + 1) : null, entry_price: hit ? prediction.entry : null,
    pct_since_anchor: status === 'data_pending' ? null : 100 * (close - price) / price } };
}
function archive(message, session_id, title) {
  const report = { report_id: `report-${message.id}`, title, ticker: message.tickers.join(', '), generated_at: new Date(message.timestamp).toISOString(),
    summary: message.content.slice(0, 100), synthesis_report: message.content, citations: message.evidence_pool, sections: [
      { title: '核心判断', order: 1, contents: [{ type: 'text', content: message.content }] },
    ] };
  message.report = report;
  return { session_id, report, trace_digest: { run_id: message.run_id }, citations: report.citations };
}
function initial(owner, mode) {
  const apple = `public:${owner}:apple`;
  const msft = `public:${owner}:cloud`;
  const first = pair('valuation', 'AAPL', 'AAPL 的市盈率 32.1 倍贵吗？', '32.1 倍对应约 3.1% 的盈利收益率。要判断溢价是否合理，需要把增长预期和业务结构拆开看。', -20);
  const second = pair('sensitivity', 'AAPL', '如果服务增速放缓一半，利润还能增长吗？', '服务增速从 12% 降到 6%，增量将从 30 亿美元降到 15 亿美元。若硬件仍减少 20 亿美元，收入将净减少 5 亿美元。利润还取决于分项毛利率。', -19);
  const last = pair('services', 'AAPL', subject, basis, -18, true);
  const report = archive(last[1], apple, '苹果服务收入与硬件业务的抵消边界');
  const bound = { kind: 'message', session_id: apple, message_id: 'services', run_id: 'run-services' };
  const old = prediction('AAPL', 'long', -14, 'hit_target', bound, '11111111-1111-4111-8111-111111111111');
  last[1].prediction_ids = [old.prediction.prediction_id];
  last[1].research_tracking = { symbol: 'AAPL', focus: subject, since: moment - 16 * day, read: [], later: [], paused: false, saved: [] };
  const empty = mode === 'empty';
  return { mode, runs: new Map(), tasks: new Map(), watch: new Set(empty ? [] : ['AAPL', 'MSFT', 'NVDA', 'GOOGL']),
    reports: empty ? [] : [report], predictions: empty ? [] : [prediction('AAPL', 'short', -6, 'waiting', null, '22222222-2222-4222-8222-222222222222'), old,
      prediction('MSFT', 'long', -15, 'data_pending'), prediction('NVDA', 'short', -16, 'invalidated')],
    threads: new Map(empty ? [] : [[apple, [...first, ...second, ...last]], [msft, pair('azure', 'MSFT', '微软云业务的增长质量', '云收入的增长要结合资本开支和自由现金流观察。本期演示数据中，收入增速高于经营利润增速，仍要核对折旧压力。', -21)]]) };
}
function record(sid, messages = []) {
  const symbols = new Set(messages.flatMap((message) => message.tickers ?? []));
  return { session_id: sid, title: messages[0]?.content?.slice(0, 30) || '新对话', messages, version: messages.length,
    current_focus: symbols.size === 1 ? [...symbols][0] : undefined,
    message_count: messages.length, updated_at: (messages.at(-1)?.timestamp || Date.now()) / 1000,
    last_message_preview: messages.at(-1)?.content?.slice(0, 72), run_status: 'completed' };
}
function search(store, params) {
  const rows = [];
  const q = (params.get('q') || '').toLowerCase();
  for (const [session_id, messages] of store.threads) {
    let question = '';
    for (const [index, m] of messages.entries()) {
      if (m.role === 'user') question = m.content;
      const symbols = m.tickers || messages[index + 1]?.tickers || [];
      if ((m.role === 'user' && !q) || (params.get('tracked') && !m.research_tracking)) continue;
      if (params.get('status') && m.run_status !== params.get('status')) continue;
      if (params.get('symbol') && !symbols.includes(params.get('symbol'))) continue;
      if (![m.content, ...symbols].some((item) => item?.toLowerCase().includes(q))) continue;
      rows.push({ session_id, message_id: m.id, message_index: index, role: m.role, title: messages[0].content, question, snippet: m.content.slice(0, 200),
        timestamp: m.timestamp, symbols, run_id: m.run_id, report_id: m.report?.report_id, tracking: m.research_tracking, prediction_ids: m.prediction_ids || [] });
    }
  }
  const offset = Number(params.get('cursor')) || 0;
  const end = offset + (Number(params.get('limit')) || 20);
  return { items: rows.sort((a, b) => b.timestamp - a.timestamp).slice(offset, end), next_cursor: rows.length > end ? end : null };
}
function track(message, command) {
  if (command.action === 'cancel') message.research_tracking = null;
  if (command.action === 'follow') message.research_tracking = { read: [], later: [], saved: [], since: Date.now(), ...message.research_tracking,
    symbol: command.symbol, focus: command.focus, paused: false };
  const item = message.research_tracking;
  if (item && ['pause', 'resume'].includes(command.action)) item.paused = command.action === 'pause';
  if (item && command.event) {
    item.read = item.read.filter((key) => key !== command.event);
    item.later = item.later.filter((key) => key !== command.event);
    item[command.action].push(command.event);
    item.saved = (item.saved || []).filter((entry) => entry.id !== command.event);
    if (command.action === 'later' && command.snapshot) item.saved.push(command.snapshot);
  }
  return { tracking: item };
}
function market(symbol) {
  const target = prices[symbol] || 123;
  const pct = { AAPL: 1.27, MSFT: -0.64, NVDA: 2.14, GOOGL: -0.28 }[symbol] || 0.37;
  const phase = { AAPL: 0, MSFT: 2.5, NVDA: 5, GOOGL: 1.4 }[symbol] ?? 0;
  const cents = (price) => Number(price.toFixed(2));
  const rows = [];
  for (let i = 0; i < 365; i++) {
    const time = date(i - 364).slice(0, 10);
    if ([0, 6].includes(new Date(time).getUTCDay())) continue;
    const trend = 0.84 + 0.16 * i / 364 + Math.sin((i - 364) / 8 + phase) * 0.028;
    const sample = trend + Math.cos(i / 2.9 + phase) * 0.009 + Math.sin(i * 2.1 + phase) * 0.006;
    const close = cents(i === 364 ? target : i === 363 ? target / (1 + pct / 100) : target * sample);
    // 从上一交易日收盘价模拟隔夜跳空，开收盘价决定每根 K 线的方向。
    const previousClose = rows.at(-1)?.close ?? close;
    const open = cents(previousClose * (1 + Math.sin(i * 1.7 + phase) * 0.003));
    const high = cents(Math.max(open, close) + target * (0.005 + 0.003 * Math.cos(i + phase)));
    const low = cents(Math.min(open, close) - target * (0.005 + 0.003 * Math.sin(i + phase)));
    rows.push({ time, open, close, high, low, volume: 20000000 + i * 10000 });
  }
  const meta = { provider: '演示行情', status: 'ok', quality: 'trusted', currency: 'USD', as_of: date() };
  const quote = { price: target, change_percent: pct, change: cents(target - rows.at(-2).close), currency: 'USD', data_kind: 'daily_close', source_timestamp: date() };
  const revenue = [101e9, 96e9, 94e9, 98e9];
  const grossProfit = [44e9, 43e9, 41e9, 42e9];
  const netIncome = [21e9, 18e9, 19e9, 20e9];
  const margins = (profits) => profits.map((profit, i) => 100 * profit / revenue[i]);
  const news = [{ title: `${names[symbol] || symbol} 发布季度经营更新（样例）`, url: 'http://127.0.0.1:5174/sample/filing', source: '演示公告', ts: date(-1), summary: '分项营收和利润率发生变化，需核对财期。' }];
  const dashboard = { success: true, state: { active_asset: { symbol, display_name: names[symbol] || symbol, type: 'equity' }, capabilities: { market_chart: true }, watchlist: [], layout_prefs: { hidden_widgets: [], order: [] }, news_mode: { mode: 'market' } },
    data: { snapshot: { index_level: target, currency: 'USD', financial_currency: 'USD', eps: 6.68 },
      valuation: { market_cap: target * 15000000000, currency: 'USD', market_cap_currency: 'USD', trailing_pe: multiple(symbol), price_to_book: 4, dividend_yield: 0.012, beta: 1.17, week52_low: target * 0.72, week52_high: target * 1.12 },
      financials: { periods: ['2026 Q3', '2026 Q2', '2026 Q1', '2025 Q4'], frequency: 'quarterly', currency: 'USD',
        period_ends: ['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31'],
        revenue, net_income: netIncome, eps: [1.7, 1.53, 1.64, 1.81],
        gross_profit: grossProfit, gross_margin: margins(grossProfit), net_margin: margins(netIncome),
        operating_cash_flow: [24e9, 23e9, 21e9, 22e9], free_cash_flow: [20e9, 19e9, 18e9, 19e9] },
      charts: { market_chart: rows.map(({ time, ...bar }) => ({ ...bar, time: Date.parse(time) / 1000, period: time })) },
      news: { market: news, impact: news }, peers: { subject_symbol: symbol, peers: [] },
      meta: { market_chart: meta, valuation: meta, financials: meta, peers: meta, news_impact: meta, news_market: meta } } };
  return { rows, meta, quote, dashboard };
}
function exampleAnswer(store, body) {
  const context = body.context || {};
  const ref = context.research_ref;
  const previous = store.threads.get(body.session_id)?.at(-1);
  const selected = ref?.kind === 'prediction' ? store.predictions.find((entry) => entry.prediction.prediction_id === ref.prediction_id) : undefined;
  const original = ref?.kind === 'message' ? store.threads.get(ref.session_id)?.find((row) => row.id === ref.message_id) : undefined;
  const comparison = context.source_tab === 'compare' ? (context.selections || [context.selection]).map((row) => row?.id).filter((id) => Object.hasOwn(prices, id)) : [];
  const symbol = comparison[0] || context.active_symbol || selected?.prediction.symbol || original?.tickers?.[0] || previous?.tickers?.[0] || 'AAPL';
  const tickers = comparison.length ? comparison : [symbol];
  if (selected) {
    const results = { waiting: '仍在等待触发入场，不能提前计算命中。', hit_target: '样例日线先触及第一目标，结果已结算。',
      data_pending: '日线数据尚未补齐，暂时无法结算。', invalidated: '入场前先触及失效价，本次判断已失效。' };
    return { tickers, text: `**原判断为${selected.prediction.direction === 'long' ? '上行' : '回落'}假设。** ${selected.prediction.thesis}\n\n${results[selected.outcome.status]} 原记录与评分依据可通过下方链接核对。` };
  }
  if (comparison.length === 2) {
    const rows = comparison.map((code) => `| ${code} | ${prices[code]} | ${multiple(code)} | ${(100 / multiple(code)).toFixed(2)}% |`).join('\n');
    return { tickers, text: `**${comparison.join(' 和 ')} 的估值对比**\n\n| 标的 | 收盘价（美元） | 市盈率（倍） | 盈利收益率 |\n|---|---:|---:|---:|\n${rows}\n\n按 2026-12-23 同日演示行情计算。盈利收益率为市盈率的倒数。比较增长质量还需要核实两家公司的同财期收入增速、利润率和现金流。` };
  }
  if (context.selected_metric?.id === 'trailing_pe') {
    const pe = multiple(symbol);
    return { tickers, text: `**${symbol} 的市盈率为 ${pe} 倍，对应约 ${(100 / pe).toFixed(2)}% 的盈利收益率。**\n\n按 2026-12-23 演示快照计算，盈利收益率 = 1 ÷ ${pe}。这组样例仅有当日市盈率，历史分位还需要逐日价格和各期已披露的滚动每股收益。`,
      suggestions: ['如果每股盈利增长 10%，股价不变，市盈率会降到多少？'] };
  }
  if (store.runs.get(original?.run_id || previous?.run_id)?.metric === 'trailing_pe') {
    const pe = multiple(symbol);
    return { tickers, text: `**按 ${symbol} 的演示估值，股价不变、每股盈利增长 10% 时，市盈率降至 ${(pe / 1.1).toFixed(1)} 倍。**\n\n计算方式为 ${pe} ÷ 1.10。这是固定的敏感性样例，换时间窗口计算历史分位还需要过去各期的估值序列。` };
  }
  if (ref && symbol === 'AAPL') {
    return { tickers, text: `**新一季的服务增量只覆盖了硬件缺口的 75%。** 原判断需要修正。[S1]\n\n上次服务收入增加 30 亿美元，硬件减少 20 亿美元。本季服务收入只增加 15 亿美元，硬件仍减少 20 亿美元，合计减少 5 亿美元。\n\n这是同口径的演示对照。若财报重述，应分别核对当时披露值和修订值。`,
      sources: [{ ...evidence[0], title: '新旧季度披露对照 · 演示财报', as_of: date(-2) }] };
  }
  if (symbol === 'AAPL') {
    const intro = context.active_symbol || previous ? '' : '当前演示苹果服务收入的固定样例。可从「自选与行情」选择其他股票和指标。\n\n';
    return { tickers, text: intro + basis, chart: true, sources: evidence, suggestions: followups };
  }
  return { tickers, text: `**${symbol} 的估值要结合增长和现金流一起看。** 演示日线价格为 ${prices[symbol] || 123} 美元，市盈率为 ${multiple(symbol)} 倍。\n\n下一步应核对利润增长是否来自主营业务，以及经营现金流能否覆盖新增资本开支。` };
}
async function execute(store, body, res) {
  const ref = body.context?.research_ref;
  const { tickers, text, chart = false, sources = [], suggestions = [] } = exampleAnswer(store, body);
  const symbol = tickers[0];
  const id = body.run_id;
  const task = { stopped: false, instructions: [], metric: body.context?.selected_metric?.id };
  store.runs.set(id, task);
  let seq = 0;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Run-Id': id });
  const emit = (event) => res.write(`data: ${JSON.stringify({ schema_version: 2, run_id: id, session_id: body.session_id, seq: ++seq, ...event })}\n\n`);
  emit({ type: 'tool.started', payload: { tool_call_id: 'data', name: 'get_stock_price', label: `核对 ${symbol} 的演示数据` } });
  await wait(900);
  emit({ type: 'tool.result', payload: { tool_call_id: 'data', name: 'get_stock_price', status: 'done', summary: '已读取演示快照', label: '核对日线与财报' } });
  let content = '';
  for (const chunk of text.split(/(?<=。|\n\n)/u)) {
    if (task.stopped) break;
    emit({ type: 'token', runtime_type: 'content.delta', block_id: 'answer', content: chunk });
    content += chunk;
    await wait(340);
  }
  if (task.stopped) return res.end();
  if (task.instructions.length) content += `\n\n已收到追加要求，演示回答仅展示固定样例。`;
  if (chart) emit({ type: 'artifact.ready', payload: { artifact } });
  const user = { id: body.client_user_message_id, role: 'user', content: body.query, timestamp: Date.now(), run_id: id };
  const answer = { id: body.client_assistant_message_id, role: 'assistant', timestamp: Date.now() + 1, run_id: id, reply_to: user.id,
    content, tickers, research_ref: ref, evidence_pool: sources, blocks: blocks(content, chart), run_status: 'completed',
    answer_status: 'complete', followups: suggestions };
  if (body.options?.output_mode === 'investment_report') store.reports.unshift(archive(answer, body.session_id, `${symbol} 经营与估值研究（演示）`));
  const messages = (store.threads.get(body.session_id) || []).filter((m) => ![user.id, answer.id].includes(m.id));
  messages.push(user, answer);
  store.threads.set(body.session_id, messages);
  const result = { type: 'done', response: content, persistence_status: 'saved', run_status: 'completed', report: answer.report,
    assistant_message: answer, user_message_id: user.id, current_focus: symbol, blocks: answer.blocks, conversation_version: messages.length, evidence_pool: answer.evidence_pool };
  task.result = result;
  emit(result);
  res.end();
}

function previewSession(req, res) {
  const cookie = req.headers.cookie?.split('; ').find((part) => part.startsWith('research-preview='))?.slice(17);
  if (cookie && fixtures.has(cookie)) return cookie;
  const owner = `sample-${randomUUID()}`;
  fixtures.set(owner, initial(owner, 'returning'));
  res.setHeader('Set-Cookie', `research-preview=${owner}; Path=/; HttpOnly; SameSite=Strict`);
  return owner;
}
async function serve(req, res, next) {
  const url = new URL(req.url, 'http://127.0.0.1:5174');
  const path = decodeURIComponent(url.pathname);
  if (!path.startsWith('/api/') && !['/health', '/sample/filing', '/sample/reset', '/src/api/supabaseClient.ts'].includes(path)) return next();
  if (req.headers.host !== '127.0.0.1:5174') { res.writeHead(403); return res.end(); }
  const owner = previewSession(req, res);
  const store = fixtures.get(owner);
  const params = url.searchParams;
  const parts = path.split('/');
  const last = parts.at(-1);
  res.setHeader('Cache-Control', 'no-store');
  function json(data, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  }
  const missing = () => json({ detail: '未找到这条演示记录' }, 404);
  if (path === '/src/api/supabaseClient.ts') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    return res.end(`const session = { user: { id: '${owner}', email: '演示账户' }, access_token: 'local-fixture' };
      const client = { auth: { getSession: async () => ({data:{session}}), onAuthStateChange: () => ({data:{subscription:{unsubscribe(){}}}}) } };
      export const isSupabaseAuthConfigured = () => true;
      export const getSupabaseClient = () => client;`);
  }
  if (path === '/sample/filing') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<html lang="zh-CN"><meta name="viewport" content="width=device-width"><title>模拟财报</title><main style="font:17px/2 system-ui;max-width:680px;margin:8vh auto;padding:24px"><h1>苹果 · 模拟财报</h1><p>虚构的同比变化额，单位为亿美元。</p><p>原披露　服务 +30，硬件 −20，合计 +10。</p><p>新披露　服务 +15，硬件 −20，合计 −5。</p><a href="/history?view=tracking">返回跟踪</a></main></html>');
  }
  if (path === '/sample/reset' && req.method === 'POST') {
    const nextOwner = `sample-${randomUUID()}`;
    fixtures.set(nextOwner, initial(nextOwner, params.get('mode')));
    res.setHeader('Set-Cookie', `research-preview=${nextOwner}; Path=/; HttpOnly; SameSite=Strict`);
    return json({ ok: true });
  }
  let body = {};
  if (req.method === 'POST' || req.method === 'PATCH') {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    body = JSON.parse(Buffer.concat(data).toString() || '{}');
  }
  if (path === '/health') return json({ status: 'healthy' });
  if (path === '/api/capabilities') return json({ features: { retrieval: { mode: 'hybrid' } } });
  if (path === '/api/models') return json({ models: [{ id: 'system:server-default', model: 'sample', provider: 'system',
    label: '演示样例', available: true, vision: false, effort_options: [], default_effort: null }], default_model_id: 'system:server-default' });
  if (path === '/api/benchmarks/us20-v1/track-record') return json(makeTrackRecordFixture());
  if (path === '/api/monitor/comments/stream') { res.writeHead(204); return res.end(); }
  if (path === '/api/watchlist' || parts[2] === 'watchlist') {
    if (req.method === 'POST') store.watch.add(body.ticker);
    if (req.method === 'DELETE') store.watch.delete(last);
    return json({ success: true, items: [...store.watch].map((ticker) => ({ ticker, note: names[ticker], added_at: date(-6) })) });
  }
  if (path.startsWith('/api/market/logo/')) {
    if (!Object.hasOwn(names, last)) return missing();
    res.writeHead(302, { Location: `/company-icons/${last}.png` });
    return res.end();
  }
  if (path.startsWith('/api/market/')) {
    const items = Object.entries(names).filter(([symbol, name]) => `${symbol} ${name}`.toLowerCase().includes((params.get('q') || '').toLowerCase()))
      .map(([symbol, name]) => ({ symbol, name, name_zh: name, exchange: 'NMS', market: 'US', asset_type: 'equity' }));
    return json({ items, total: items.length });
  }
  if (path.startsWith('/api/stock/') || path === '/api/dashboard') {
    const symbol = params.get('symbol') || last;
    if (store.mode === 'failure' && symbol === 'MSFT' && path.startsWith('/api/stock/')) return json({ detail: '演示行情暂不可用' }, 503);
    const { rows, meta, quote, dashboard } = market(symbol);
    if (path === '/api/dashboard') return json(dashboard);
    if (parts[3] === 'company') return json({ ticker: symbol, name: names[symbol], status: 'ok', currency: 'USD', exchange: 'NMS', as_of: date() });
    if (parts[3] === 'price') return json({ ticker: symbol, data: { ...meta, data: quote } });
    return json({ ticker: symbol, data: { ...meta, data: rows, kline_data: rows } });
  }
  if (path === '/api/conversations/search') return json(search(store, params));
  if (path === '/api/conversations/changes') return json({ items: params.get('symbol') !== 'AAPL' ? [] : [
    { id: 'new-quarter', kind: 'filing', title: '新季报披露，服务收入增量降至 15 亿美元', published_at: date(-2), source: '模拟财报', url: 'http://127.0.0.1:5174/sample/filing' },
    { id: 'new-event', kind: 'news', title: '苹果公布服务业务本季经营数据', published_at: date(-3), source: '模拟报道', url: 'http://127.0.0.1:5174/sample/filing' },
  ], unavailable: store.mode === 'failure' ? ['新闻'] : [] });
  if (path === '/api/conversations' && req.method === 'GET') return json({ success: true, items: [...store.threads].map(([id, messages]) => record(id, messages)) });
  if (parts[2] === 'conversations') {
    const sid = parts[3] || body.session_id;
    let messages = store.threads.get(sid) || [];
    if (last === 'tracking') {
      const m = messages.find((row) => row.id === parts[5]);
      return m ? json(track(m, body)) : missing();
    }
    if (req.method === 'DELETE') {
      if (parts[4] === 'messages') {
        messages = messages.filter((m) => m.id !== last && m.reply_to !== last);
        store.threads.set(sid, messages);
      } else store.threads.delete(sid);
    }
    if (Array.isArray(body.messages)) {
      for (const message of body.messages) {
        if (!messages.some((row) => row.id === message.id)) messages.push(message);
      }
      store.threads.set(sid, messages);
    }
    return json({ success: true, session_id: sid, conversation: record(sid, messages) });
  }
  if (path === '/api/execute') return execute(store, body, res);
  if (parts[2] === 'execute' && parts[3] === 'runs') {
    const run = store.runs.get(parts[4]);
    if (!run) return missing();
    if (last === 'instructions') { run.instructions.push(body.instruction); return json({ status: 'accepted', instruction_id: body.instruction_id }); }
    if (last === 'cancel') run.stopped = true;
    return json({ run_id: parts[4], result: run.result, status: run.result ? 'completed' : 'running' });
  }
  if (path === '/api/reports/index') {
    const items = store.reports.map(({ session_id, report }) => ({ session_id, ...report })).filter((item) =>
      (!params.get('session_id') || item.session_id === params.get('session_id')) && (!params.get('ticker') || item.ticker.split(', ').includes(params.get('ticker')))
      && `${item.ticker} ${item.title} ${item.summary}`.toLowerCase().includes((params.get('query') || '').toLowerCase()));
    const start = Number(params.get('offset')) || 0;
    const page = items.slice(start, start + (Number(params.get('limit')) || 50));
    return json({ items: page, count: page.length });
  }
  if (path.startsWith('/api/reports/replay/')) {
    const item = store.reports.find((row) => row.report.report_id === last);
    return item ? json(item) : missing();
  }
  if (parts[2] === 'predictions') {
    if (last === 'stats') {
      const hits = store.predictions.filter((entry) => entry.outcome.status === 'hit_target').length;
      const invalidated = store.predictions.filter((entry) => entry.outcome.status === 'invalidated').length;
      return json({ stats: { predictions: store.predictions.length, hits, misses: 0, resolved: hits, invalidated, hit_rate: hits ? 1 : null } });
    }
    if (last === 'history' || last === 'latest') {
      const rows = store.predictions.filter(({ prediction: p }) => (!params.get('symbol') || p.symbol === params.get('symbol'))
        && (!params.get('status') || p.status === params.get('status')) && `${p.symbol} ${p.thesis}`.toLowerCase().includes((params.get('q') || '').toLowerCase()));
      if (last === 'latest') return rows.length ? json(rows[0]) : missing();
      const offset = Number(params.get('offset')) || 0;
      const limit = Number(params.get('limit')) || 100;
      return json({ items: rows.slice(offset, offset + limit), offset, limit });
    }
    if (last === 'generate') {
      if (store.mode === 'failure') return json({ detail: { code: 'market_data_unavailable' } }, 503);
      const active = [...store.tasks.values()].find((run) => run.symbol === body.symbol);
      if (active) return json({ run: active, created: false, idempotent_reuse: true });
      const item = prediction(body.symbol, 'long', 0, 'waiting', body.research_ref);
      const run = { id: item.prediction.run_id, symbol: body.symbol, status: 'running', created_at: date(), provider_attempts: 1 };
      store.tasks.set(run.id, run);
      setTimeout(() => {
        run.prediction_id = item.prediction.prediction_id;
        run.status = 'succeeded';
        store.predictions.unshift(item);
        const original = store.threads.get(body.research_ref?.session_id)?.find((m) => m.id === body.research_ref.message_id);
        if (original) original.prediction_ids = [...(original.prediction_ids || []), run.prediction_id];
      }, 1800);
      return json({ run, created: true, idempotent_reuse: false });
    }
    if (parts[3] === 'runs') return json({ run: store.tasks.get(last) || { id: last, status: 'succeeded', llm_provider: 'FinSight', llm_model: '演示模型' } });
    const item = store.predictions.find((entry) => entry.prediction.prediction_id === last);
    return item ? json(item) : missing();
  }
  return json({ items: [], data: {}, count: 0 });
}

const controls = `<style>
#sample-bar{display:flex;align-items:center;justify-content:center;gap:12px;height:30px;background:var(--t-bg-2);color:var(--t-text-2);border-bottom:1px solid var(--t-border);font-size:12px}
#sample-bar span::before{content:'';display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--t-amber);margin:0 7px 2px 0}
#sample-bar select{background:var(--t-surface);border:1px solid var(--t-border);color:var(--t-text-2);padding:0 5px;border-radius:5px;max-width:42vw;cursor:pointer}
#root .h-dvh{height:calc(100dvh - 30px)}
</style><div id="sample-bar"><span>本地演示 · 固定样例</span>
<select aria-label="演示场景" id="sample-menu"><option value="">选择场景</option><option value="returning">重置回访数据</option><option value="empty">空账户</option><option value="failure">部分行情失败</option>
<option value="/chat?report_id=report-services">回答与图表</option><option value="/dashboard">自选与行情</option><option value="/dashboard/AAPL?tab=research">苹果研究</option>
<option value="/history?view=predictions">预测复盘</option><option value="/history?view=tracking">跟踪变化</option><option value="/history?q=放缓一半">搜索第二轮</option></select>
</div><script>
document.querySelector('#sample-menu').onchange=async function(){
 if(!this.value)return;
 if(this.value.startsWith('/')){location.href=this.value;return;}
 await fetch('/sample/reset?mode='+this.value,{method:'POST'});
 location.href=this.value==='failure'?'/dashboard':'/chat';
};
</script>`;
const server = await createServer({ root, cacheDir: 'node_modules/.vite-preview', server: { host: '127.0.0.1', port: 5174, strictPort: true,
  headers: { 'Content-Security-Policy': "connect-src 'self' ws://127.0.0.1:5174" } },
  define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('http://127.0.0.1:5174') },
  plugins: [{ name: 'local-research-fixtures', apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => { serve(req, res, next).catch(next); });
    },
    transformIndexHtml(html) { return html.replace('<body>', '<body>' + controls); },
  }],
});
await server.listen();
server.printUrls();
