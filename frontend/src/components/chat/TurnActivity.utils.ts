import type { ThinkingStep } from '../../types';
import type { RuntimeActivityDetails, ToolUiStatus } from '../../types/runtime';
import { toolUiStatus } from '../../store/researchStream';
import { publicNotice, publicResearchText, sourceHref } from '../source/EvidenceSources.utils';
import { getAgentDisplayName } from '../../utils/userMessageMapper';
import { sourceDisplayName, sourceTitleDisplayName } from '../../utils/sourceDisplayName';
import { TOOL_ACTIVITY_LABELS as labels } from '../../utils/toolLabels';
import { zh } from '../../locales/zh';

export type Activity = {
  id: string; name: string; label: string; agent?: string; summary: string; target: string; seq?: number;
  status: ToolUiStatus | 'cancelled';
  kind: 'tool' | 'agent' | 'work'; details: RuntimeActivityDetails; timestamp: string; duration?: number;
};

export const text = (value: unknown) => typeof value === 'string' ? value : '';

export const activityText = (value: unknown, errorCode?: string) => publicNotice(text(value), errorCode);

export const fieldLabels: Record<string, string> = {
  ticker: '标的', symbol: '代码', query: '查询', task: '研究任务', role: '研究角色',
  period: '期间', interval: '周期', start_date: '起始日期', end_date: '结束日期', limit: '数量上限',
  days_ahead: '未来天数', expiry: '到期日', indicator: '指标', indicators: '技术指标', warmup_bars: '预热窗口',
  tickers: '标的', endpoint: '数据接口', table: '数据表', columns: '数据列',
  chart_type: '图表类型', default_range: '展示区间', scale: '坐标轴', diagram_mode: '图解模式',
  metrics: '计算指标', sessions: '交易日数', statement: '报表类型', frequency: '频率',
  name: '名称', title: '标题', description: '说明', summary: '摘要', alt: '图解说明', caption: '图注',
  source: '来源', sources: '来源', provider: '服务来源', data_source: '数据来源', tool: '工具', tool_name: '工具', url: '链接', as_of: '数据时间', date: '日期',
  price: '价格', currency: '货币', value: '数值', unit: '单位', result_count: '结果数量', row_count: '总行数',
  score: '评分', rating: '评级', revision_signal: '预期修正',
  data: '数据', result: '结果', rows: '数据行', enabled: '已启用', tools: '工具',
  steps: '研究步骤', tasks: '委派任务', agents: '参与角色',
  reason: '原因', limitations: '限制',
  content: '原文片段', headline: '标题', snippet: '摘要', published_at: '发布时间', published_date: '发布时间',
  preview: '资料摘要',
  max_chars: '读取长度', offset: '起始位置', next_offset: '后续位置', total_chars: '原文长度', has_more: '还有后续内容',
};

const sensitiveKey = /(?:api[_-]?key|authorization|password|secret|access[_-]?token|refresh[_-]?token|cookie|credential)/i;

export const previewValue = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') return publicResearchText(value).slice(0, 2400);
  if (value == null || typeof value !== 'object') return value;
  if (depth >= 5) return zh.chat.detailsDepthLimited;
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => previewValue(item, depth + 1));
  return Object.fromEntries(Object.entries(value).filter(([key]) => !sensitiveKey.test(key)).slice(0, 40)
    .map(([key, item]) => [key, previewValue(item, depth + 1)]));
};

const activityDetails = (data: Record<string, unknown>, status: Activity['status'], display?: Record<string, unknown>): RuntimeActivityDetails => {
  const selected: RuntimeActivityDetails = {};
  for (const key of ['inputs', 'output_preview', 'sources', 'source_refs', 'data_refs', 'evidence_refs', 'limitations'] as const) {
    if (data[key] !== undefined) selected[key] = previewValue(data[key]);
  }
  if (!selected.sources && data.source) selected.sources = previewValue(data.source);
  for (const key of ['reason', 'error_code', 'recovery_action', 'role', 'task'] as const) {
    if (text(data[key])) selected[key] = text(data[key]).slice(0, 2400);
  }
  if (!selected.reason && text(data.error)) selected.reason = text(data.error).slice(0, 1600);
  if (display) {
    if (status === 'error' && display.error && typeof display.error === 'object') {
      const error = display.error as Record<string, unknown>;
      if (text(error.user_message)) selected.reason = text(error.user_message).slice(0, 1600);
      if (text(error.code)) selected.error_code = text(error.code).slice(0, 80);
      if (text(error.suggestion)) selected.recovery_action = text(error.suggestion).slice(0, 1600);
    }
    if (!selected.limitations && Array.isArray(display.notes) && display.notes.length) {
      selected.limitations = previewValue(display.notes);
    }
    if ((!selected.sources || Array.isArray(selected.sources) && !selected.sources.length) && Array.isArray(display.sources)) {
      selected.sources = previewValue(display.sources);
    }
    const missing = display.missing_sources ?? data.missing_sources;
    const links = display.recovery_links ?? data.recovery_links;
    selected.display = { target: publicResearchText(text(display.target)), result: activityText(display.result, selected.error_code),
      title: activityText(display.title), ui_status: status === 'cancelled' ? undefined : status,
      provider: text(display.provider ?? data.provider) || null,
      fallback_used: (display.fallback_used ?? data.fallback_used) === true || status === 'fallback',
      partial: (display.partial ?? data.partial) === true,
      degraded_quality: (display.degraded_quality ?? data.degraded_quality) === true || (display.status ?? data.status) === 'degraded',
      missing_sources: Array.isArray(missing) ? [...new Set(missing.map((item) => publicResearchText(text(item).trim())).filter(Boolean))] : [],
      recovery_links: Array.isArray(links) ? links.flatMap((link) => {
        const url = sourceHref(text(link?.url));
        const title = activityText(link?.title);
        return url && title ? [{ url, title }] : [];
      }) : [],
      kind: display.kind as NonNullable<RuntimeActivityDetails['display']>['kind'],
      status: display.status as NonNullable<RuntimeActivityDetails['display']>['status'],
      key_facts: Array.isArray(display.key_facts) ? display.key_facts.flatMap((fact) => fact && typeof fact === 'object'
        && typeof fact.label === 'string' ? [{ label: publicResearchText(fact.label), value: previewValue(fact.value) }] : []) : undefined };
  }
  if (selected.reason) selected.reason = activityText(selected.reason, selected.error_code);
  if (selected.recovery_action) selected.recovery_action = activityText(selected.recovery_action, selected.error_code);
  if (selected.task) selected.task = publicResearchText(selected.task);
  return selected;
};

const agentLabel = (data: Record<string, unknown>, fallback?: string): string => {
  const supplied = text(data.agent_label || data.label || data.title);
  if (supplied && !/^agent[_-][a-f0-9]+$/i.test(supplied)) return supplied;
  const role = text(data.role || data.name || data.agent);
  if (role === 'research_lead' || role === 'root') return '主研究员';
  if (role && !/^agent[_-][a-f0-9]+$/i.test(role)) return getAgentDisplayName(role);
  return fallback || '专业研究员';
};

export function buildTurnActivities(steps: ThinkingStep[], loading: boolean, hasPlan = false): Activity[] {
  const rows: Activity[] = [];
  for (const step of steps) {
    const original = step.result && typeof step.result === 'object' ? step.result : {};
    const data: Record<string, unknown> = { ...original,
      ...(original.payload && typeof original.payload === 'object' ? original.payload : {}) };
    const event = text(data.runtime_type) || text(step.eventType) || step.stage;
    const isAgent = /^agent[._]/.test(event) || (/^step[._]/.test(event) && data.kind === 'agent');
    const isTool = !isAgent && /^(tool[._]|step[._])/.test(event);
    const isWork = /^(activity[._]|skill[._])/.test(event)
      || (event === 'trace' && (data.visibility === 'user' || (!data.visibility && ['understanding', 'retrieval'].includes(step.stage) && typeof data.summary === 'string')) && !['done', 'cancelled', 'error'].includes(step.stage));
    if (!isTool && !isAgent && !isWork) continue;
    if (isTool && (data.name || data.tool || data.tool_name) === 'submit_review') continue;
    if (isWork && /_model$/.test(text(data.activity_id || data.name))
      && !/error|failed|retry/.test(event + ':' + text(data.status))) continue;
    const name = text(data.name || data.tool || data.tool_name || data.agent || data.agent_id);
    const explicitId = text(data.tool_call_id || data.call_id || data.step_id || data.activity_id
      || (event.startsWith('skill.') ? `skill:${text(data.agent_id)}:${text(data.skill_id)}` : '') || (isAgent ? data.agent_id : ''));
    const key = explicitId || ((isAgent ? 'agent:' : isTool ? 'tool:' : 'work:') + name);
    const display = data.display && typeof data.display === 'object' ? data.display as Record<string, unknown> : {};
    const declaredStatus = text(display.status ?? data.status);
    const status: Activity['status'] = /cancel|interrupted/.test(event + ':' + declaredStatus) ? 'cancelled'
      : isTool ? toolUiStatus(event, data)
      : /error|failed|unavailable/.test(event + ':' + declaredStatus) ? 'error'
      : /partial|limited|degraded/.test(declaredStatus) ? 'partial'
      : /done|end|result|finished|complete|activated/.test(event + ':' + declaredStatus) ? 'done' : 'running';
    let existing = -1;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].id === key && (explicitId || rows[i].status === 'running')) { existing = i; break; }
    }
    const previous = rows[existing];
    const label = key === 'model_capability' ? zh.chat.checkingModel : isAgent ? agentLabel(data, previous?.label)
      : activityText(display.title || data.label || data.title) || (step.stage === 'understanding' ? zh.chat.understandingQuestion : '') || labels[name] || zh.chat.organizingSources;
    const details = { ...previous?.details, ...activityDetails(data, status, isTool || data.display ? display : undefined) };
    if (details.display && !details.display.target && previous?.target) details.display.target = previous.target;
    if (isAgent && data.summary && details.output_preview === undefined) details.output_preview = previewValue(data.summary);
    // 旧记录可能只有错误码和统一占位文案，按当时记录的协议码恢复说明。
    const code = details.error_code;
    if (status === 'error' && code && Object.hasOwn(zh.chat.toolFailures, code)) {
      details.reason = zh.chat.toolFailures[code as keyof typeof zh.chat.toolFailures];
    }
    const resultText = (status === 'error' && details.reason) || details.display?.result
      || (isAgent ? details.task : details.reason) || text(data.summary || data.message) || text(step.message);
    // 旧版服务端生成的固定占位文本只在渲染时兼容。
    const summary = activityText(resultText, code).replace(/^返回 (\d+) 条结果，展开查看内容(?:与来源)?。$/, '$1 条记录');
    const generatedSummary = summary === `${name} Agent` || summary === `${name} start` || summary === `${name} end`
      || /^(?:step|tool)\s+\S+\s+(?:start|started|end|done|error)$/i.test(summary);
    const duration = data.duration_ms !== undefined ? Number(data.duration_ms) : previous?.duration;
    const row: Activity = {
      id: key, name, label: publicResearchText(label), agent: text(data.agent_id || data.agent) || previous?.agent,
      target: details.display?.target === '当前研究资料' ? '' : details.display?.target || '', seq: previous?.seq ?? (typeof data.seq === 'number' ? data.seq : undefined),
      summary: summary === label || generatedSummary ? '' : summary.slice(0, 200),
      status, kind: isAgent ? 'agent' : isTool ? 'tool' : 'work',
      details, timestamp: step.timestamp, duration: duration !== undefined && Number.isFinite(duration) ? duration : undefined,
    };
    if (existing >= 0) rows[existing] = { ...rows[existing], ...row };
    else rows.push(row);
  }
  // 已显示完整清单时省去更新回执，失败的调用和旧消息仍可查阅。
  return rows.filter((row) => {
    if (hasPlan && row.kind === 'tool' && row.name === 'update_plan') return row.status !== 'done' && row.status !== 'running';
    return row.id !== 'model_capability' || row.status !== 'done';
  }).slice(-100)
    .map((row) => !loading && row.status === 'running' ? { ...row, status: 'cancelled' } : row);
}

export function isActivityVisible(row: Activity, now = Date.now()): boolean {
  return row.id !== 'model_capability' || row.status === 'error'
    || (row.status !== 'done' && Number.isFinite(Date.parse(row.timestamp)) && now - Date.parse(row.timestamp) >= 2000);
}

export function detailRows(value: unknown, prefix = '', field = ''): Array<{ label: string; value: string }> {
  if (value === null || value === undefined) return [{ label: prefix, value: zh.chat.missingDetailValue }];
  if (Array.isArray(value)) return value.flatMap((item, index) => detailRows(item, prefix ? `${prefix} ${index + 1}` : String(index + 1), field)).slice(0, 10);
  if (typeof value === 'object') return Object.entries(value).filter(([key]) => Object.hasOwn(fieldLabels, key)).flatMap(([key, item]) =>
    detailRows(item, [prefix, fieldLabels[key] || key].filter(Boolean).join(' · '), key)).slice(0, 10);
  if (typeof value === 'string' && /^(?:h_|dataset_)[a-z0-9_-]+$/i.test(value)) return [];
  const displayed = typeof value === 'string' && ['source', 'provider', 'data_source'].includes(field) ? sourceDisplayName(value)
    : typeof value === 'string' && field === 'role' ? getAgentDisplayName(value)
      : typeof value === 'string' && ['title', 'name', 'tool', 'tool_name', 'tools', 'enabled'].includes(field) ? sourceTitleDisplayName(value)
        : typeof value === 'boolean' ? value ? '是' : '否' : String(value);
  const safe = field === 'summary' || field === 'reason' || !field ? activityText(displayed) : publicResearchText(displayed);
  return safe ? [{ label: prefix, value: safe }] : [];
}

export function normalizeDetailValue(value: unknown): unknown {
  const decode = (raw: unknown): unknown => {
    if (typeof raw === 'string' && /^[\s]*[{[]/.test(raw)) {
      try { return previewValue(JSON.parse(raw)); } catch { return raw; }
    }
    return raw;
  };
  let decoded = decode(value);
  if (decoded && typeof decoded === 'object' && !Array.isArray(decoded) && 'content' in decoded) {
    const content = decode((decoded as Record<string, unknown>).content);
    if (content && typeof content === 'object') {
      decoded = { ...decoded, content: 'output' in content ? content.output : content };
    }
  }
  return decoded;
}

export function extractDetailArticles(decoded: unknown): Record<string, unknown>[] {
  const record = decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded as Record<string, unknown> : {};
  const candidate = Array.isArray(decoded) ? decoded : record.news || record.articles || record.results || record.content || record.preview;
  return Array.isArray(candidate) ? candidate.filter((item): item is Record<string, unknown> =>
    Boolean(item && typeof item === 'object' && (text(item.title) || text(item.headline)) && /^https?:\/\//.test(text(item.url)))) : [];
}

export function hasRenderableDetail(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false;
  if (typeof value === 'object' && Object.keys(value).length === 0) return false;
  const decoded = normalizeDetailValue(value);
  return extractDetailArticles(decoded).length > 0 || detailRows(decoded).length > 0;
}
