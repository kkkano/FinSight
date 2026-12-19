import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, RefreshCcw, Trash2, Download, ExternalLink, Link2, ChartNoAxesCombined, ShieldCheck, BookOpen, CircleAlert } from 'lucide-react';
import clsx from 'clsx';
import { InlineChart } from './InlineChart';
import {
  SmartChartRenderer,
  getRenderableMessageContent,
  isPriceLikeInlineBlock,
  parseSmartChartBlocks,
  resolveRealPriceChartRequest,
} from './SmartChart';
import { ActivityRows, TurnActivity } from './chat/TurnActivity';
import { ResearchArtifactView } from './chat/ResearchArtifactView';
import { ActionConfirmationCard } from './chat/ActionConfirmationCard';
import { answerForReview, researchFailureMessage, researchText } from '../store/researchStream';
import { ReasoningBlock } from './chat/ReasoningBlock';
import { ResearchReviewBlock } from "./chat/ResearchReview";
import { buildMessageTimeline } from './chat/messageTimeline';
import styles from './chat/ChatDesign.module.css';
import { ResearchDrawer } from './chat/ResearchDrawer';
import { sourceEntries } from './source/EvidenceSources.utils';
import { bindResearchCitations, citationId } from '../utils/researchCitations';
import { sourceDisplayName, sourceTitleDisplayName } from '../utils/sourceDisplayName';
import { EvidenceSources } from './source/EvidenceSources';
import { ReportView } from './report';
import { useStore } from '../store/useStore';
import type { ChartType, ThinkingStep, ReportIR, EvidenceItem, Message } from '../types/index';
import type { ResearchBlock } from '../types/runtime';
import { useToast } from './ui/Toast';
import {
  MESSAGE_ACTION_LABELS,
  copyTextWithFeedback,
  messageActionContainerClass,
} from './chatMessageActions';
import { useChatStream } from '../hooks/useChatStream';
import { zh } from '../locales/zh';
import { EmptyState } from './ui/EmptyState';
import { extractTickers } from '../utils/ticker';
import { parseChartMarkers } from '../utils/chartIntent';
import { createTickerLinkPlugin, tickerFromDashboardHref } from '../utils/tickerMarkdown';
import { TickerLink } from './common/TickerLink';
import { ReportArchiveLink } from './common/ReportArchiveLink';

// ── Shared sub-components ──

const MessageEvidenceContext = React.createContext<{ sources: EvidenceItem[]; entries: ReturnType<typeof sourceEntries>; openSource?: (id: string) => void }>({ sources: [], entries: [] });

const DataOriginTag: React.FC<{ data_origin?: string; fallback_used?: boolean; as_of?: string | null; tried_sources?: string[] }> = ({
  data_origin, fallback_used, as_of, tried_sources,
}) => {
  if (!data_origin && !fallback_used) return null;
  const sourceLabel = sourceDisplayName(data_origin || 'LLM');
  return (
    <div className="mt-2 text-[11px] text-fin-muted flex items-center gap-2">
      <span className={`px-2 py-0.5 rounded-full border ${fallback_used ? 'border-amber-400/70 bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-200' : 'border-fin-border/60 bg-fin-bg/60'}`}>
        {zh.chat.source}: {sourceLabel} {fallback_used ? `(${zh.chat.fallback})` : ''}
      </span>
      {as_of && <span className="px-2 py-0.5 rounded-full border border-fin-border/60 bg-fin-bg/60">{zh.chat.asOf}: {as_of}</span>}
      {tried_sources && tried_sources.length > 0 && (
        <span className="text-2xs text-fin-muted/70">{zh.chat.triedSources}: {tried_sources.map(sourceDisplayName).join(' → ')}</span>
      )}
    </div>
  );
};

type MessagePayload = Message;

function MessageBlocks({ msg, onRetry, onRevise, onSupplement }: {
  msg: MessagePayload;
  onRetry: () => void;
  onRevise: (reviewId: string) => void;
  onSupplement: () => void;
}) {
  const showProviderReasoning = useStore((state) => state.showProviderReasoning);
  const isChatLoading = useStore((state) => state.isChatLoading);
  const blocks = (msg.blocks ?? []).filter((block) => block.kind !== 'reasoning' || block.reasoning_kind !== 'provider_raw' || showProviderReasoning);
  const reviews = blocks.filter((block) => block.kind === 'review');
  const supersededReviews = new Set(reviews.map((block) => block.review.supersedes_review_id).filter(Boolean));
  const revisions = blocks.filter((block): block is Extract<ResearchBlock, { kind: 'text' }> => block.kind === 'text' && Boolean(block.revision_of?.length));
  const supersededText = new Set(revisions.flatMap((block) => block.revision_of ?? []));
  const revisionRequest = msg.reviewRevision ?? msg.requestSnapshot?.reviewRevision;
  // 仅正式深度研报、显式修订及运行中的核查展示折叠核查条；普通对话（含历史记录）保持清爽正文。
  const showReviewBlocks = Boolean(
    msg.report
    || msg.requestSnapshot?.outputMode === 'investment_report'
    || revisionRequest
    || (!msg.requestSnapshot && msg.runId && reviews.some((block) => block.review.answer_sha256))
    || revisions.length > 0
    || reviews.some((block) => block.review.status === 'running'),
  );
  const textMatches = researchText(blocks) === msg.content;
  const [drawer, setDrawer] = useState<'process' | 'sources' | 'review' | null>(null);
  const [sourceId, setSourceId] = useState<string>();
  const [original, setOriginal] = useState(false);
  const sources = msg.evidence_pool ?? [];
  const entries = useMemo(() => sourceEntries(msg.evidence_pool ?? []), [msg.evidence_pool]);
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
  const canSupplement = msg.runId && msg.content && msg.answerStatus === 'partial' && msg.missingSources
    && review?.status !== 'unavailable' && !msg.error;
  const reviewLabel = activeReview?.status === 'running' ? '核查中' : activeReview?.status === 'unavailable' ? '继续核查'
    : passed ? '已核查' : reviewCount ? `${reviewCount} 项待核对` : '查看核查';
  const expanded = drawer === 'process';
  const timeline = buildMessageTimeline(blocks.filter((block) => block.kind !== 'review'), msg.thinking ?? [], Boolean(msg.isLoading));
  const hasProgress = blocks.some((block) => (block.kind === 'reasoning' && block.content.trim())
    || (block.kind === 'text' && block.content_phase === 'progress' && block.content.trim()));
  const lastSeq = timeline.at(-1)?.seq;
  const isProcessItem = (item: typeof timeline[number]) => item.kind === 'activity'
    || item.block.kind === 'reasoning' || (item.block.kind === 'text' && item.block.content_phase === 'progress');
  const renderItem = (item: typeof timeline[number]) => {
    if (item.kind === 'activity') return expanded ? <ActivityRows key={`activity:${item.rows[0].id}`} rows={item.rows} /> : null;
    const block = item.block;
    if (block.kind === 'text') {
      if (block.content_phase === 'progress') return expanded && block.content.trim()
        ? <div key={block.id} data-block-id={block.id} data-testid="research-progress" className={styles.progressText} aria-label="过程说明">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <SourceLink href={href || ''} label={children} /> }}>
            {bindResearchCitations(block.content, msg.evidence_pool ?? [])}
          </ReactMarkdown>
        </div> : null;
      if (supersededText.has(block.id)) return null;
      if (original && block.revision_of?.length) {
        return <MessageBody key={block.id} content={answerForReview(blocks, block.review_id ?? '', msg.content)} />;
      }
      return textMatches && !showReportCard ? <div key={block.id} data-block-id={block.id}><MessageBody content={block.content} /></div> : null;
    }
    if (block.kind === 'artifact') return <ResearchArtifactView key={block.id} artifact={block.artifact} sources={msg.evidence_pool} />;
    if (block.kind === 'action') return <ActionConfirmationCard key={block.id} action={block.action} runId={msg.runId} />;
    if (block.kind === 'review') return null;
    return <ReasoningBlock key={block.id} block={block} live={Boolean(msg.isLoading && item.seq === lastSeq)} />;
  };
  // 原生报告已包含正文、产物和核查块，历史报告仍用完整报告视图。
  const showReportCard = Boolean(msg.report && (!textMatches || !blocks.some((block) => block.kind === 'text')));
  return <MessageEvidenceContext.Provider value={{ sources, entries, openSource }}>
    {revisionRequest && <a className={styles.articleLink}
      href={`#message-${revisionRequest.source_message_id}`}>{zh.chat.review.originalAnswer}</a>}
    <div className={styles.researchBar}>
      <TurnActivity thinking={msg.thinking} isLoading={msg.isLoading} startedAt={msg.timestamp} error={msg.error} runStatus={msg.runStatus}
        summaryOnly expanded={expanded} onExpandedChange={(value) => setDrawer(value ? 'process' : null)} hasProgress={hasProgress} />
      <div className={styles.researchTools}>
        {sourceCount > 0 && <button type="button" onClick={() => openSource()}><BookOpen size={14} />资料 {sourceCount}</button>}
        {activeReview && <button type="button" onClick={() => setDrawer('review')} data-review-id={activeReview.review_id}
          className={passed ? 'text-t-success' : styles.pendingReview}>
          {passed ? <ShieldCheck size={14} /> : <CircleAlert size={14} />}{reviewLabel}
        </button>}
      </div>
    </div>
    {revisions.length > 0 && <div className={styles.sourceFilters} role="group" aria-label="回答版本">
      <button type="button" onClick={() => setOriginal(false)} aria-pressed={!original}>修订版</button>
      <button type="button" onClick={() => setOriginal(true)} aria-pressed={original}>修订前的回答</button>
    </div>}
    {timeline.filter((item) => !isProcessItem(item)).map(renderItem)}
    {showReportCard && msg.report ? <ReportView report={msg.report} />
      : !textMatches && msg.content && msg.content !== msg.error ? Array.isArray(msg.blocks)
        ? <MessageBody content={msg.content} />
        : <LegacyMessageWithChart content={msg.content} isStreaming={Boolean(msg.isLoading)} onRetry={onRetry} /> : null}
    {msg.report && <ReportArchiveLink reportId={msg.report.report_id} />}
    {canSupplement && <button type="button" className={styles.supplement} onClick={onSupplement} disabled={isChatLoading}>
      <RefreshCcw size={13} />补取缺失资料
    </button>}
    {drawer && <ResearchDrawer title={drawer === 'process' ? '研究过程' : drawer === 'sources' ? '参考资料' : '核查详情'}
      onClose={() => setDrawer(null)}>
      {drawer === 'process' && <div className={styles.process}>
        {timeline.filter(isProcessItem).map(renderItem)}
        {!timeline.some(isProcessItem) && <p role="status">{msg.isLoading ? zh.chat.processingQuestion : zh.chat.noProcessRecords}</p>}
      </div>}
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
  onSupplement: () => void;
  actionsInline?: boolean;
}> = ({ msg, onRetry, onDelete, onRevise, onSupplement, actionsInline }) => (
  <>
    <MessageBlocks msg={msg} onRetry={onRetry} onRevise={onRevise} onSupplement={onSupplement} />
    {msg.error && <div className="mt-3 border-l-2 border-fin-danger/50 pl-3 text-sm text-fin-danger">
      <p role="alert">{researchFailureMessage({ error_code: [...(msg.thinking ?? [])].reverse().find((step) => step.result?.error_code)?.result?.error_code || msg.error })}</p>
      <details className="mt-1 text-xs text-t-text3"><summary>诊断详情</summary><pre className="whitespace-pre-wrap break-words">{[msg.error,
        ...[...(msg.thinking ?? [])].reverse().filter((step) => step.stage === 'error').slice(0,1).flatMap((step) =>
          [step.result?.error_code,step.result?.reason,step.result?.failure_detail].filter((value) => typeof value === 'string'))].join('\n')}</pre></details>
    </div>}
    <DataOriginTag
      data_origin={msg.data_origin}
      fallback_used={msg.fallback_used}
      as_of={msg.as_of}
      tried_sources={msg.tried_sources}
    />
    {!msg.isLoading && msg.id !== 'welcome' && <MessageActions
      messageId={msg.id}
      content={msg.content}
      thinking={msg.thinking}
      report={msg.report}
      onRetry={onRetry}
      onDelete={onDelete}
      inline={actionsInline}
    />}
  </>
);

const areMessagePropsEqual = (prev: { msg: MessagePayload }, next: { msg: MessagePayload }): boolean => prev.msg === next.msg;

const FlatMessageImpl: React.FC<{
  msg: MessagePayload;
  onRetry: () => void;
  onDelete: () => void;
  onRevise: (reviewId: string) => void;
  onSupplement: () => void;
}> = ({ msg, onRetry, onDelete, onRevise, onSupplement }) => {
  const isUser = msg.role === 'user';
  if (isUser) {
    // TERMINAL：用户消息 = 右对齐轻色块，无头像
    return (
      <div className={`chat-message group/msg ${styles.message}`}>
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
        <img src="/logo.svg?v=8672cb27dc15" alt="" aria-hidden="true" className="h-11 w-11 rounded-2xl shadow-sm" />
        <h2 className="text-[20px] font-semibold tracking-tight text-t-text">今天想研究什么？</h2>
      </section>
    );
  }
  // 助手回答采用无框阅读流，过程与产物保留在所属消息中。
  return (
    <div id={`message-${msg.id}`} className={`chat-message group/msg ${styles.message} ${msg.report || msg.blocks?.some((block) => block.kind === 'artifact') ? styles.messageWide : ''}`}>
      <div>
        <div className="relative">
          <div className={styles.answer}>
            <AssistantContent msg={msg} onRetry={onRetry} onDelete={onDelete} onRevise={onRevise} onSupplement={onSupplement} actionsInline />
          </div>
        </div>
      </div>
    </div>
  );
};

// ── Main ChatList ──

export const FlatMessage = React.memo(FlatMessageImpl, areMessagePropsEqual);

export const ChatList: React.FC = () => {
  const messages = useStore((state) => state.messages);
  const visibleMessages = messages.some((message) => message.role === 'user') ? messages.filter((message) => message.id !== 'welcome') : messages;
  const sessionId = useStore((state) => state.sessionId);
  const removeMessage = useStore((state) => state.removeMessage);
  const chatStream = useChatStream(sessionId);
  const containerRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const handleScroll = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    setShowJump(!pinned.current);
  }, []);
  useEffect(() => {
    if (pinned.current && containerRef.current) containerRef.current.scrollTo({ top: containerRef.current.scrollHeight });
  }, [messages]);
  useEffect(() => { pinned.current = true; setShowJump(false); }, [sessionId]);
  return <div id="chat-scroll-container" ref={containerRef} onScroll={handleScroll} className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-8 sm:px-6">
    {visibleMessages.map((msg) => <FlatMessage key={msg.id} msg={msg}
      onRetry={() => void chatStream.retry(msg.id)} onDelete={() => removeMessage(msg.id)}
      onSupplement={() => void chatStream.supplement(msg.id)}
      onRevise={(reviewId) => void chatStream.revise(msg.id, reviewId)} />)}
    {showJump && <div className={styles.jumpWrap}><button type="button" className={styles.jumpButton}
      onClick={() => { pinned.current = true; setShowJump(false); containerRef.current?.scrollTo({ top: containerRef.current.scrollHeight, behavior: 'smooth' }); }}
      aria-label={zh.chat.backToLatest}>↓ {zh.chat.backToLatest}</button></div>}
  </div>;
};

// ── 正文与历史图表兼容 ──

/** 研究块正文只渲染文字与引用；图表由所属 artifact 块单独交付。 */
const MessageBody: React.FC<{ content: string }> = ({ content }) =>
  <div className="fs-prose"><MessageMarkdown content={content} /></div>;

const MessageMarkdown: React.FC<{ content: string; tickerCandidates?: string[] }> = ({ content, tickerCandidates }) => {
  const evidence = React.useContext(MessageEvidenceContext);
  const tickers = useMemo(() => tickerCandidates ?? extractTickers(content), [content, tickerCandidates]);
  const tickerLinkPlugin = useMemo(() => createTickerLinkPlugin(tickers), [tickers]);
  const renderedContent = bindResearchCitations(content, evidence.sources);
  return <ReactMarkdown remarkPlugins={[remarkGfm, tickerLinkPlugin]} components={{
    a: ({ href, children }) => {
      const ticker = tickerFromDashboardHref(href);
      return ticker ? <TickerLink ticker={ticker}>{children}</TickerLink> : <SourceLink href={href || ''} label={children} />;
    },
    table: ({ children }) => <div className={`${styles.tableWrap} scrollbar-hide`}><table>{children}</table></div>,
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
  const tickerCandidates = useMemo(() => extractTickers(content), [content]);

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
    title={sourceTitleDisplayName(evidence.sources[sourceIndex].title, evidence.sources[sourceIndex].source || displayText)} aria-label={`查看引用 ${displayIndex + 1}`}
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
  messageId: string;
  content: string;
  thinking?: ThinkingStep[];
  report?: ReportIR;
  onRetry: () => void;
  onDelete: () => void;
  inline?: boolean;
}> = ({ content, thinking, report, onRetry, onDelete, inline }) => {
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

  const btnClass = styles.composerAction;

  return (
    <div className={messageActionContainerClass(Boolean(inline))}>
      <button
        className={clsx(btnClass, copied && 'text-fin-success')}
        title={copied ? zh.chat.copied : zh.chat.copy}
        aria-label={copied ? zh.chat.copied : zh.chat.copyAnswer}
        onClick={handleCopy}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
        <span>{copied ? zh.chat.copied : zh.chat.copy}</span>
      </button>
      <button className={btnClass} title={MESSAGE_ACTION_LABELS.retry} aria-label={MESSAGE_ACTION_LABELS.retry} onClick={onRetry}>
        <RefreshCcw size={14} />
        <span>{MESSAGE_ACTION_LABELS.retry}</span>
      </button>
      <button className={btnClass} title={zh.chat.export} aria-label={MESSAGE_ACTION_LABELS.export} onClick={handleExport}>
        <Download size={14} />
        <span>{zh.chat.export}</span>
      </button>
      <button className={btnClass} title={zh.chat.delete} aria-label={MESSAGE_ACTION_LABELS.delete} onClick={onDelete}>
        <Trash2 size={14} />
        <span>{zh.chat.delete}</span>
      </button>
    </div>
  );
};
