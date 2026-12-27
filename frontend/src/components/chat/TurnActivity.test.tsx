import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActivityRow, TurnActivity } from "./TurnActivity";
import { buildTurnActivities, detailRows, isActivityVisible } from "./TurnActivity.utils";
import type { ThinkingStep } from '../../types';

const step = (eventType: string, result: Record<string, unknown>): ThinkingStep => ({
  eventType: eventType as ThinkingStep['eventType'], stage: eventType, result, timestamp: '2026-11-06T10:00:00Z',
});
describe('turn activity projection', () => {
  const announcedStatus = (html: string) => html.match(/data-testid="research-status">([^<]*)<\/span>/)?.[1];

  it('announces the current activity without its changing result or elapsed timer', () => {
    const started = step('tool.started', { name: 'get_stock_price', tool_call_id: 'live',
      display: { title: '获取行情', target: 'AAPL', status: 'empty' } });
    const render = (summary: string, startedAt: number) => renderToStaticMarkup(<TurnActivity isLoading
      startedAt={startedAt} thinking={[{ ...started, message: summary }]} runStatus="running" />);
    expect(announcedStatus(render('正文片段一', Date.now() - 2000))).toBe('正在获取行情…');
    expect(announcedStatus(render('正文片段二', Date.now() - 9000))).toBe('正在获取行情…');
    expect(render('正文片段二', Date.now())).toContain('aria-live="polite" aria-atomic="true"');
    expect(render('正文片段一', Date.now() - 2000)).toContain('2 秒');
  });

  it('keeps the provider reason and recovery from an SSE failure in the same activity', () => {
    const rows = buildTurnActivities([
      step('tool_start', { name: 'get_event_calendar', tool_call_id: 'events', display: { status: 'empty' } }),
      step('step_error', { runtime_type: 'tool.failed', name: 'get_event_calendar', tool_call_id: 'events', display: {
        status: 'error', error: { code: 'provider_rate_limited', user_message: 'Yahoo 财经暂时限制了请求。', suggestion: '稍后重试这项查询。' },
      } }),
    ], false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'error', details: { error_code: 'provider_rate_limited' } });
    const html = renderToStaticMarkup(<ActivityRow row={rows[0]} />);
    expect(html).toContain('Yahoo 财经暂时限制了请求。');
    expect(html).toContain('稍后重试这项查询。');
    expect(html).not.toContain('研究未完成');
  });

  it('presents a saved calendar failure by code even when its original message was generic', () => {
    const [row] = buildTurnActivities([step('tool.failed', { name: 'get_event_calendar', display: {
      status: 'error', result: '这次处理出错了。', error: { code: 'no_calendar_events', user_message: '这次处理出错了。' },
    } })], false);
    expect(row.summary).toBe('未能确认标的的事件日历。');
    expect(renderToStaticMarkup(<ActivityRow row={row} />)).not.toContain('这次处理出错了。');
  });

  it.each([
    ['partial', '已有部分结果，但资料还不完整'], ['cancelled', '已停止，保留已生成内容'],
    ['failed', '未完成'], ['persistence_failed', '保存失败'],
  ])('announces the actual terminal state %s', (runStatus, expected) => {
    expect(announcedStatus(renderToStaticMarkup(<TurnActivity runStatus={runStatus} />))).toBe(expected);
  });

  it('uses backend display fields and renders supplied key facts without guessing output shape', () => {
    const row = buildTurnActivities([step('tool.result', { name: 'unregistered_protocol_fixture',
      display: { title: '读取行情', kind: 'quote', status: 'ok', target: 'AAPL', result: '资料中提到了 error 一词',
        key_facts: [{ label: '价格', value: 314.25 }] }, output_preview: { obsolete_value: 9999 } })], false)[0];
    expect(row).toMatchObject({ label: '读取行情', status: 'done', target: 'AAPL', details: { display: { kind: 'quote' } } });
    const html = renderToStaticMarkup(<ActivityRow row={row} />);
    expect(html).toContain('价格');
    expect(html).toContain('314.25');
    expect(html).not.toContain('9999');
  });

  it('keeps an empty envelope distinct from provider failure and leaves started calls running', () => {
    const rows = buildTurnActivities([
      step('tool.started', { name: 'get_stock_price', tool_call_id: 'started', display: { kind: 'quote', status: 'ok' } }),
      step('tool.result', { name: 'get_company_news', tool_call_id: 'empty', status: 'unavailable',
        display: { kind: 'news', status: 'empty', result: '没有匹配资料。' } }),
    ], true);
    expect(rows.map((row) => row.status)).toEqual(['running', 'empty']);
    expect(renderToStaticMarkup(<ActivityRow row={rows[1]} />)).not.toContain('失败原因');
  });
  it.each([
    ['running', '执行中'], ['done', '已完成'], ['fallback', '已换源'],
    ['empty', '暂无记录'], ['partial', '部分完成'], ['error', '查询失败'],
  ])('renders the %s label independently of prose and other facts', (status, label) => {
    const [row] = buildTurnActivities([step(status === 'running' ? 'tool.started' : 'tool.result', {
      name: 'get_stock_price', display: { ui_status: status, provider: 'tencent',
        status: ['empty', 'error'].includes(status) ? status : 'ok', degraded_quality: true,
        fallback_used: status === 'fallback', result: '资料内容提到失败' },
    })], true);
    const html = renderToStaticMarkup(<ActivityRow row={row} />);
    expect(row.status).toBe(status);
    expect(html).toContain(label);
    if (status === 'done' || status === 'fallback') {
      expect(html).toContain('不保证实时');
      expect(html).not.toContain('失败原因');
    }
  });
  it('keeps partial coverage, switched provider and manual verification together', () => {
    const [row] = buildTurnActivities([step('tool_end', { runtime_type: 'tool.result', payload: {
      name: 'get_economic_events', display: { status: 'ok', ui_status: 'partial', missing_sources: ['BLS'],
        fallback_used: true, provider: 'BEA', result: '7 项计划事件',
        recovery_links: [{ title: '核对日程', url: 'https://www.bls.gov/schedule/' }] },
    } })], false);
    const html = renderToStaticMarkup(<ActivityRow row={row} />);
    expect(html).toContain('部分完成');
    expect(html).toContain('7 项计划事件 · 已切换至BEA · BLS 待核实');
    expect(html).toContain('href="https://www.bls.gov/schedule/"');
    expect(html).not.toContain('查询失败');
  });
  it('keeps the started target and the quality note alongside other limitations', () => {
    const [row] = buildTurnActivities([
      step('tool.started', { name: 'get_quote', tool_call_id: 'quote', display: { target: 'QQQ' } }),
      step('tool.result', { name: 'get_quote', tool_call_id: 'quote', display: {
        status: 'degraded', provider: 'tencent', notes: ['价格以美元计。'], result: '480 USD',
      } }),
    ], false);
    const html = renderToStaticMarkup(<ActivityRow row={row} />);
    expect(row).toMatchObject({ status: 'done', target: 'QQQ' });
    expect(html).toContain('价格以美元计。');
    expect(html).toContain('不保证实时');
    expect(html).not.toContain('已换源');
  });
  it('hides internal handles, fixed placeholders and error codes in saved activity fields', () => {
    const [row] = buildTurnActivities([step('tool.failed', { name: 'search', inputs: { query: '核对 h_xxx' },
      output_preview: { error: 'provider_private', error_code: 'provider_private', summary: '结果已返回，展开查看关键数据。' },
      display: { status: 'error', target: 'h_short', error: { code: 'provider_private', user_message: '这次处理出错了。' } },
      sources: [{ title: 'h_short 来源' }], message: '正在处理你的问题',
    })], false);
    expect(renderToStaticMarkup(<ActivityRow row={row} />)).not.toMatch(/h_short|h_xxx|provider_private|这次处理出错了|结果已返回|正在处理你的问题/);
  });
  it('hides successful capability checks, and shows pending checks only after two seconds', () => {
    const started = step('activity.started', { activity_id: 'model_capability', title: '正在验证模型工具能力' });
    const row = buildTurnActivities([started], true)[0];
    const timestamp = Date.parse(started.timestamp);
    expect(isActivityVisible(row, timestamp + 1999)).toBe(false);
    expect(isActivityVisible(row, timestamp + 2000)).toBe(true);
    expect(isActivityVisible({ ...row, status: 'error' }, timestamp)).toBe(true);
    expect(buildTurnActivities([started, step('activity.finished', { activity_id: 'model_capability', status: 'completed' })], false)).toEqual([]);
  });
  it('provides useful details for an old model capability event with no payload', () => {
    const row = buildTurnActivities([step('activity.started', { activity_id: 'model_capability', title: '正在验证模型工具能力' })], true)[0];
    expect(renderToStaticMarkup(<ActivityRow row={row} />)).toContain('正在确认所选模型能否调用研究工具');
  });

  it('shows article titles and summaries rather than dumping nested provider metadata', () => {
    const row = buildTurnActivities([step('tool.result', { name: 'get_company_news', inputs: {}, output_preview: [
      { headline: '公司公布合作进展', url: 'https://example.com/news', source: 'Yahoo', published_at: '2026-11-09',
        summary: '这是一条相关报道摘要。', event_quality: { ingest_channel: 'provider_feed' } },
    ] })], false)[0];
    const html = renderToStaticMarkup(<ActivityRow row={row} />);
    expect(html).toContain('公司公布合作进展');
    expect(html).toContain('这是一条相关报道摘要。');
    expect(html).not.toContain('provider_feed');
    expect(html).not.toContain('font-medium">参数');
  });
  it('does not restart a terminal historical timer when an old loading flag survives', () => {
    const html = renderToStaticMarkup(<TurnActivity isLoading startedAt={Date.parse('2026-01-01T00:00:00Z')}
      runStatus="interrupted" />);
    expect(html).toContain('未完成');
    expect(html).not.toContain('正在处理你的问题');
    expect(html).not.toContain('animate-spin');
    expect(html).not.toMatch(/\d+ 秒/);
  });
  it('does not turn reopening history into an ever-growing research duration', () => {
    const html = renderToStaticMarkup(<TurnActivity thinking={[
      step('tool_end', { tool_call_id: 'saved', name: 'get_stock_price', status: 'ok', duration_ms: 300 }),
    ]} startedAt={Date.parse('2026-01-01T00:00:00Z')} runStatus="completed" />);
    expect(html).toContain('已完成');
    expect(html).not.toMatch(/已处理.*秒/);
  });
  it('settles the exact tool call in its original row', () => {
    const rows = buildTurnActivities([
      step('tool_start', { tool_call_id: 'call-1', name: 'get_stock_price' }),
      step('tool_end', { tool_call_id: 'call-1', name: 'get_stock_price', summary: '已有报价', duration_ms: 200 }),
    ], false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: '获取行情', summary: '已有报价', status: 'done' });
  });
  it('replaces plan receipts only when the actual plan exists and still exposes a failed update', () => {
    const steps = [
      step('tool.started', { name: 'update_plan', tool_call_id: 'first' }),
      step('tool.result', { name: 'update_plan', tool_call_id: 'first', status: 'ok' }),
      step('step_error', { runtime_type: 'tool.failed', payload: { name: 'update_plan', tool_call_id: 'invalid' } }),
    ];
    expect(buildTurnActivities(steps, false).map((row) => row.id)).toEqual(['first', 'invalid']);
    expect(buildTurnActivities(steps, false, true)).toMatchObject([{ id: 'invalid', status: 'error' }]);
  });
  it('does not manufacture successful steps from fixed pipeline transitions', () => {
    expect(buildTurnActivities([step('pipeline_stage', { stage: 'executing', status: 'done' })], false)).toEqual([]);
    expect(buildTurnActivities([step('tool_start', { tool_call_id: 'call-1', name: 'search' })], false)[0].status).toBe('cancelled');
  });
  it('keeps an explicit failure visible and excludes sensitive detail fields', () => {
    const row = buildTurnActivities([step('step_error', { tool_call_id: 'call-1', name: 'search', error: '来源不可用', api_key: 'not-for-display' })], false)[0];
    expect(row.status).toBe('error');
    expect(row.details.reason).toBe('来源不可用');
    expect(JSON.stringify(row.details)).not.toContain('not-for-display');
  });
  it('does not label unavailable or partial tool results as successful', () => {
    const rows = buildTurnActivities([
      step('tool_end', { tool_call_id: 'missing', name: 'search', status: 'unavailable' }),
      step('tool_end', { tool_call_id: 'partial', name: 'get_stock_price', status: 'partial' }),
    ], false);
    expect(rows.map((row) => row.status)).toEqual(['error', 'partial']);
  });

  it.each([
    ['discover_tools', '查找工具'], ['enable_tools', '启用工具'],
    ['read_evidence', '读取资料'], ['get_earnings_estimates', '获取盈利预期'],
  ])('renders the research tool %s in Chinese', (name, label) => {
    expect(buildTurnActivities([step('tool_start', { name })], true)[0].label).toBe(label);
  });

  it('preserves started inputs and renders bounded output, sources, duration and a useful failure', () => {
    const row = buildTurnActivities([
      step('tool_start', { tool_call_id: 'call-1', name: 'get_earnings_estimates',
        inputs: { ticker: 'AAPL', period: 'next_quarter', api_key: 'private-input' } }),
      step('step_error', { tool_call_id: 'call-1', name: 'get_earnings_estimates',
        output_preview: { result_count: 0, metadata: { authorization: 'private-output' } },
        sources: [{ title: '盈利预期来源', url: 'https://example.com/estimates' }],
        data_refs: ['data_1'], duration_ms: 1250, reason: '供应商没有返回该季度的盈利预期。',
        error_code: 'estimates_unavailable', recovery_action: '可尝试其他财务来源。' }),
    ], false)[0];
    expect(row.details.inputs).toEqual({ ticker: 'AAPL', period: 'next_quarter' });
    expect(row.summary).toBe('供应商没有返回该季度的盈利预期。');
    const markup = renderToStaticMarkup(<ActivityRow row={row} />);
    for (const content of ['参数', 'AAPL', '结果', '结果数量', '来源', '1.3s',
      '供应商没有返回该季度的盈利预期。', '可尝试其他财务来源。']) expect(markup).toContain(content);
    expect(markup).toContain('href="https://example.com/estimates"');
    const detailsMarkup = markup.slice(markup.indexOf('class="tool-activity-details'));
    expect(detailsMarkup.split('供应商没有返回该季度的盈利预期。')).toHaveLength(2);
    expect(markup).not.toContain('耗时：');
    expect(markup).not.toMatch(/private-input|private-output|estimates_unavailable|data_1|<pre/);
  });

  it('uses the actual specialist role and keeps its task when the finishing event omits it', () => {
    const rows = buildTurnActivities([
      step('agent_start', { agent_id: 'agent_abc123', role: 'fundamental_agent', task: '核查 AAPL 盈利预期' }),
      step('tool_start', { tool_call_id: 'call-1', agent_id: 'agent_abc123', name: 'get_earnings_estimates' }),
      step('agent_done', { agent_id: 'agent_abc123', status: 'completed', summary: '已核查两期预期' }),
    ], false);
    expect(rows[0]).toMatchObject({ label: '基本面分析师', summary: '核查 AAPL 盈利预期',
      details: { task: '核查 AAPL 盈利预期', output_preview: '已核查两期预期' } });
    expect(rows[1].agent).toBe(rows[0].agent);
    expect(buildTurnActivities([step('agent_start', { agent_id: 'agent_abc123' })], true)[0].label).toBe('专业研究员');
  });
  it('does not turn a legacy agent completion into a generic tool row sharing its step ID', () => {
    const rows = buildTurnActivities([step('agent_start', { step_id: 's1', agent: 'news_agent' }),
      step('step_done', { step_id: 's1', name: 'news_agent', kind: 'agent', duration_ms: 950 })], false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'agent', label: '新闻分析师', duration: 950, status: 'done' });
  });

  it('renders a summary-only completed tool activity as a static row without empty details', () => {
    const row = buildTurnActivities([step('tool_end', { name: 'read_evidence', summary: '已取得结果', duration_ms: 1 })], false)[0];
    const markup = renderToStaticMarkup(<ActivityRow row={row} />);
    expect(markup).toContain('已取得结果');
    expect(markup).not.toContain('<details');
    expect(markup).not.toContain('tool-detail-chevron');
    expect(markup).not.toContain('这条记录没有保存详细信息。');
    expect(markup).not.toContain('参数');
    expect(markup).not.toContain('font-medium">结果</p>');
    const legacy = buildTurnActivities([{ ...step('step_error', { name: 'get_earnings_estimates' }),
      message: 'step get_earnings_estimates error' }], false)[0];
    expect(legacy.summary).toBe('');
  });

  it('renders empty non-running tool and work rows as non-expandable static rows without chevrons', () => {
    const emptyTool = buildTurnActivities([step('tool_end', { name: 'read_evidence', duration_ms: 1 })], false)[0];
    const toolHtml = renderToStaticMarkup(<ActivityRow row={emptyTool} />);
    expect(toolHtml).not.toContain('<details');
    expect(toolHtml).not.toContain('tool-detail-chevron');
    expect(toolHtml).not.toContain('tool-activity-summary');
    const emptyWork = buildTurnActivities([step('activity.updated', { activity_id: 'w1', status: 'done', title: '整理来源' })], false)[0];
    const workHtml = renderToStaticMarkup(<ActivityRow row={emptyWork} />);
    expect(workHtml).not.toContain('<details');
    expect(workHtml).not.toContain('tool-detail-chevron');

    const agentGroup = buildTurnActivities([
      step('agent.started', { agent_id: 'root', role: 'research_lead' }),
      step('tool_start', { agent_id: 'root', tool_call_id: 'q1', name: 'get_stock_price', inputs: { ticker: 'AAPL' } }),
    ], true)[0];
    const groupHtml = renderToStaticMarkup(<ActivityRow row={agentGroup}><div className="child-tools">子工具</div></ActivityRow>);
    expect(groupHtml).toContain('<details');
    expect(groupHtml).toContain('子工具');
    expect(groupHtml).not.toContain('tool-activity-details');
  });

  it('distinguishes completed research with evidence gaps from an interrupted run', () => {
    const markup = renderToStaticMarkup(<TurnActivity runStatus="completed" thinking={[
      { ...step('done', { status: 'partial' }), stage: 'done', message: '部分资料未取得。' },
    ]} />);
    expect(markup).toContain('已有部分结果，但资料还不完整');
    expect(markup).not.toContain('未完成');
    expect(renderToStaticMarkup(<TurnActivity runStatus="failed" error="模型超时" />)).toContain('未完成');
  });

  it('shows an activated skill as a completed activity under its actual researcher', () => {
    const row = buildTurnActivities([step('trace', { runtime_type: 'skill.activated', skill_id: 'growth-quality',
      agent_id: 'agent_abc123', title: '成长质量', summary: '已应用成长质量研究方法。' })], false)[0];
    expect(row).toMatchObject({ label: '成长质量', status: 'done', kind: 'work', agent: 'agent_abc123' });
  });

  it('uses the tool display contract and hides routine model placeholder activities', () => {
    const rows = buildTurnActivities([
      step('trace', { runtime_type: 'activity.started', activity_id: 'root_model', summary: '正在分析已取得证据' }),
      step('tool_start', { tool_call_id: 'history', name: 'get_stock_historical_data', seq: 2, display: { target: 'AAPL · 日线 · 2025–2026', result: '' } }),
      step('tool_end', { tool_call_id: 'history', name: 'get_stock_historical_data', seq: 3, display: { target: 'AAPL · 日线 · 2025–2026', result: '252 根 · 200 → 220' } }),
    ], false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: 'AAPL · 日线 · 2025–2026', summary: '252 根 · 200 → 220', seq: 2 });
    expect(detailRows(Array.from({ length: 50 }, (_, i) => ({ price: i })))).toHaveLength(10);
  });

  it('renders real ledger fallback titles and provider fields without internal identifiers', () => {
    const row = buildTurnActivities([step('tool_end', { name: 'get_stock_historical_data',
      inputs: { ticker: 'AAPL' }, display: { target: 'AAPL · 日线', result: '252 根行情' },
      output_preview: { source: 'twelve_data', provider: 'market_chart', tool: 'get_stock_historical_data' },
      sources: [
        { source_id: 'S1', title: 'twelve_data', source: 'twelve_data', url: 'https://twelvedata.com' },
        { source_id: 'S2', title: 'get_stock_historical_data', source: 'market_chart' },
        { source_id: 'S3', title: 'market_chart' },
        { source_id: 'S4', title: 'AAPL_2026_Q4：公司业绩公告' },
      ],
    })], false)[0];
    const visible = renderToStaticMarkup(<ActivityRow row={row} />).replace(/<[^>]+>/g, '');
    expect(visible).toContain('Twelve Data');
    expect(visible).toContain('历史行情数据');
    expect(visible).toContain('行情图表数据');
    expect(visible).toContain('AAPL_2026_Q4：公司业绩公告');
    expect(visible).not.toMatch(/twelve_data|market_chart|get_stock/);
  });

  it('omits empty parameter and result sections instead of rendering no-more-fields placeholders', () => {
    const [failedCompute] = buildTurnActivities([step('tool.failed', {
      name: 'run_python',
      inputs: { code: 'result = 1 / 0', handles: ['h_e180ba68cf119a0c7c'] },
      output_preview: { status: 'error', error: 'analysis_code_or_result_invalid', summary: '计算出错：数据格式或数值不符合这项计算。' },
      display: {
        status: 'error',
        error: { code: 'analysis_code_or_result_invalid', user_message: '计算出错：数据格式或数值不符合这项计算。', suggestion: '请检查字段名、数据类型及无穷大数值后重试。' },
      },
    })], false);
    const computeHtml = renderToStaticMarkup(<ActivityRow row={failedCompute} />);
    expect(computeHtml).not.toContain('未提供更多字段');
    expect(computeHtml).not.toContain('font-medium">参数</p>');
    expect(computeHtml).toContain('计算出错：数据格式或数值不符合这项计算。');

    const [internalOnly] = buildTurnActivities([step('tool.result', {
      name: 'spawn_agents',
      inputs: { tasks: [{ role: 'news_agent', task: '核对最新财报新闻', handles: ['h_123'] }] },
      output_preview: { data_refs: ['h_456'], artifact_ids: ['chart_1'] },
    })], false);
    const internalHtml = renderToStaticMarkup(<ActivityRow row={internalOnly} />);
    expect(internalHtml).not.toContain('未提供更多字段');
    expect(internalHtml).toContain('核对最新财报新闻');
    expect(internalHtml).not.toContain('font-medium">结果</p>');
  });

});

