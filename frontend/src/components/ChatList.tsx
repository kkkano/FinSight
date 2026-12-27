import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, RefreshCcw, ExternalLink, Link2, ChartNoAxesCombined, ShieldCheck, CircleAlert, Minimize2, ChevronRight } from 'lucide-react';
import { InlineChart } from './InlineChart';
import {
  SmartChartRenderer,
  getRenderableMessageContent,
  isPriceLikeInlineBlock,
  parseSmartChartBlocks,
  resolveRealPriceChartRequest,
} from './SmartChart';
import { ActivityRows, ResearchPlan, TurnActivity } from './chat/TurnActivity';
import researchMark from '../assets/finsight-research.svg';
import { ResearchArtifactView } from './chat/ResearchArtifactView';
import { SvgArtifactView } from './chat/SvgArtifactView';
import { ActionConfirmationCard } from './chat/ActionConfirmationCard';
import { answerForReview, isRevisionBlock, matchesResearchText, researchFailureMessage } from '../store/researchStream';
import { ReasoningBlock } from './chat/ReasoningBlock';
import { ResearchReviewBlock } from "./chat/ResearchReview";
import { buildMessageTimeline } from './chat/messageTimeline';
import styles from './chat/ChatDesign.module.css';
import { ResearchDrawer } from './chat/ResearchDrawer';
import { publicNotice, publicResearchText, sourceEntries } from './source/EvidenceSources.utils';
import { bindResearchCitations, citationId } from '../utils/researchCitations';
import { normalizeMarkdown, remarkFixCjkStrong } from '../utils/markdown';
import { sourceDisplayName, sourceTitleDisplayName } from '../utils/sourceDisplayName';
import { EvidenceSources } from './source/EvidenceSources';
import { SourceIcons } from './source/SourceIcon';
import { ReportView } from './report';
import { useStore } from '../store/useStore';
import type { ChartType, EvidenceItem, Message, CompactionCheckpoint } from '../types/index';
import { formatTokenCount } from './chat/contextUsageUtils';
import { useToast } from './ui/Toast';
import { MESSAGE_ACTION_LABELS, copyTextWithFeedback } from './chatMessageActions';
import { useChatStream } from '../hooks/useChatStream';
import { zh } from '../locales/zh';
import { EmptyState } from './ui/EmptyState';
import { extractExplicitTickers, TICKER_PATTERN } from '../utils/ticker';
import { parseChartMarkers } from '../utils/chartIntent';
import { createTickerLinkPlugin, tickerFromDashboardHref } from '../utils/tickerMarkdown';
import { TickerLink } from './common/TickerLink';
import { AnswerFooter } from './research/ResearchActions';
import { applyChatHandoff } from '../hooks/useChatHandoff';

// ── Shared sub-components ──

const MessageEvidenceContext = React.createContext<{
  sources: EvidenceItem[];
  entries: ReturnType<typeof sourceEntries>;
  tickers: string[];
  openSource?: (id: string) => void;
}>({ sources: [], entries: [], tickers: [] });

/** 从消息的结构化字段（后端观察标的、报告标的、资料来源与产物元数据）收集已确认的股票代码。 */
function collectStructuredMessageTickers(msg: Message): string[] {
  const seen = new Set<string>();
  const tickers: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    for (const part of raw.split(',')) {
      const token = part.trim().toUpperCase();
      if (!token || token === 'RESEARCH' || seen.has(token) || !TICKER_PATTERN.test(token)) continue;
      seen.add(token);
      tickers.push(token);
    }
  };
  for (const item of msg.tickers ?? []) add(item);
  add(msg.report?.ticker);
  for (const source of msg.evidence_pool ?? []) {
    const rec = source as EvidenceItem & { ticker?: unknown; metadata?: { parameters?: { ticker?: unknown; symbol?: unknown } } };
    add(rec.ticker);
    add(rec.metadata?.parameters?.ticker);
    add(rec.metadata?.parameters?.symbol);
  }
  for (const block of msg.blocks ?? []) {
    if (block.kind === 'artifact') add(block.artifact.metadata?.ticker);
  }
  return tickers;
}

type MarkdownNode = { type: string; value?: string; children?: MarkdownNode[] };

// 先绑定旧版引用，再清理可见文字。链接目标和示例代码使用原始内容。
function publicMarkdownText() {
  function visit(node: MarkdownNode) {
    if (node.type === 'text' && node.value) node.value = publicResearchText(node.value);
    if (node.type === 'inlineCode' && node.value && /^(?:h_|dataset_)[a-zA-Z0-9_-]+$/.test(node.value)) node.value = '研究数据';
    node.children?.forEach(visit);
  }
  return visit;
}

const DataOriginTag: React.FC<{ data_origin?: string; fallback_used?: boolean; as_of?: string | null; tried_sources?: string[] }> = ({
  data_origin, fallback_used, as_of, tried_sources,
}) => {
  if (data_origin === 'LLM' || (!data_origin && !fallback_used)) return null;
  const sourceLabel = sourceDisplayName(data_origin);
  return (
    <div className="mt-2 text-[11px] text-fin-muted flex items-center gap-2">
      <span className={`px-2 py-0.5 rounded-full border border-t-border ${fallback_used ? 'text-t-accent' : ''}`}>
        {zh.chat.source}: {sourceLabel} {fallback_used ? `(${zh.chat.toolStatus.fallback})` : ''}
      </span>
      {as_of && <span className="px-2 py-0.5 rounded-full border border-fin-border/60 bg-fin-bg/60">{zh.chat.asOf}: {as_of}</span>}
      {tried_sources && tried_sources.length > 0 && (
        <span className="text-2xs text-fin-muted/70">{zh.chat.triedSources}: {tried_sources.map(sourceDisplayName).join(' → ')}</span>
      )}
    </div>
  );
};

type MessagePayload = Message;

function MessageBlocks({ msg, onRetry, onRevise }: {
  msg: MessagePayload;
  onRetry: () => void;
  onRevise: (reviewId: string) => void;
}) {
  const showProviderReasoning = useStore((state) => state.showProviderReasoning);
  const isChatLoading = useStore((state) => state.isChatLoading);
  const blocks = (msg.blocks ?? []).filter((block) => block.kind !== 'reasoning' || block.reasoning_kind !== 'provider_raw' || showProviderReasoning);
  const reviews = blocks.filter((block) => block.kind === 'review');
  const supersededReviews = new Set(reviews.map((block) => block.review.supersedes_review_id).filter(Boolean));
  const revisions = blocks.filter(isRevisionBlock);
  const revisionRequest = msg.reviewRevision ?? msg.requestSnapshot?.reviewRevision;
  const postAnswerRunning = Boolean(!msg.isLoading && msg.runStatus === 'running' && isChatLoading && msg.content);
  // 仅正式深度研报、显式修订及运行中的核查展示折叠核查条；普通对话（含历史记录）保持清爽正文。
  const showReviewBlocks = Boolean(
    msg.report
    || msg.requestSnapshot?.outputMode === 'investment_report'
    || revisionRequest
    || (!msg.requestSnapshot && msg.runId && reviews.some((block) => block.review.answer_sha256))
    || revisions.length > 0
    || reviews.some((block) => block.review.status === 'running')
    || (postAnswerRunning && reviews.length > 0),
  );
  const textMatches = matchesResearchText(blocks, msg.content);
  const [drawer, setDrawer] = useState<'sources' | 'review' | null>(null);
  const [processOpen, setProcessOpen] = useState<'running' | 'finished' | null>(null);
  const [sourceId, setSourceId] = useState<string>();
  const [original, setOriginal] = useState(false);
  const sources = msg.evidence_pool ?? [];
  const entries = useMemo(() => sourceEntries(msg.evidence_pool ?? []), [msg.evidence_pool]);
  const structuredTickers = useMemo(() => collectStructuredMessageTickers(msg), [msg]);
  const sourceCount = entries.length;
  const openSource = (id?: string) => {
    setSourceId(id);
    setDrawer('sources');
  };
  const review = showReviewBlocks ? reviews.at(-1)?.review : undefined;
  const activeReview = original && revisions.at(-1)?.review_id
    ? reviews.find((item) => item.review.review_id === revisions.at(-1)?.review_id)?.review ?? review : review;
  const reviewCount = (activeReview?.findings?.length ?? 0) + (activeReview?.coverage?.filter((item) => !item.met).length ?? 0);
  const passed = activeReview?.verdict === 'pass' && !reviewCount;
  const reviewLabel = activeReview?.status === 'running' ? '核查中' : activeReview?.status === 'unavailable' ? '继续核查'
    : passed ? '已核查' : reviewCount ? `${reviewCount} 项待核对` : '查看核查';
  const phase = msg.isLoading && (!msg.runStatus || msg.runStatus === 'running') ? 'running' : 'finished';
  const expanded = processOpen === phase;
  const plan = blocks.find((block) => block.kind === 'plan')?.steps;
  const timeline = buildMessageTimeline(blocks.filter((block) => block.kind !== 'review'), msg.thinking ?? [], Boolean(msg.isLoading), original);
  const hasProgress = blocks.some((block) => (block.kind === 'reasoning' && block.content.trim())
    || (block.kind === 'text' && block.content_phase === 'progress' && block.content.trim()));
  const latest = timeline.at(-1);
  const latestBlock = latest?.kind === 'block' ? latest.block : undefined;
  const progressPreview = (latestBlock?.kind === 'text' && latestBlock.content_phase === 'progress')
    || (latestBlock?.kind === 'reasoning' && latestBlock.reasoning_kind === 'summary')
    ? latestBlock.content.trim() : '';
  const isProcessItem = (item: typeof timeline[number]) => item.kind === 'activity'
    || item.block.kind === 'reasoning' || (item.block.kind === 'text' && item.block.content_phase === 'progress');
  const renderItem = (item: typeof timeline[number]) => {
    if (item.kind === 'activity') return expanded ? <ActivityRows key={`activity:${item.rows[0].id}`} rows={item.rows} /> : null;
    const block = item.block;
    if (block.kind === 'text') {
      if (block.content_phase === 'progress') return expanded && publicNotice(block.content)
        ? <div key={block.id} data-block-id={block.id} data-testid="research-progress" className={styles.progressText} aria-label="过程说明">
          <ReactMarkdown remarkPlugins={[remarkGfm, remarkFixCjkStrong, publicMarkdownText]} components={{ a: ({ href, children }) => <SourceLink href={href || ''} label={children} /> }}>
            {bindResearchCitations(normalizeMarkdown(block.content), sources)}
          </ReactMarkdown>
        </div> : null;
      return textMatches && !showReportCard ? <div key={block.id} data-block-id={block.id}><MessageBody content={block.content} /></div> : null;
    }
    if (block.kind === 'artifact') {
      if (block.artifact.kind === 'svg') return <SvgArtifactView key={block.id} artifact={block.artifact} sources={msg.evidence_pool} />;
      return <ResearchArtifactView key={block.id} artifact={block.artifact} sources={msg.evidence_pool}
        message={msg.isLoading || msg.error ? undefined : msg} />;
    }
    if (block.kind === 'action') return <ActionConfirmationCard key={block.id} action={block.action} runId={msg.runId} />;
    if (block.kind === 'review' || block.kind === 'plan') return null;
    return <ReasoningBlock key={block.id} block={{ ...block, content: publicNotice(block.content) }} live={Boolean(msg.isLoading && item === latest)} />;
  };
  // 原生报告已包含正文、产物和核查块，历史报告仍用完整报告视图。
  const showReportCard = Boolean(msg.report && (!textMatches || !blocks.some((block) => block.kind === 'text')));
  return <MessageEvidenceContext.Provider value={{ sources, entries, tickers: structuredTickers, openSource }}>
    {revisionRequest && <a className={styles.articleLink}
      href={`#message-${revisionRequest.source_message_id}`}>{zh.chat.review.originalAnswer}</a>}
    <div className={styles.researchBar}>
      <TurnActivity thinking={msg.thinking} isLoading={msg.isLoading} startedAt={msg.timestamp} responseTime={msg.responseTime} error={msg.error} runStatus={msg.runStatus}
        summaryOnly expanded={expanded} onExpandedChange={(value) => setProcessOpen(value ? phase : null)}
        plan={plan} hasProgress={hasProgress} progressPreview={progressPreview} hasAnswer={Boolean(msg.content)} />
      <div className={styles.researchTools}>
        {sourceCount > 0 && <button type="button" onClick={() => openSource()}><SourceIcons sources={sources} />资料 {sourceCount}</button>}
        {activeReview && <button type="button" onClick={() => setDrawer('review')} data-review-id={activeReview.review_id}
          className={passed ? 'text-t-success' : styles.pendingReview}>
          {passed ? <ShieldCheck size={14} /> : <CircleAlert size={14} />}{reviewLabel}
        </button>}
      </div>
    </div>
    {expanded && <div className={styles.process}>
      {plan && <ResearchPlan steps={plan} live={Boolean(msg.isLoading && (!msg.runStatus || msg.runStatus === 'running'))} />}
      {timeline.filter(isProcessItem).map(renderItem)}
      {!plan && !timeline.some(isProcessItem) && <p role="status">{msg.isLoading ? zh.chat.processingQuestion : zh.chat.noProcessRecords}</p>}
    </div>}
    {revisions.length > 0 && <div className={styles.sourceFilters} role="group" aria-label="回答版本">
      <button type="button" onClick={() => setOriginal(false)} aria-pressed={!original}>修订版</button>
      <button type="button" onClick={() => setOriginal(true)} aria-pressed={original}>修订前的回答</button>
    </div>}
    {timeline.filter((item) => !isProcessItem(item)).map(renderItem)}
    {showReportCard && msg.report ? <ReportView report={msg.report} />
      : !textMatches && msg.content && msg.content !== msg.error ? Array.isArray(msg.blocks)
        ? <MessageBody content={msg.content} />
        : <LegacyMessageWithChart content={msg.content} isStreaming={Boolean(msg.isLoading)} onRetry={onRetry} /> : null}
    {postAnswerRunning && (
      <p role="status" className="mt-3 flex items-center gap-2 text-xs text-t-text3">
        <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-t-accent" aria-hidden="true" />
        {reviews.some((block) => block.review.status === 'running')
          ? '正在核查报告数据与引用…'
          : reviews.some((block) => block.review.status === 'completed' && (block.review.findings?.length ?? 0) > 0)
            ? '正在根据核查意见自动修订报告…'
            : '正在完成最终核查与保存…'}
      </p>
    )}
    {drawer && <ResearchDrawer title={drawer === 'sources' ? '参考资料' : '核查详情'}
      onClose={() => setDrawer(null)}>
      {drawer === 'sources' && <EvidenceSources sources={sources} expanded focusId={sourceId} />}
      {drawer === 'review' && reviews.map((block) => {
        const superseded = supersededReviews.has(block.review.review_id);
        const current = activeReview?.review_id === block.review.review_id;
        const detail = <ResearchReviewBlock review={block.review} expanded={current}
          renderText={(text) => <MessageMarkdown content={text} />}
          answer={answerForReview(blocks, block.review.review_id, msg.content)}
          onRevise={!superseded && msg.runId ? () => { setDrawer(null); onRevise(block.review.review_id); } : undefined}
          disabled={isChatLoading || Boolean(msg.isLoading)} />;
        return current ? <React.Fragment key={block.id}>{detail}</React.Fragment>
          : <details key={block.id} className={styles.referenceDetails}><summary>{superseded ? zh.chat.review.previousReview : '最新核查'}</summary>{detail}</details>;
      })}
    </ResearchDrawer>}
  </MessageEvidenceContext.Provider>;
}

const AssistantContent: React.FC<{
  msg: MessagePayload;
  onRetry: () => void;
  onDelete: () => void;
  onRevise: (reviewId: string) => void;
}> = ({ msg, onRetry, onDelete, onRevise }) => {
  const errorStep = [...(msg.thinking ?? [])].reverse().find((step) => step.result?.error_code || step.result?.failure_detail);
  const stepErrorCode = typeof errorStep?.result?.error_code === 'string' ? errorStep.result.error_code : undefined;
  const failureTitle = msg.error ? researchFailureMessage({ error_code: stepErrorCode || msg.error }) : '';
  const rawFailureDetail = typeof errorStep?.result?.failure_detail === 'string' && errorStep.result.failure_detail.trim()
    ? errorStep.result.failure_detail
    : msg.error || '';
  const failureDetail = msg.error ? publicNotice(rawFailureDetail, stepErrorCode) : '';
  return <>
    <MessageBlocks msg={msg} onRetry={onRetry} onRevise={onRevise} />
    {msg.error && <div className="mt-3 border-l-2 border-fin-danger/50 pl-3 text-sm text-fin-danger">
      <p role="alert">{failureTitle}</p>
      {failureDetail && failureDetail !== failureTitle && <p className="mt-1 text-xs text-t-text3">{failureDetail}</p>}
    </div>}
    <DataOriginTag
      data_origin={msg.data_origin}
      fallback_used={msg.fallback_used}
      as_of={msg.as_of}
      tried_sources={msg.tried_sources}
    />
    {!msg.isLoading && msg.id !== 'welcome' && <MessageActions
      message={msg}
      onRetry={onRetry}
      onDelete={onDelete}
    />}
  </>;
};

const areMessagePropsEqual = (prev: { msg: MessagePayload }, next: { msg: MessagePayload }): boolean => prev.msg === next.msg;

const FlatMessageImpl: React.FC<{
  msg: MessagePayload;
  onRetry: () => void;
  onDelete: () => void;
  onRevise: (reviewId: string) => void;
}> = ({ msg, onRetry, onDelete, onRevise }) => {
  const isUser = msg.role === 'user';
  if (isUser) {
    // TERMINAL：用户消息 = 右对齐轻色块，无头像
    return (
      <div id={`message-${msg.id}`} className={`chat-message ${styles.message}`}>
        <div className={styles.user}>
          <div className={styles.userBubble}>
            <p className="whitespace-pre-wrap m-0">{msg.content}</p>
          </div>
        </div>
      </div>
    );
  }
  if (msg.id === 'welcome') {
    return (
      <section id={`message-${msg.id}`} className={`chat-message ${styles.welcomeCanvas}`} aria-label="研究助手欢迎页">
        <img src={researchMark} alt="" aria-hidden="true" className="h-11 w-11" />
        <h2 className="text-[20px] font-semibold tracking-tight text-t-text">今天想研究什么？</h2>
      </section>
    );
  }
  // 助手回答采用无框阅读流，过程与产物保留在所属消息中。
  return (
    <div id={`message-${msg.id}`} className={`chat-message ${styles.message} ${msg.report || msg.blocks?.some((block) => block.kind === 'artifact') ? styles.messageWide : ''}`}>
      <div>
        <div className="relative">
          <div className={styles.answer} data-answer-id={!msg.isLoading && !msg.error ? msg.id : undefined}>
            <AssistantContent msg={msg} onRetry={onRetry} onDelete={onDelete} onRevise={onRevise} />
          </div>
        </div>
      </div>
    </div>
  );
};

// ── Main ChatList ──

export const FlatMessage = React.memo(FlatMessageImpl, areMessagePropsEqual);

export const CompactionDivider: React.FC<{ checkpoint: CompactionCheckpoint }> = ({ checkpoint }) => {
  const saved = typeof checkpoint.saved_tokens === 'number'
    ? checkpoint.saved_tokens
    : Math.max(0, (checkpoint.tokens_before || 0) - (checkpoint.tokens_after || 0));
  const summary = checkpoint.summary;
  const triggerLabel = checkpoint.trigger === 'manual' ? '手动压缩' : '自动压缩';

  return (
    <div className={styles.compactionDivider} data-testid="compaction-divider">
      <details className={styles.compactionDetails}>
        <summary className={styles.compactionSummary}>
          <Minimize2 size={13} className="shrink-0" />
          <span className="truncate">
            已压缩 {checkpoint.covered_message_count} 条历史 · 节省 {formatTokenCount(saved)} tokens
          </span>
          <span className="shrink-0 rounded bg-t-hover px-1.5 py-0.5 text-[10.5px] text-t-text3">{triggerLabel}</span>
          {checkpoint.focus && (
            <span className="hidden sm:inline truncate max-w-36 text-[11px] text-t-text3">· {checkpoint.focus}</span>
          )}
          <span className={styles.compactionChevron}>
            <ChevronRight size={13} />
          </span>
        </summary>
        <div className={styles.compactionBody}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-t-text3">
            <span>覆盖历史至锚点消息 · 摘要保留关键约束与来源证据</span>
            <span className="num">
              {formatTokenCount(checkpoint.tokens_before)} → {formatTokenCount(checkpoint.tokens_after)} tokens
            </span>
          </div>
          {summary.user_constraints.length > 0 && (
            <div>
              <p className="font-medium text-t-text">用户约束</p>
              <ul className="mt-1 list-disc pl-4 space-y-0.5">
                {summary.user_constraints.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            </div>
          )}
          {summary.confirmed_facts.length > 0 && (
            <div>
              <p className="font-medium text-t-text">已确认事实</p>
              <ul className="mt-1 space-y-1">
                {summary.confirmed_facts.map((fact, idx) => {
                  const meta = [
                    fact.subject || fact.ticker,
                    fact.metric,
                    fact.period_end || fact.period,
                    fact.currency,
                    fact.reporting_basis,
                  ].filter(Boolean).join(' · ');
                  const refs = (fact.source_refs || [])
                    .map((ref) => (ref.run_id && ref.source_id ? `${ref.run_id}:${ref.source_id}` : ref.source_id || ''))
                    .filter(Boolean);
                  return (
                    <li key={idx} className="rounded bg-t-surface/70 px-2 py-1 border border-t-line">
                      <span>{fact.fact}</span>
                      {(meta || refs.length > 0) && (
                        <span className="ml-2 text-[11px] text-t-text3">
                          {meta ? `[${meta}] ` : ''}
                          {refs.length > 0 ? `来源: ${refs.join(', ')}` : ''}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {summary.open_questions.length > 0 && (
            <div>
              <p className="font-medium text-t-text">待跟进 / 待核实</p>
              <ul className="mt-1 list-disc pl-4 space-y-0.5 text-t-text3">
                {summary.open_questions.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            </div>
          )}
        </div>
      </details>
    </div>
  );
};

function checkpointTimeMs(value: unknown): number {
  if (typeof value !== 'string' || !value.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resolveActiveCompactionPlacement(visibleMessages: Message[]): { index: number; position: 'after' | 'before'; checkpoint: CompactionCheckpoint } | null {
  const indexById = new Map<string, number>();
  visibleMessages.forEach((msg, idx) => {
    indexById.set(msg.id, idx);
  });
  let bestAfter: { index: number; position: 'after'; checkpoint: CompactionCheckpoint } | null = null;
  let fallbackBefore: { index: number; position: 'before'; checkpoint: CompactionCheckpoint } | null = null;
  visibleMessages.forEach((msg, idx) => {
    const cp = msg.compactionCheckpoint;
    if (!cp || !cp.summary) return;
    const coveredId = cp.covered_through_message_id;
    const anchorIdx = coveredId ? indexById.get(coveredId) : undefined;
    const createdMs = checkpointTimeMs(cp.created_at);
    if (anchorIdx !== undefined) {
      const bestCreatedMs = bestAfter ? checkpointTimeMs(bestAfter.checkpoint.created_at) : 0;
      if (!bestAfter || anchorIdx > bestAfter.index || (anchorIdx === bestAfter.index && createdMs >= bestCreatedMs)) {
        bestAfter = { index: anchorIdx, position: 'after', checkpoint: cp };
      }
    } else {
      const fallbackCreatedMs = fallbackBefore ? checkpointTimeMs(fallbackBefore.checkpoint.created_at) : 0;
      if (!fallbackBefore || idx > fallbackBefore.index || (idx === fallbackBefore.index && createdMs >= fallbackCreatedMs)) {
        fallbackBefore = { index: idx, position: 'before', checkpoint: cp };
      }
    }
  });
  return bestAfter ?? fallbackBefore;
}

type AnswerExcerpt = { messageId: string; text: string; artifact?: string; x: number; y: number };

function AnswerSelection({ container }: { container: React.RefObject<HTMLDivElement | null> }) {
  const [selection, setSelection] = useState<AnswerExcerpt>();
  const toolbar = useRef<HTMLDivElement>(null);
  const message = useStore((state) => selection && state.messages.find((row) => row.id === selection.messageId));
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const pick = (target: EventTarget | null) => {
      if (!(target instanceof Element) || !root.contains(target) || target.closest('button, a, [role="dialog"]')) return;
      const messageId = target.closest<HTMLElement>('[data-answer-id]')?.dataset.answerId;
      if (!messageId) return;
      const range = window.getSelection();
      const cell = target.closest('td');
      const body = target.closest('.fs-prose');
      let text = '';
      if (cell && (body || cell.closest('.research-artifact'))) {
        const headers = cell.closest('table')?.tHead?.rows[0]?.cells;
        const row = cell.closest('tr')?.cells[0];
        text = [cell.cellIndex > 0 && headers?.[0]?.textContent, row !== cell && row?.textContent,
          headers?.[cell.cellIndex]?.textContent, cell.textContent].filter(Boolean).join(' · ');
      } else if (body && range?.anchorNode && range.focusNode && body.contains(range.anchorNode) && body.contains(range.focusNode)) {
        text = range.toString().trim();
      }
      if (!text) return;
      const rect = cell?.getBoundingClientRect() ?? range?.getRangeAt(0).getBoundingClientRect();
      if (rect) setSelection({ messageId, text: text.slice(0, 2000), artifact: cell?.closest('figure')?.dataset.artifactId,
        x: Math.max(8, Math.min(window.innerWidth - 172, rect.left)), y: Math.max(8, Math.min(window.innerHeight - 58, rect.bottom + 4)) });
    };
    const onSelection = () => {
      const range = window.getSelection();
      if (range && !range.isCollapsed) pick(range.anchorNode?.parentElement ?? null);
    };
    const onPointer = (event: PointerEvent) => pick(event.target);
    const dismiss = () => setSelection(undefined);
    const onPress = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolbar.current?.contains(event.target)) dismiss();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
      if (event.key === 'Enter' && event.target instanceof HTMLTableCellElement) pick(event.target);
    };
    document.addEventListener('selectionchange', onSelection);
    document.addEventListener('pointerdown', onPress);
    document.addEventListener('keydown', onKey);
    root.addEventListener('pointerup', onPointer);
    const scroller = root.parentElement;
    scroller?.addEventListener('scroll', dismiss);
    return () => {
      document.removeEventListener('selectionchange', onSelection);
      document.removeEventListener('pointerdown', onPress);
      document.removeEventListener('keydown', onKey);
      root.removeEventListener('pointerup', onPointer);
      scroller?.removeEventListener('scroll', dismiss);
    };
  }, [container]);
  if (!selection || !message || message.isLoading || message.error) return null;
  const ask = () => {
    const session = useStore.getState().sessionId;
    applyChatHandoff({ draft: '请解释选中内容的依据与影响，并核对数据口径。', sourceView: 'research', targetSession: session,
      activeSymbol: message.tickers?.length === 1 ? message.tickers[0] : undefined,
      reference: { kind: 'message', session_id: session, message_id: message.id, run_id: message.runId, artifact_id: selection.artifact },
      selections: [{ id: selection.artifact || message.id, type: 'doc', title: selection.text.slice(0, 96), snippet: selection.text }] });
    setSelection(undefined);
    window.getSelection()?.removeAllRanges();
  };
  return <div ref={toolbar} className="fixed z-50 flex rounded-lg border border-t-border bg-t-surface text-sm shadow-lg" style={{ top: selection.y, left: selection.x }}>
    <button type="button" className="px-3 py-2 text-t-accent" onClick={ask}>引用并追问</button>
    <button type="button" className="px-3 py-2 text-t-text3" onClick={() => setSelection(undefined)}>取消</button>
  </div>;
}

export const ChatList: React.FC = () => {
  const messages = useStore((state) => state.messages);
  const visibleMessages = useMemo(
    () => (messages.some((message) => message.role === 'user') ? messages.filter((message) => message.id !== 'welcome') : messages),
    [messages],
  );
  const compactionPlacement = useMemo(() => resolveActiveCompactionPlacement(visibleMessages), [visibleMessages]);
  const sessionId = useStore((state) => state.sessionId);
  const removeMessage = useStore((state) => state.removeMessage);
  const { toast } = useToast();
  const chatStream = useChatStream(sessionId);
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const touchY = useRef(0);
  const running = messages.some((message) => message.isLoading);
  const [showJump, setShowJump] = useState(false);
  const pauseFollow = useCallback(() => {
    const element = containerRef.current;
    // 内容不足一屏或已接近底部时，不显示“回到最新”按钮。
    if (!element || element.scrollHeight - element.clientHeight <= 24
      || element.scrollHeight - element.scrollTop - element.clientHeight <= 24) return;
    pinned.current = false;
    setShowJump(true);
  }, []);
  const followLatest = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    if (!pinned.current) {
      // 折叠研究过程等导致内容高度收缩到一屏内或已贴底时，自动隐藏“回到最新”。
      if (element.scrollHeight - element.clientHeight <= 24
        || element.scrollHeight - element.scrollTop - element.clientHeight <= 24) {
        pinned.current = true;
        setShowJump(false);
      }
      return;
    }
    element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
  }, []);
  const handleScroll = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
    const atBottom = distanceFromBottom <= 24 || element.scrollHeight - element.clientHeight <= 24;
    if (!atBottom && element.scrollTop < lastTop.current) pauseFollow();
    if (atBottom) {
      pinned.current = true;
      setShowJump(false);
    }
    lastTop.current = element.scrollTop;
  }, [pauseFollow]);
  useEffect(() => { pinned.current = true; setShowJump(false); }, [sessionId]);
  useEffect(followLatest, [followLatest, messages, sessionId]);
  useEffect(() => {
    if ((!running && !showJump) || !contentRef.current || !containerRef.current) return;
    // 展开/收起过程、工具详情或软键盘改变布局时，同步贴底或收起“回到最新”。
    const observer = new ResizeObserver(followLatest);
    observer.observe(contentRef.current);
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [followLatest, running, showJump]);
  return <div id="chat-scroll-container" ref={containerRef} onScroll={handleScroll}
    onWheel={(event) => { if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) pauseFollow(); }}
    onTouchStart={(event) => { touchY.current = event.touches[0].clientY; }}
    onTouchMove={(event) => {
      const y = event.touches[0].clientY;
      if (y > touchY.current && event.currentTarget.scrollTop > 0) pauseFollow();
      touchY.current = y;
    }}
    className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-8 sm:px-6">
    <div ref={contentRef} className="flow-root">{visibleMessages.map((msg, idx) => (
      <React.Fragment key={msg.id}>
        {compactionPlacement?.position === 'before' && compactionPlacement.index === idx && (
          <CompactionDivider checkpoint={compactionPlacement.checkpoint} />
        )}
        <FlatMessage msg={msg}
          onRetry={() => void chatStream.retry(msg.id)} onDelete={() => {
            void removeMessage(msg.id).then((ok) => {
              if (!ok) {
                toast({ type: 'error', title: '删除消息失败', message: '未能同步删除到服务器，已恢复原消息，请稍后重试。' });
              }
            });
          }}
          onRevise={(reviewId) => void chatStream.revise(msg.id, reviewId)} />
        {compactionPlacement?.position === 'after' && compactionPlacement.index === idx && (
          <CompactionDivider checkpoint={compactionPlacement.checkpoint} />
        )}
      </React.Fragment>
    ))}</div>
    <AnswerSelection key={sessionId} container={contentRef} />
    {showJump && <div className={styles.jumpWrap}><button type="button" className={styles.jumpButton}
      onClick={() => { pinned.current = true; setShowJump(false); followLatest(); }}
      aria-label={zh.chat.backToLatest}>↓ {zh.chat.backToLatest}</button></div>}
  </div>;
};

// ── 正文与历史图表兼容 ──

/** 研究块正文只渲染文字与引用；图表由所属 artifact 块单独交付。 */
const MessageBody: React.FC<{ content: string }> = ({ content }) =>
  <div className="fs-prose"><MessageMarkdown content={content} /></div>;

const MessageMarkdown: React.FC<{ content: string; tickerCandidates?: string[] }> = ({ content, tickerCandidates }) => {
  const evidence = React.useContext(MessageEvidenceContext);
  const tickers = useMemo(() => {
    const confirmed = tickerCandidates ?? evidence.tickers;
    const explicit = extractExplicitTickers(content);
    return [...new Set([...confirmed, ...explicit])];
  }, [content, tickerCandidates, evidence.tickers]);
  const tickerLinkPlugin = useMemo(() => createTickerLinkPlugin(tickers), [tickers]);
  const renderedContent = bindResearchCitations(normalizeMarkdown(content), evidence.sources);
  return <ReactMarkdown remarkPlugins={[remarkGfm, remarkFixCjkStrong, publicMarkdownText, tickerLinkPlugin]} components={{
    a: ({ href, children }) => {
      const ticker = tickerFromDashboardHref(href);
      return ticker ? <TickerLink ticker={ticker}>{children}</TickerLink> : <SourceLink href={href || ''} label={children} />;
    },
    table: ({ children }) => <div className={`${styles.tableWrap} scrollbar-hide`}><table>{children}</table></div>,
    td: ({ children, style }) => <td style={style} tabIndex={0} className="cursor-pointer hover:bg-t-hover">{children}</td>,
  }}>{renderedContent}</ReactMarkdown>;
};

const EMPTY_SMART_CHART_BLOCKS: ReturnType<typeof parseSmartChartBlocks> = [];

/** legacy-only：无 blocks 的历史消息保留正文标记解析与现场行情图。 */
const LegacyMessageWithChart: React.FC<{ content: string; isStreaming?: boolean; onRetry: () => void }> = ({ content, isStreaming, onRetry }) => {
  const [chartData, setChartData] = useState<Array<{
    ticker: string;
    chartType: ChartType;
    valueMode: 'close' | 'return';
    period: string;
  }>>([]);

  // FE-03b：流式中间态跳过全文图表正则解析（每 token 一次太贵），落定后一次解析
  const smartChartBlocks = useMemo(
    () => (isStreaming ? EMPTY_SMART_CHART_BLOCKS : parseSmartChartBlocks(content)),
    [content, isStreaming],
  );
  const evidence = React.useContext(MessageEvidenceContext);
  const tickerCandidates = useMemo(
    () => [...new Set([...evidence.tickers, ...extractExplicitTickers(content)])],
    [evidence.tickers, content],
  );

  useEffect(() => {
    if (isStreaming) return; // CHART 标记由收尾阶段注入，流式期间无需扫描
    const matches = parseChartMarkers(content);
    if (matches.length === 0) {
      setChartData([]);
      return;
    }
    const validChartTypes: ChartType[] = ['line', 'candlestick', 'pie', 'bar', 'tree', 'area', 'scatter', 'heatmap'];
    const seen = new Set<string>();
    const nextData: Array<{
      ticker: string;
      chartType: ChartType;
      valueMode: 'close' | 'return';
      period: string;
    }> = [];
    matches.forEach((match) => {
      const ticker = match.ticker;
      const chartTypeStr = match.chartType;
      const chartType = (validChartTypes.includes(chartTypeStr as ChartType) ? chartTypeStr : 'line') as ChartType;
      const key = `${ticker}-${chartType}-${match.valueMode}-${match.period}`;
      if (seen.has(key)) return;
      seen.add(key);
      nextData.push({
        ticker,
        chartType,
        valueMode: match.valueMode,
        period: match.period,
      });
    });
    setChartData(nextData);
  }, [content, isStreaming]);

  const textContent = getRenderableMessageContent(content, Boolean(isStreaming));

  return (
    <div className="fs-prose">
      <MessageMarkdown content={textContent} tickerCandidates={tickerCandidates} />
      {chartData.map((chart) => (
        <InlineChart
          key={`${chart.ticker}-${chart.chartType}-${chart.valueMode}-${chart.period}`}
          ticker={chart.ticker}
          chartType={chart.chartType}
          valueMode={chart.valueMode}
          period={chart.period}
        />
      ))}
      {smartChartBlocks.map((block, idx) => {
        const key = `smart-${idx}-${block.type}-${block.title}`;
        const realPriceRequest = resolveRealPriceChartRequest(block, tickerCandidates);
        if (realPriceRequest) {
          return (
            <InlineChart
              key={key}
              ticker={realPriceRequest.ticker}
              chartType={realPriceRequest.chartType}
              valueMode={realPriceRequest.valueMode}
            />
          );
        }
        if (isPriceLikeInlineBlock(block)) {
          return (
            <div key={key} className="my-4 rounded-lg border border-fin-border bg-fin-panel px-4">
              <EmptyState
                icon={ChartNoAxesCombined}
                message="行情图暂不可用：未识别到可查询的标的。"
                action={{ label: '重新生成', onClick: onRetry }}
              />
            </div>
          );
        }
        return <SmartChartRenderer key={key} block={block} />;
      })}
    </div>
  );
};

// ── SourceLink ──

const SourceLink: React.FC<{ href: string; label: React.ReactNode }> = ({ href, label }) => {
  const evidence = React.useContext(MessageEvidenceContext);
  const sourceIndex = evidence.sources.findIndex((source, index) => source.url === href
    || href === `#research-source-${encodeURIComponent(citationId(source, index))}`);
  const urlMeta = useMemo(() => {
    try {
      const url = new URL(href);
      return { domain: url.hostname.replace(/^www\./, '') };
    } catch {
      return { domain: '' };
    }
  }, [href]);

  const stringLabel = Array.isArray(label)
    ? label.map((node) => (typeof node === 'string' ? node : '')).join('')
    : typeof label === 'string'
      ? label
      : '';

  const displayText =
    stringLabel && stringLabel !== href
      ? stringLabel
      : urlMeta.domain || zh.chat.sourceLink;

  const isCitation = href.startsWith('#research-source-') || /^\[?(?:\d+|S[a-f0-9]+)\]?$/i.test(stringLabel.trim());
  const id = sourceIndex >= 0 ? citationId(evidence.sources[sourceIndex], sourceIndex) : '';
  const displayIndex = evidence.entries.find((entry) => entry.ids.includes(id))?.index ?? sourceIndex;
  if (sourceIndex >= 0 && isCitation) return <a href={href} className={styles.citation}
    title={publicResearchText(sourceTitleDisplayName(evidence.sources[sourceIndex].title, evidence.sources[sourceIndex].source || displayText))} aria-label={`查看引用 ${displayIndex + 1}`}
    onClick={(event) => {
      event.preventDefault();
      evidence.openSource?.(id);
    }}>{displayIndex + 1}</a>;

  if (sourceIndex >= 0) return <a href={href} target="_blank" rel="noopener noreferrer" className={styles.articleLink}>{label || displayText}</a>;

  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 px-2 py-1 rounded-full border border-fin-border/70 bg-fin-bg hover:border-fin-primary/80 hover:text-fin-primary transition text-fin-text no-underline"
      title={href}
    >
      {urlMeta.domain ? <Link2 size={14} /> : <ExternalLink size={14} />}
      <span className="truncate max-w-[160px]">{displayText}</span>
      {urlMeta.domain && (
        <span className="text-2xs text-fin-muted/70">({urlMeta.domain})</span>
      )}
    </a>
  );
};

// ── MessageActions ──

const MessageActions: React.FC<{
  message: Message;
  onRetry: () => void;
  onDelete: () => void;
}> = ({ message, onRetry, onDelete }) => {
  const { content, thinking, report } = message;
  const { toast } = useToast();
  const buildTraceMarkdown = () => {
    const lines: string[] = [];

    if (report) {
      lines.push(`# Report: ${report.title || report.ticker}`);
      lines.push(`Ticker: ${report.ticker}`);
      if (report.summary) {
        lines.push('');
        lines.push('## Summary');
        lines.push(report.summary);
      }
    }

    if (content) {
      lines.push('');
      lines.push('## Assistant Response');
      lines.push(content);
    }

    if (thinking && thinking.length > 0) {
      lines.push('');
      lines.push('## Reasoning Trace');
      thinking.forEach((step, idx) => {
        lines.push('');
        lines.push(`### ${idx + 1}. ${step.stage}`);
        if (step.message) lines.push(step.message);
        if (step.result) {
          lines.push('```json');
          lines.push(JSON.stringify(step.result, null, 2));
          lines.push('```');
        }
        if (step.timestamp) lines.push(`Time: ${new Date(step.timestamp).toLocaleString()}`);
      });
    }

    if (report?.citations?.length) {
      lines.push('');
      lines.push('## Sources');
      report.citations.forEach((citation) => {
        lines.push(`- [${citation.title || citation.source_id}](${citation.url}) (${citation.published_date || 'n/a'})`);
        if (citation.snippet) lines.push(`  - ${citation.snippet}`);
      });
    }

    return lines.filter((line) => line !== undefined).join('\n');
  };

  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await copyTextWithFeedback(
      content,
      (text) => navigator.clipboard.writeText(text),
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      (error) => {
        console.error('Copy failed', error);
        toast({ type: 'error', title: zh.chat.copyFailedTitle, message: zh.chat.copyFailedMessage });
      },
    );
  };

  const handleExport = () => {
    const payload = buildTraceMarkdown() || content;
    const blob = new Blob([payload], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = report?.report_id ? `trace_${report.report_id}.md` : 'message.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <AnswerFooter message={message} onExport={handleExport} onDelete={onDelete}>
      <button
        type="button"
        title={copied ? zh.chat.copied : zh.chat.copy}
        aria-label={copied ? zh.chat.copied : zh.chat.copyAnswer}
        onClick={handleCopy}
      >
        {copied ? <Check size={16} className="text-fin-success" /> : <Copy size={16} />}
      </button>
      <button type="button" title={MESSAGE_ACTION_LABELS.retry} aria-label={MESSAGE_ACTION_LABELS.retry} onClick={onRetry}>
        <RefreshCcw size={16} />
      </button>
    </AnswerFooter>
  );
};
