import {
  ArrowRight,
  BarChart3,
  Bell,
  CalendarClock,
  Database,
  FileText,
  History,
  MessageSquare,
  RefreshCw,
  Target,
} from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';

import type { PredictionHistoryItem, PredictionStatBucket } from '../api/domains/predictions';
import { ReportView } from '../components/report';
import { useChatHandoff } from '../hooks/useChatHandoff';
import { TrackingPanel } from '../components/research/ResearchHome';
import { plainPreview, researchLink, updateQuestion } from '../utils/researchLinks';
import { useSearchTerm } from '../hooks/useResearchLibrary';
import { usePredictionDetail, usePredictionHistory, usePredictionRun } from '../hooks/usePredictionHistory';
import { REPORT_PAGE_SIZE, useReportDetail, useReportHistory } from '../hooks/useReportHistory';
import { observedMessageTickers } from '../components/RightPanel.utils';
import { formatPercentagePoints, formatRatioPercent } from './historyFormatting';
import { getEffectivePredictionStatus, getPredictionDirectionPresentation } from '../utils/predictionPresentation';
import { buildPredictionDashboardUrl } from '../components/chatChartIntent';
import { ConversationHistoryPanel } from '../components/chat/ConversationHistoryPanel';
import {
  PERSONAL_OUTCOME_LABELS as OUTCOME_LABELS,
  PERSONAL_PAGE_SIZE,
  formatPersonalTime as formatDateTime,
  formatPersonalPrice as formatPrice,
} from '../components/right-panel/personalTrackRecord';
import { sourceDisplayName } from '../utils/sourceDisplayName';
import { EvidenceSources } from '../components/source/EvidenceSources';
import { researchFailure, researchFailureMessage } from '../utils/researchFailure';
import { useStore } from '../store/useStore';
import { zh } from '../locales/zh';
import type { ReportIR } from '../types';

type HistoryTab = 'conversations' | 'predictions' | 'reports' | 'tracking';

const DIRECTION_CLASSES = {
  long: 'bg-t-up/10 text-t-up',
  short: 'bg-t-down/10 text-t-down',
  neutral: 'bg-t-hover text-t-text2',
} as const;

function resolveBucket(
  buckets: Record<string, PredictionStatBucket> | undefined,
  key: string,
): PredictionStatBucket | null {
  return buckets?.[key] ?? null;
}

function StatCell({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 px-1 py-2 sm:px-4">
      <div className="text-xs font-medium text-t-text2">{label}</div>
      <div className="mt-1.5 text-2xl font-semibold tabular-nums text-t-text">{value}</div>
      {detail ? <div className="mt-1 text-xs leading-5 text-t-text3">{detail}</div> : null}
    </div>
  );
}

function PredictionListItem({
  item,
  active,
  onSelect,
}: {
  item: PredictionHistoryItem;
  active: boolean;
  onSelect: () => void;
}) {
  const { prediction, outcome } = item;
  const status = getEffectivePredictionStatus(prediction.status, outcome?.status);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`w-full border-l-[3px] px-4 py-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-t-accent ${
        active ? 'border-l-t-accent bg-t-accent/[0.07]' : 'border-l-transparent hover:bg-t-hover'
      }`}
      data-testid="prediction-history-item"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-base font-semibold text-t-text">{prediction.symbol}</span>
        <span className={`rounded px-2 py-1 text-xs font-medium ${DIRECTION_CLASSES[prediction.direction]}`}>
          {getPredictionDirectionPresentation(prediction.direction, status).label}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-t-text3">
        <span>{formatDateTime(prediction.created_at)}</span>
        <span className="text-t-text2">{OUTCOME_LABELS[status] || status}</span>
      </div>
      <div className="mt-2 line-clamp-2 text-sm leading-6 text-t-text2">{prediction.thesis}</div>
    </button>
  );
}

function PredictionDetail({ item, detail }: { item: PredictionHistoryItem; detail: ReturnType<typeof usePredictionDetail> }) {
  const navigate = useNavigate();
  const { prediction, outcome } = item;
  const run = usePredictionRun(prediction.run_id);
  const handoff = useChatHandoff();
  const origin = detail.data?.research_ref;

  const status = getEffectivePredictionStatus(prediction.status, outcome?.status);
  const levels = [
    ['判断时的价格', prediction.anchor.price],
    ['入场', prediction.entry],
    ['止损', prediction.stop],
    ['目标 1', prediction.target1],
    ['目标 2', prediction.target2],
  ] as const;

  return (
    <div className="mx-auto w-full min-w-0 max-w-5xl px-5 py-6 sm:px-7 lg:min-h-0 lg:overflow-y-auto" data-testid="prediction-history-detail">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold text-t-text">{prediction.symbol}</h2>
            <span className={`rounded px-2 py-1 text-xs font-medium ${DIRECTION_CLASSES[prediction.direction]}`}>
              {getPredictionDirectionPresentation(prediction.direction, status).label}
            </span>
            <span className="text-sm text-t-text2">
              {OUTCOME_LABELS[status] || status}
            </span>
          </div>
          <div className="mt-2 text-xs text-t-text3">创建于 {formatDateTime(prediction.created_at)}</div>
        </div>
        <button
          type="button"
          onClick={() => navigate(buildPredictionDashboardUrl(prediction.symbol, prediction.prediction_id))}
          className="inline-flex min-h-10 items-center gap-2 rounded-md bg-t-hover px-3 text-sm text-t-text2 transition-colors hover:text-t-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-t-accent"
        >
          打开看板 <ArrowRight size={15} />
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-t-text2">
        <button type="button" className="design-ghost text-t-accent" onClick={() => handoff({ sourceView: 'research', activeSymbol: prediction.symbol,
          reference: { kind: 'prediction', prediction_id: prediction.prediction_id }, referenceLabel: `${formatDateTime(prediction.created_at)} · ${getPredictionDirectionPresentation(prediction.direction, status).label}`,
          draft: `请复盘 ${prediction.symbol} 这条日线判断。逐条对照当时的依据、入场及失效条件与之后的行情，解释结果和遗漏的风险。` })}>复盘这条判断</button>
        {origin ? <Link className="text-t-accent" to={researchLink(origin)}>查看原研究</Link>
          : detail.isError ? <button className="text-t-accent" onClick={() => void detail.refetch()}>原研究读取失败，重试</button>
          : !detail.isLoading && <span>{prediction.source_type === 'manual' ? '手动判断' : '未关联原研究'}</span>}
      </div>
      <p className="mt-5 max-w-3xl break-words text-[15px] leading-7 text-t-text">{prediction.thesis}</p>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-t-text2">{getPredictionDirectionPresentation(prediction.direction, status).description}</p>
      <p className="mt-2 text-xs leading-5 text-t-text3">{getPredictionDirectionPresentation(prediction.direction, status).historical ? '已结束，下面是当时的判断和后来的结果。' : '还在进行中，先对照入场和失效条件来看。'}</p>

      <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-4 border-y border-t-divider py-5 sm:grid-cols-5">
        {levels.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <div className="text-xs font-medium text-t-text2">{label}</div>
            <div className="mt-2 text-lg font-semibold tabular-nums text-t-text">{formatPrice(value)}</div>
          </div>
        ))}
      </div>

      <p className="mt-4 text-sm text-t-text2">{prediction.direction === 'neutral'
        ? `观察区间 ${formatPrice(prediction.range?.low ?? prediction.range_low)} – ${formatPrice(prediction.range?.high ?? prediction.range_high)}，按第十个交易日规则核对。`
        : `入场方式 ${{ market: '市价', limit: '限价', stop: '突破' }[prediction.entry_type || 'market']} · 失效价 ${formatPrice(prediction.invalidation_price)} · 实际入场 ${formatPrice(outcome?.entry_price)}`}
        {outcome?.resolution_reason && ` · ${outcome.resolution_reason}`}</p>
      <div className="mt-6 grid gap-7 xl:grid-cols-2">
        <section>
          <h3 className="text-sm font-semibold text-t-text">判断结果</h3>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between gap-4"><dt className="text-t-text3">结果</dt><dd className="text-right text-t-text2">{OUTCOME_LABELS[status] || status}</dd></div>
            {outcome?.entry_time && <div className="flex justify-between gap-4"><dt className="text-t-text3">触发入场</dt><dd>{formatDateTime(outcome.entry_time)}</dd></div>}
            {outcome?.resolved_at && <div className="flex justify-between gap-4"><dt className="text-t-text3">核对完成</dt><dd>{formatDateTime(outcome.resolved_at)}</dd></div>}
            <div className="flex justify-between gap-4"><dt className="text-t-text3">判断后的涨跌</dt><dd className={`text-right font-medium tabular-nums ${typeof outcome?.pct_since_anchor === 'number' && outcome.pct_since_anchor !== 0 ? outcome.pct_since_anchor > 0 ? 'text-t-up' : 'text-t-down' : 'text-t-text2'}`}>{formatPercentagePoints(outcome?.pct_since_anchor)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-t-text3">统计截至</dt><dd className="text-right text-t-text2">{formatDateTime(outcome?.evaluated_through)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="shrink-0 text-t-text3">评分规则版本</dt><dd className="min-w-0 break-words text-right text-t-text2">{outcome?.algorithm_version || '--'}</dd></div>
          </dl>
        </section>
        <section>
          <h3 className="text-sm font-semibold text-t-text">数据与模型</h3>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between gap-4"><dt className="shrink-0 text-t-text3">行情来源</dt><dd className="min-w-0 break-words text-right text-t-text2">{sourceDisplayName(prediction.evidence_provider || run?.market_provider)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="shrink-0 text-t-text3">数据时间</dt><dd className="min-w-0 text-right text-t-text2">{formatDateTime(prediction.evidence_as_of || run?.market_as_of)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="shrink-0 text-t-text3">模型</dt><dd className="min-w-0 break-words text-right text-t-text2">{run?.llm_provider && run.llm_model ? `${run.llm_provider} / ${run.llm_model}` : '--'}</dd></div>
            {prediction.source_type === 'ai' && prediction.confidence >= 0 && prediction.confidence <= 1 && <div className="flex justify-between gap-4"><dt className="text-t-text3">模型自报置信度</dt><dd>{formatRatioPercent(prediction.confidence)}</dd></div>}
            <div className="flex justify-between gap-4"><dt className="shrink-0 text-t-text3">判断方法版本</dt><dd className="min-w-0 break-words text-right text-t-text2">{prediction.prompt_version}</dd></div>
          </dl>
        </section>
      </div>

      {(prediction.evidence_provider || run?.market_provider || prediction.evidence_as_of || run?.market_as_of) &&
        <EvidenceSources sources={[{ source: prediction.evidence_provider || run?.market_provider || undefined,
          as_of: prediction.evidence_as_of || run?.market_as_of || undefined, title: `${prediction.symbol} 行情资料` }]} />}

      {prediction.scenarios.length > 0 ? (
        <section className="mt-7 border-t border-t-divider pt-6">
          <h3 className="text-sm font-semibold text-t-text">情景与失效条件</h3>
          <div className="mt-4 space-y-5">
            {prediction.scenarios.map((scenario) => (
              <div key={`${scenario.name}-${scenario.probability}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 text-sm">
                <div className="min-w-0">
                  <div className="break-words font-medium text-t-text">{scenario.name}</div>
                  <div className="mt-1.5 max-w-3xl break-words leading-6 text-t-text2">失效条件：{scenario.invalidation}</div>
                </div>
                <div className="tabular-nums text-t-text2" aria-label={`情景概率 ${formatPercentagePoints(scenario.probability)}`}>{formatPercentagePoints(scenario.probability)}</div>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function PredictionHistoryPanel() {
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('prediction') || params.get('prediction_id');
  const text = params.get('q') || '';
  const q = useSearchTerm(text);
  const symbol = params.get('symbol') || params.get('ticker') || '';
  const status = params.get('status') || '';
  const offset = Math.max(0, Number.parseInt(params.get('offset') || '', 10) || 0);
  const limit = PERSONAL_PAGE_SIZE;
  const { items, stats, loading, failure, refresh } = usePredictionHistory({ limit: limit + 1, offset, q, symbol, status, enabled: q === text.trim() });
  const detail = usePredictionDetail(selectedId || items[0]?.prediction.prediction_id);
  const selected = detail.data ?? (selectedId ? null : items[0] ?? null);
  const setFilter = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    next.set('view', 'predictions');
    next.delete('prediction_id');
    if (symbol) next.set('symbol', symbol);
    next.delete('ticker');
    if (name !== 'prediction') next.delete('prediction');
    if (name !== 'offset' && name !== 'prediction') next.delete('offset');
    if (value) next.set(name, value); else next.delete(name);
    setParams(next, { replace: name === 'q' || name === 'symbol' });
  };
  const control = 'min-w-0 rounded-lg border border-t-border bg-t-surface px-3 py-2 text-sm text-t-text';
  const aiBucket = resolveBucket(stats?.by_source, 'ai');
  const predictionStats = aiBucket ?? stats;

  return (
    <div className="flex shrink-0 flex-col gap-5 lg:min-h-0 lg:flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${control} flex-1 max-sm:basis-full`} placeholder="搜索个人预测依据" aria-label="搜索个人预测依据" value={text} maxLength={256} onChange={(e) => setFilter('q', e.target.value)} />
        <input className={`${control} w-28`} aria-label="预测标的" placeholder="全部标的" value={symbol} onChange={(e) => setFilter('symbol', e.target.value.toUpperCase())} />
        <select className={control} value={status} aria-label="预测状态" onChange={(e) => setFilter('status', e.target.value)}><option value="">全部状态</option>
          {Object.entries(OUTCOME_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <Link className="design-ghost" to="/track-record">公开 US20 基准</Link>
      </div>
      <div className="grid shrink-0 grid-cols-2 gap-x-4 border-b border-t-divider pb-4 sm:grid-cols-4">
        <StatCell label="90 天 AI 判断" value={predictionStats ? String(predictionStats.predictions) : '--'} />
        <StatCell label="已结算" value={predictionStats ? String(predictionStats.resolved) : '--'} />
        <StatCell label="命中率" value={formatRatioPercent(predictionStats?.hit_rate)} detail={predictionStats ? predictionStats.resolved ? `${predictionStats.hits} 命中 · ${predictionStats.misses} 未命中` : '还没有结束的判断，暂时算不出命中率。' : undefined} />
        <StatCell label="已失效" value={predictionStats ? String(predictionStats.invalidated) : '--'} />
      </div>

      {failure ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-t-down/10 px-4 py-3 text-sm text-t-down" role="alert">
          <span className="min-w-0 break-words">{researchFailureMessage({ error_code: failure.code })}</span>
          <button type="button" onClick={refresh} className="inline-flex min-h-9 shrink-0 items-center gap-2"><RefreshCw size={15} />重试</button>
        </div>
      ) : null}

      <div className="grid bg-t-surface lg:min-h-0 lg:flex-1 lg:grid-cols-[320px_minmax(0,1fr)] lg:overflow-hidden xl:grid-cols-[340px_minmax(0,1fr)]">
        <div className="overflow-y-auto border-t-divider max-lg:max-h-80 max-lg:border-b lg:min-h-0 lg:border-r">
          {loading ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-t-text2"><RefreshCw size={16} className="animate-spin" />正在加载…</div>
          ) : items.length === 0 && !failure ? (
            <div className="flex min-h-48 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-t-text2">
              <Target size={24} className="text-t-text3" />
              <p>{text || status || symbol ? '没有符合筛选条件的预测。' : '还没有 AI 判断记录。'}</p>
              <Link className="text-t-accent" to={symbol ? `/dashboard/${encodeURIComponent(symbol)}?tab=research` : '/dashboard'}>去个股的「我的研究」生成预测</Link>
            </div>
          ) : items.slice(0, limit).map((item) => (
            <PredictionListItem
              key={item.prediction.prediction_id}
              item={item}
              active={item.prediction.prediction_id === selected?.prediction.prediction_id}
              onSelect={() => setFilter('prediction', item.prediction.prediction_id)}
            />
          ))}
          {(offset > 0 || items.length > limit) && <nav className="flex gap-3 p-3">
            <button className="design-ghost" disabled={!offset} onClick={() => setFilter('offset', String(Math.max(0, offset - limit)))}>上一页</button>
            <button className="design-ghost" disabled={items.length <= limit} onClick={() => setFilter('offset', String(offset + limit))}>下一页</button>
          </nav>}
        </div>
        {selectedId && detail.isError ? <p role="alert" className="p-6 text-sm">找不到这条预测或暂时无法读取。<button className="design-ghost" onClick={() => void detail.refetch()}>重试</button></p>
          : selectedId && detail.isLoading ? <p role="status" className="p-6">正在读取预测…</p> : selected && <PredictionDetail key={selected.prediction.prediction_id} item={selected} detail={detail} />}
      </div>
    </div>
  );
}

function ReportsHistoryPanel({ initialReportId }: { initialReportId: string | null }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const text = params.get('q') || '';
  const term = useSearchTerm(text);
  const sessionFilter = params.get('session') || '';
  const offset = Math.max(0, Number.parseInt(params.get('offset') || '', 10) || 0);
  const { query: listQuery, items: accountItems, hasMore } = useReportHistory(term, term === text.trim(), offset, sessionFilter);
  const handoff = useChatHandoff();
  const sessions = [...new Set([sessionFilter, ...accountItems.map((item) => item.session_id)].filter(Boolean))];
  const items = sessionFilter ? accountItems.filter((item) => item.session_id === sessionFilter) : accountItems;
  const listParams = { view: 'reports', ...(text && { q: text }), ...(sessionFilter && { session: sessionFilter }) };
  const page = (start: number) => setParams({ ...listParams, offset: String(Math.max(0, start)) });
  const effectiveId = initialReportId ?? items[0]?.report_id ?? null;
  const detailQuery = useReportDetail(effectiveId);
  const report: ReportIR | null = detailQuery.data?.report ?? null;
  const error = listQuery.error ?? detailQuery.error;
  const failure = researchFailure(error, zh.history.reportsFailed);
  const loadingList = listQuery.isLoading;
  const loadingReport = detailQuery.isLoading;
  const refresh = () => {
    if (listQuery.isError) void listQuery.refetch();
    else void detailQuery.refetch();
  };
  const tickers = observedMessageTickers({ report: report || items.find((item) => item.report_id === effectiveId) });

  return (
    <div className="flex shrink-0 flex-col gap-5 lg:min-h-0 lg:flex-1">
      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-t-down/10 px-4 py-3 text-sm text-t-down" role="alert">
          <span className="min-w-0 break-words">{researchFailureMessage(error, zh.history.reportsFailed)}
            {failure.diagnostic && <details className="mt-1 text-xs text-t-text3"><summary>诊断详情</summary><pre className="whitespace-pre-wrap break-words">{failure.diagnostic}</pre></details>}
          </span>
          {failure.retryable && <button type="button" onClick={refresh} className="inline-flex min-h-9 shrink-0 items-center gap-2"><RefreshCw size={15} />重试</button>}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
      <input className="min-w-0 flex-1 rounded-lg border border-t-border bg-t-surface px-3 py-2 text-sm text-t-text" placeholder="搜索报告标题和摘要" aria-label="搜索报告标题和摘要" value={text} maxLength={200}
        onChange={(event) => setParams({ ...listParams, q: event.target.value }, { replace: true })} />
      {sessions.length > 1 || sessionFilter ? (
        <select aria-label="报告会话筛选" value={sessionFilter} onChange={(event) => setParams({ view: 'reports', q: text, session: event.target.value })}
          className="w-fit max-w-full rounded border border-t-border bg-t-surface px-3 py-2 text-sm text-t-text2">
          <option value="">全部会话</option>
          {sessions.map((session, index) => <option key={session} value={session}>{accountItems.find((item) => item.session_id === session)?.title?.slice(0, 32) || `会话 ${index + 1}`}</option>)}
        </select>
      ) : null}
      </div>

      <div className="grid bg-t-surface lg:min-h-0 lg:flex-1 lg:grid-cols-[320px_minmax(0,1fr)] lg:overflow-hidden xl:grid-cols-[340px_minmax(0,1fr)]">
        <div className="overflow-y-auto border-t-divider max-lg:max-h-80 max-lg:border-b lg:min-h-0 lg:border-r">
          {loadingList ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-t-text2"><RefreshCw size={16} className="animate-spin" />正在加载…</div>
          ) : items.length === 0 && !error ? (
            <div className="flex min-h-48 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-t-text2">
              <FileText size={24} className="text-t-text3" />
              {text ? '没有匹配的报告。' : '还没有研究报告。'}
            </div>
          ) : items.map((item) => (
            <button
              key={item.report_id}
              type="button"
              onClick={() => setParams({ ...listParams, report: item.report_id, ...(offset > 0 && { offset: String(offset) }) })}
              aria-pressed={item.report_id === effectiveId}
              className={`w-full border-l-[3px] px-4 py-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-t-accent ${item.report_id === effectiveId ? 'border-l-t-accent bg-t-accent/[0.07]' : 'border-l-transparent hover:bg-t-hover'}`}
              data-testid="report-history-item"
            >
              <div className="line-clamp-2 text-[15px] font-medium leading-6 text-t-text">{item.title || item.ticker || '未命名报告'}</div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-t-text3">
                <span>{item.ticker || '--'}</span>
                <span>{formatDateTime(item.generated_at || item.created_at)}</span>
              </div>
              {item.summary ? <div className="mt-2 line-clamp-2 text-sm leading-6 text-t-text2">{plainPreview(item.summary)}</div> : null}
            </button>
          ))}
          {(offset > 0 || hasMore) && <nav className="flex gap-3 p-3" aria-label="报告分页">
            <button className="design-ghost" disabled={!offset} onClick={() => page(offset - REPORT_PAGE_SIZE)}>上一页</button>
            <button className="design-ghost" disabled={!hasMore} onClick={() => page(offset + REPORT_PAGE_SIZE)}>下一页</button>
          </nav>}
        </div>

        <div key={effectiveId ?? 'empty'} className="min-w-0 lg:min-h-0 lg:overflow-y-auto">
          {loadingReport ? (
            <div className="flex min-h-56 items-center justify-center gap-2 text-sm text-t-text2"><RefreshCw size={16} className="animate-spin" />正在加载…</div>
          ) : report ? (
            <div className="mx-auto max-w-5xl px-5 py-6 sm:px-7">
              <div className="mb-5 flex flex-wrap items-center justify-end gap-2 border-b border-t-divider pb-4">
                <button type="button" className="design-ghost" onClick={() => handoff({ sourceView: 'research', draft: updateQuestion(),
                  reference: { kind: 'report', report_id: report.report_id }, referenceLabel: report.title || '原报告' })}>引用报告继续研究</button>
                {tickers.map((ticker) => (
                  <button
                    key={ticker}
                    type="button"
                    onClick={() => navigate(`/dashboard/${encodeURIComponent(ticker)}`)}
                    className="inline-flex min-h-10 items-center gap-2 rounded-md bg-t-hover px-3 text-sm text-t-text2 hover:text-t-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-t-accent"
                  >
                    <BarChart3 size={15} /> 打开{tickers.length > 1 && ` ${ticker} `}看板
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => navigate(`/chat?report_id=${encodeURIComponent(report.report_id)}`)}
                  className="inline-flex min-h-10 items-center gap-2 rounded-md bg-t-accent/10 px-3 text-sm text-t-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-t-accent"
                >
                  <MessageSquare size={15} /> 进入对话
                </button>
              </div>
              <ReportView report={report} readOnly />
              {report.citations?.length > 0 && <EvidenceSources sources={report.citations.map((citation) => ({ ...citation,
                confidence: citation.confidence ?? undefined, as_of: citation.published_date }))} />}
            </div>
          ) : !error ? (
            <div className="flex min-h-56 items-center justify-center text-sm text-t-text2">点左边任意一份报告查看内容。</div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function HistoryPage() {
  const owner = useStore((state) => state.authIdentity?.userId);
  const conversationCount = useStore((state) => state.conversationSummaries.filter((item) => item.messageCount > 0).length);
  const [searchParams, setSearchParams] = useSearchParams();
  const reportId = searchParams.get('report')?.trim() || searchParams.get('report_id')?.trim() || null;
  const view = searchParams.get('view');
  const tab: HistoryTab = reportId ? 'reports' : searchParams.has('prediction') || searchParams.has('prediction_id') ? 'predictions'
    : view === 'reports' || view === 'predictions' || view === 'tracking' ? view : 'conversations';
  const setTab = (target: HistoryTab) => setSearchParams({ view: target });
  const tabClass = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-md px-3 text-sm text-t-text2 transition-colors hover:text-t-text aria-selected:bg-t-surface aria-selected:font-medium aria-selected:text-t-accent aria-selected:shadow-sm aria-selected:ring-1 aria-selected:ring-t-border [@media(pointer:coarse)]:min-h-11';

  if (!owner) return <main className="design-empty" data-testid="history-login">{zh.history.login}</main>;

  return (
    <main className="flex h-full min-h-0 flex-col bg-t-bg" data-testid="history-page">
      <header className="shrink-0 border-b border-t-divider bg-t-surface px-3 py-2 sm:px-6 sm:py-5">
        <div className="mx-auto flex w-full max-w-[var(--t-shell-max,1280px)] flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 max-lg:sr-only">
            <History size={20} className="text-t-text2" />
            <h1 className="text-xl font-semibold text-t-text">全部研究</h1>
          </div>
          <div className="inline-flex flex-wrap rounded-lg border border-t-border bg-t-bg2/80 p-1 max-sm:w-full max-sm:justify-between max-sm:[&>button]:flex-1 max-sm:[&>button]:justify-center max-sm:[&>button]:px-0 max-sm:[&_svg]:hidden" role="tablist" aria-label="历史视图">
            <button type="button" role="tab" aria-selected={tab === 'conversations'} onClick={() => setTab('conversations')} className={tabClass}>
              <MessageSquare size={15} />对话{conversationCount > 0 ? <span className="rounded-full bg-t-bg2 px-1.5 py-0.5 font-mono text-[11px] text-t-text3 max-sm:hidden">{conversationCount}</span> : null}</button>
            <button type="button" role="tab" aria-selected={tab === 'predictions'} onClick={() => setTab('predictions')} className={tabClass}>
              <Target size={15} /> {zh.history.predictions}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'reports'} onClick={() => setTab('reports')} className={tabClass}>
              <FileText size={15} /> 研究报告
            </button>
            <button type="button" role="tab" aria-selected={tab === 'tracking'} onClick={() => setTab('tracking')} className={tabClass}>
              <Bell size={15} />跟踪
            </button>
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-6">
        {(tab === 'reports' || tab === 'predictions') && <div className="mb-3 flex shrink-0 items-center gap-2 text-xs text-t-text2">
          {tab === 'predictions' ? <Database size={14} /> : <CalendarClock size={14} />}
          {tab === 'predictions' ? '最近 90 天' : '最近生成'}
        </div>}
        {tab === 'tracking' ? <TrackingPanel /> : tab === 'conversations' ? <ConversationHistoryPanel /> : tab === 'predictions' ? <PredictionHistoryPanel /> : <ReportsHistoryPanel initialReportId={reportId} />}
      </div>
    </main>
  );
}

export default HistoryPage;
