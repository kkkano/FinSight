import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen, Building2, Calculator, CalendarDays, ChartCandlestick, ChartColumn, ChartNoAxesCombined, ChevronDown,
  ChevronRight, Circle, CircleAlert, CircleCheck, CircleDot, FileSearch, Landmark, ListChecks, Newspaper, Search, Square,
  TrendingUp, Users, Waypoints, type LucideIcon,
} from 'lucide-react';
import type { ThinkingStep } from '../../types';
import type { ResearchPlanStep } from '../../types/runtime';
import researchMark from '../../assets/finsight-research.svg';
import { researchFailureMessage } from '../../store/researchStream';
import styles from './ChatDesign.module.css';
import { sourceDisplayName, sourceTitleDisplayName } from '../../utils/sourceDisplayName';
import { ModelPickerButton } from '../settings/ModelPickerButton';
import { SourceIcon } from '../source/SourceIcon';
import { publicResearchText, sourceHref } from '../source/EvidenceSources.utils';
import { zh } from '../../locales/zh';
import {
  type Activity, activityText, text, buildTurnActivities, isActivityVisible, detailRows,
  normalizeDetailValue, extractDetailArticles, hasRenderableDetail,
} from './TurnActivity.utils';

const toolIcons: Record<string, LucideIcon> = {
  get_stock_historical_data: ChartCandlestick, get_technical_snapshot: ChartNoAxesCombined,
  get_event_calendar: CalendarDays, get_economic_events: Landmark, get_fred_data: Landmark,
  get_company_news: Newspaper, get_authoritative_media_news: Newspaper, get_option_chain_metrics: Waypoints,
  read_evidence: FileSearch, read_document: BookOpen, load_skill: BookOpen, use_skill: BookOpen,
  update_plan: ListChecks, get_company_info: Building2, get_performance_comparison: ChartColumn,
};

const hasDetail = (value: unknown) => value !== undefined && value !== null && value !== ''
  && (typeof value !== 'object' || Object.keys(value).length > 0);

function DetailValue({ value }: { value: unknown }) {
  const decoded = normalizeDetailValue(value);
  const articles = extractDetailArticles(decoded);
  if (articles.length) return <ul className={styles.resultArticles}>{articles.slice(0, 5).map((article, index) => <li key={index}>
    <a href={text(article.url)} target="_blank" rel="noopener noreferrer">{text(article.title) || text(article.headline)}</a>
    <div className="text-xs text-t-text3">{[text(article.source) && sourceDisplayName(text(article.source)),
      text(article.published_at || article.published_date || article.as_of).slice(0, 10)].filter(Boolean).join(' · ')}</div>
    {activityText(article.snippet || article.summary) && <p>{activityText(article.snippet || article.summary)}</p>}
  </li>)}</ul>;
  const rows = detailRows(decoded);
  if (!rows.length) return null;
  return <dl className={styles.detailPairs}>{rows.map((row, index) => <div key={index}
    className={`${styles.detailPair} ${!row.label || row.value.length > 100 || /\n|\\n/.test(row.value) ? styles.detailWide : ''}`}>
    {row.label && <dt>{row.label}</dt>}<dd>{/^https?:\/\/\S+$/.test(row.value)
      ? <a href={row.value} target="_blank" rel="noopener noreferrer" className="text-t-accent underline">{row.value}</a>
      : row.value.replace(/\\n/g, '\n')}</dd></div>)}</dl>;
}

function SourceDetails({ value }: { value: unknown }) {
  const entries = Array.isArray(value) ? value : [value];
  const sources = [...new Map(entries.map((item) => {
    const source = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const label = text(source.title) || text(source.source) || text(item);
    return [text(source.url) || `${label}:${text(source.as_of)}`, item] as const;
  })).values()];
  return <ul className="space-y-1.5">{sources.slice(0, 10).map((source, index) => {
    if (!source || typeof source !== 'object') return <li key={index}>{sourceTitleDisplayName(text(source))}</li>;
    const row = source as Record<string, unknown>;
    const title = publicResearchText(sourceTitleDisplayName(text(row.title), text(row.source || row.publisher)));
    const url = sourceHref(text(row.url));
    return <li key={index} className="flex flex-wrap items-baseline gap-x-2">
      <SourceIcon source={{ url, source: text(row.source || row.publisher) }} />
      {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="text-t-accent underline" title={url}>{title}</a> : <span>{title}</span>}
      {text(row.source) && title !== sourceDisplayName(text(row.source)) && <span className="text-t-text3">{sourceDisplayName(text(row.source))}</span>}
      {text(row.as_of) && <time className="text-t-text3">{text(row.as_of).slice(0, 10)}</time>}
    </li>;
  })}</ul>;
}

export function ActivityRow({ row, children }: { row: Activity; children?: React.ReactNode }) {
  const detail = row.details;
  const display = detail.display;
  const provider = display?.provider && sourceDisplayName(display.provider);
  const switched = display?.fallback_used && (provider ? `已切换至${provider}` : '已切换来源');
  const missing = display?.missing_sources?.length ? `${display.missing_sources.map(sourceDisplayName).join('、')} 待核实` : '';
  const delayReported = Array.isArray(detail.limitations) && detail.limitations.includes('行情延迟未知，不保证实时。');
  const summary = [row.summary, row.status === 'partial' && switched, row.status === 'fallback' && provider,
    missing, row.status === 'done' && display?.degraded_quality && '不保证实时'].filter(Boolean).join(' · ');
  const showInputs = hasRenderableDetail(detail.inputs);
  const showOutputPreview = !detail.display?.key_facts?.length && hasRenderableDetail(detail.output_preview);
  const showLimitations = hasRenderableDetail(detail.limitations);
  const hasRecordedDetails = showInputs || showOutputPreview || hasDetail(detail.sources)
    || Boolean(detail.reason || detail.error_code || detail.task || showLimitations || display?.key_facts?.length
      || provider || switched || missing || display?.degraded_quality || display?.recovery_links?.length);
  const localizedError = !detail.reason && detail.error_code && Object.hasOwn(zh.errors, detail.error_code)
    ? researchFailureMessage({ error_code: detail.error_code }) : '';
  const failure = row.status === 'error' ? detail.reason || localizedError : '';
  const displayCategory = detail.display?.kind && ({ quote: 'data', series: 'data', table: 'data', news: 'search',
    document: 'search', computation: 'compute', chart: 'chart', visual: 'chart', control: 'search' } as const)[detail.display.kind];
  const category = row.kind === 'agent' ? 'agent' : displayCategory || (/render_chart|chart/.test(row.name) ? 'chart'
    : /analy|compute|python/.test(row.name) ? 'compute' : /fetch_url|read_|filing|financial_statement|sec_company/.test(row.name) ? 'search'
      : /^get_|^fetch_/.test(row.name) ? 'data' : 'search');
  const Icon = category === 'agent' ? Users : toolIcons[row.name] ?? (category === 'chart' ? ChartNoAxesCombined
    : category === 'compute' ? Calculator : category === 'data' ? TrendingUp : Search);
  const showTask = Boolean(detail.task && detail.task !== row.summary);
  const showDegradedNotice = Boolean(display?.degraded_quality && !delayReported && ['done', 'partial', 'fallback'].includes(row.status));
  const showEmptyToolNote = !hasRecordedDetails && row.kind === 'tool';
  const showEmptyWorkNote = !hasRecordedDetails && !row.summary && row.kind === 'work';
  const showMissingFailureNote = row.status === 'error' && !failure;
  const showModelPicker = row.id === 'model_capability' && row.status === 'error';
  const hasDetailsBox = Boolean(
    showTask || switched || missing || provider || showDegradedNotice || failure
    || detail.recovery_action || showInputs || showOutputPreview || detail.display?.key_facts?.length
    || hasDetail(detail.sources) || showLimitations || display?.recovery_links?.length
    || showEmptyToolNote || showEmptyWorkNote || showMissingFailureNote || showModelPicker,
  );
  const hasExpandableBody = hasRecordedDetails || Boolean(failure) || Boolean(children)
    || Boolean(detail.recovery_action) || Boolean(display?.recovery_links?.length);
  const isEmptyStaticRow = (row.kind === 'tool' || row.kind === 'work') && row.status !== 'running' && !hasExpandableBody;
  const rowContent = <>
      <Icon size={17} strokeWidth={1.7} aria-hidden="true" />
      <span className="tool-activity-name">{row.label}</span>
      <span className={styles.activityContext}>
        <span className={styles.toolStatus}>{zh.chat.toolStatus[row.status]}</span>
        {row.target && <span className="tool-activity-target num" title={row.target}>{row.target}</span>}
        {row.status !== 'running' && summary && <span className="tool-activity-summary" title={summary}>{summary}</span>}
      </span>
      <time className="num text-xs text-t-text3">{row.duration !== undefined ? `${(row.duration / 1000).toFixed(1)}s` : ''}</time>
      {!isEmptyStaticRow
        ? <ChevronRight size={14} className="tool-detail-chevron text-t-text3" />
        : null}
  </>;
  if (isEmptyStaticRow) {
    return <div className="tool-activity" data-status={row.status}>
      <div className="tool-activity-row">{rowContent}</div>
    </div>;
  }
  return <details className="tool-activity" data-status={row.status}>
    <summary className="tool-activity-row">{rowContent}</summary>
    {hasDetailsBox && <div className="tool-activity-details space-y-3">

      {showTask && <div><p className="mb-1 font-medium">研究任务</p><DetailValue value={detail.task} /></div>}
      {(switched || missing || provider) && <p>{[switched || provider, missing].filter(Boolean).join(' · ')}</p>}
      {showDegradedNotice && <p className="text-t-text3">来源或时效受限，不保证实时。</p>}
      {failure && <div className="text-fin-danger"><p className="mb-1 font-medium">失败原因</p>
        <p className="whitespace-pre-wrap break-words">{failure}</p>
      </div>}
      {detail.recovery_action && <div><p className="mb-1 font-medium">建议</p><p>{detail.recovery_action}</p></div>}
      {(showInputs || showOutputPreview || Boolean(detail.display?.key_facts?.length)) && <div className={styles.toolPreview}>
        {showInputs && <div><p className="mb-1 font-medium">参数</p><DetailValue value={detail.inputs} /></div>}
        {detail.display?.key_facts?.length ? <div><p className="mb-1 font-medium">结果</p><dl className={styles.detailPairs}>
          {detail.display.key_facts.map((fact, index) => <div className={styles.detailPair} key={`${fact.label}:${index}`}>
            <dt>{fact.label}</dt><dd><DetailValue value={fact.value} /></dd>
          </div>)}</dl></div> : showOutputPreview && <div><p className="mb-1 font-medium">结果</p><DetailValue value={detail.output_preview} /></div>}
      </div>}
      {hasDetail(detail.sources) && <div><p className="mb-1 font-medium">来源</p><SourceDetails value={detail.sources} /></div>}
      {showLimitations && <div><p className="mb-1 font-medium">数据限制</p><DetailValue value={detail.limitations} /></div>}
      {display?.recovery_links?.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer"
        className={`${styles.articleLink} block`}>{link.title}</a>)}
      {showEmptyToolNote && <p className="text-t-text3">{row.status === 'running' ? zh.chat.waitingResult : zh.chat.noSavedDetails}</p>}
      {showEmptyWorkNote && <p className="text-t-text3">{
        row.id === 'model_capability' && row.status === 'running' ? zh.chat.modelCheckDetails
          : row.status === 'running' ? zh.chat.waitingOperation : zh.chat.operationEndedWithoutDetails}</p>}
      {showMissingFailureNote && <p className="text-t-text3">{zh.chat.missingFailureReason}</p>}
      {showModelPicker && <ModelPickerButton label={zh.chat.changeModel} />}
    </div>}{children}
  </details>;
}

export function ActivityRows({ rows }: { rows: Activity[] }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const pending = rows.find((row) => row.id === 'model_capability' && row.status === 'running' && !isActivityVisible(row));
    if (!pending || !Number.isFinite(Date.parse(pending.timestamp))) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Date.parse(pending.timestamp) + 2000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [rows]);
  const visible = rows.filter((row) => isActivityVisible(row, Math.max(now, Date.now())));
  return <div className="activity-rows">
    {visible.filter((row) => row.kind === 'agent' || !visible.some((agent) => agent.kind === 'agent' && agent.agent && agent.agent === row.agent)).map((row, index) => {
      const children = row.kind === 'agent' ? visible.filter((child) => child.kind !== 'agent' && child.agent && child.agent === row.agent) : [];
      return <ActivityRow key={row.id + ':' + index} row={row}>
        {children.length > 0 && <div className={styles.nested}>{children.map((child, childIndex) => <ActivityRow row={child} key={child.id + ':' + childIndex} />)}</div>}
      </ActivityRow>;
    })}
  </div>;
}

export function ResearchPlan({ steps, live }: { steps: ResearchPlanStep[]; live: boolean }) {
  const completed = steps.filter((step) => step.status === 'completed').length;
  return <div className={styles.plan}>
    <div className={styles.planHeading}>{zh.chat.researchPlan}<span className="num">{completed} / {steps.length}</span></div>
    <ol aria-label={zh.chat.researchPlan}>
      {steps.map((step, index) => {
        const done = step.status === 'completed';
        const active = live && step.status === 'in_progress';
        const Icon = done ? CircleCheck : active ? CircleDot : Circle;
        const status = done ? zh.chat.completed : !live ? zh.chat.planUnconfirmed : active ? zh.chat.planActive : zh.chat.planPending;
        return <li key={index} data-active={active}>
          <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
          <span>{publicResearchText(step.title)}</span><span className={styles.planStatus}>{status}</span>
        </li>;
      })}
    </ol>
  </div>;
}

export function TurnActivity({
  thinking = [], isLoading = false, startedAt, error, runStatus, summaryOnly = false, expanded, onExpandedChange,
  hasProgress = false, progressPreview, hasAnswer = false, plan, responseTime,
}: {
  thinking?: ThinkingStep[]; isLoading?: boolean; startedAt?: number; error?: string; runStatus?: string;
  summaryOnly?: boolean; expanded?: boolean; onExpandedChange?: (value: boolean) => void;
  hasProgress?: boolean; progressPreview?: string; hasAnswer?: boolean; plan?: ResearchPlanStep[]; responseTime?: number;
}) {
  const terminal = [...thinking].reverse().find((step) => ['done', 'cancelled', 'error'].includes(step.stage));
  const live = isLoading && !terminal && !['completed', 'partial', 'failed', 'cancelled', 'interrupted', 'persistence_failed'].includes(runStatus || '');
  const hasPlan = Boolean(plan?.length);
  const rows = useMemo(() => buildTurnActivities(thinking, live, hasPlan), [thinking, live, hasPlan]);
  const [openPhase, setOpenPhase] = useState<boolean | null>(null);
  const open = expanded ?? openPhase === live;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  const stopped = runStatus === 'cancelled' || terminal?.stage === 'cancelled';
  const failed = Boolean(error) || terminal?.stage === 'error' || ['failed', 'interrupted', 'persistence_failed'].includes(runStatus || '');
  const partial = !failed && (runStatus === 'partial' || terminal?.result?.status === 'partial');
  const end = terminal ? Date.parse(terminal.timestamp) : now;
  const elapsed = startedAt !== undefined && Number.isFinite(end) && (live || terminal)
    ? Math.max(0, Math.round((end - startedAt) / 1000)) : responseTime === undefined ? undefined : Math.round(responseTime);
  if (!rows.length && !live && !stopped && !failed && !partial && !hasProgress && !hasPlan) return null;
  const running = [...rows].reverse().filter((row) => row.status === 'running' && isActivityVisible(row, now));
  const current = running.find((row) => row.kind === 'tool') ?? running[0];
  const waiting = hasAnswer ? '正在生成回答…' : hasProgress || rows.some((row) => row.status === 'done')
    ? '正在整理资料…' : zh.chat.processingQuestion;
  const activity = current?.label.startsWith('正在') ? current.label : current && zh.chat.currentActivity(current.label);
  const toolCount = rows.filter((row) => row.kind === 'tool').length;
  const currentTask = !open && !hasAnswer ? activityText(plan?.find((step) => step.status === 'in_progress')?.title) : undefined;
  const caption = live ? currentTask || activity || waiting
    : stopped ? zh.chat.stoppedLabel : runStatus === 'persistence_failed' ? zh.chat.savingFailed : failed ? zh.chat.incomplete : partial ? zh.chat.analysisPartial : elapsed === undefined ? zh.chat.completed : zh.chat.processed;
  const showPreview = live && !open && !hasAnswer && !currentTask && current?.kind !== 'tool' && activityText(progressPreview);
  const showThinking = live && !hasAnswer && !currentTask && !activity && !showPreview;
  return <section className="turn-activity" aria-label={zh.chat.researchProcess}>
    {/* 播报只含活动与终态，计时和正文流更新不改变这个区域。 */}
    <span role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="research-status">{caption}</span>
    <button type="button" className="turn-activity-toggle" onClick={() => { setOpenPhase(open ? null : live); onExpandedChange?.(!open); }} aria-expanded={open}>
      {failed ? <CircleAlert size={13} className="text-t-error" />
        : partial ? <CircleAlert size={13} className="text-fin-warning" />
          : stopped ? <Square size={11} className="text-t-text3" />
            : <img className={styles.researchMark} src={researchMark} width={20} height={20} alt="" data-active={live} />}
      <span className={showPreview ? 'sr-only' : 'truncate'} lang={showThinking ? 'en' : undefined}>{showThinking ? 'Thinking' : caption}</span>
      {showPreview && <span className="flex min-w-0 justify-end overflow-hidden whitespace-nowrap" aria-hidden="true">{showPreview}</span>}
      {elapsed !== undefined && <span className="num shrink-0 text-t-text3">{zh.chat.durationSeconds(elapsed)}</span>}
      {!live && !failed && !stopped && !partial && toolCount > 0 && <span className="shrink-0 text-t-text3">{zh.chat.toolCallCount(toolCount)}</span>}
      {open ? <ChevronDown size={14} className="text-t-text3" /> : <ChevronRight size={14} className="text-t-text3" />}
    </button>
    {open && !summaryOnly && <div>
      {terminal?.message && (failed || partial) && <p className="px-2 py-2 text-sm text-t-text2">{activityText(terminal.message, terminal.result?.error_code)}</p>}
      <div className={styles.process}>
        {hasPlan && plan && <ResearchPlan steps={plan} live={live} />}
        <ActivityRows rows={rows} />
      </div>
      {!rows.length && !hasPlan && <p className="px-2 py-2 text-sm text-t-text3">{zh.chat.noProcessRecords}</p>}
    </div>}
  </section>;
}
