import React, { useEffect, useMemo, useState } from 'react';
import type {
  EvidenceLedger,
  EvidenceItem,
  QueryCoverage,
  ReportIR,
} from '../../types/index';
import type { ResearchArtifact, ResearchReview } from '../../types/runtime';
import { AlertTriangle, Download, Link2Off, Maximize2, Share2, Star, X } from 'lucide-react';
import { apiClient } from '../../api/client';
import { useWatchlist } from '../../hooks/useWatchlist';
import {
  normalizeAnchor,
  buildSourceSummary,
  buildEvidenceBadges,
  extractMetrics,
  extractReportHints,
  normalizeReportErrors,
} from './ReportUtils';
import { ReportHeader } from './ReportHeader';
import { ReportEvidencePoolSection } from './ReportAgentCard';
import { SynthesisReportBlock } from './ReportCharts';
import { EvidenceLedgerPanel } from './EvidenceLedgerPanel';
import { ReportCockpit } from './ReportCockpit';
import { FactCheckCard } from './FactCheckCard';
import { ResearchArtifactView } from '../chat/ResearchArtifactView';
import { useToast } from '../ui';

export interface ReportViewProps {
  report: ReportIR;
  readOnly?: boolean;
}

const readObject = (value: unknown): Record<string, any> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, any>;
};

const firstObject = <T,>(...values: unknown[]): T | null => {
  for (const value of values) {
    if (readObject(value)) return value as T;
  }
  return null;
};

const readReportArtifacts = (report: ReportIR): Record<string, any> => {
  const direct = readObject(report.artifacts);
  if (direct) return direct;

  const meta = readObject(report.meta);
  const metaArtifacts = readObject(meta?.artifacts);
  if (metaArtifacts) return metaArtifacts;

  const dataContext = readObject(meta?.data_context);
  const contextArtifacts = readObject(dataContext?.artifacts);
  if (contextArtifacts) return contextArtifacts;

  return {};
};

const readVisualArtifacts = (report: ReportIR): ResearchArtifact[] => {
  const meta = readObject(report.meta);
  const rawList = Array.isArray((report as any).artifacts)
    ? (report as any).artifacts
    : Array.isArray(meta?.artifacts)
      ? meta.artifacts
      : [];
  return rawList.filter(
    (item: unknown): item is ResearchArtifact =>
      Boolean(item)
      && typeof item === 'object'
      && ((item as any).kind === 'chart' || (item as any).kind === 'table')
      && typeof (item as any).artifact_id === 'string'
      && typeof (item as any).title === 'string',
  );
};

const readSynthesisReport = (report: ReportIR): string => {
  const direct = String((report as any).synthesis_report || '').trim();
  if (direct) return direct;
  return (report.sections || [])
    .flatMap((sec) => (sec.contents || []).map((item) => (typeof item?.content === 'string' ? item.content.trim() : '')))
    .filter(Boolean)
    .join('\n\n');
};

const formatCoverageTarget = (target: string | Record<string, unknown>): string => {
  if (typeof target === 'string') return target;
  const candidate =
    target.target ||
    target.question ||
    target.query ||
    target.label ||
    target.name ||
    target.id ||
    '未命名目标';
  return String(candidate);
};

const REVIEW_STATUS_LABELS: Record<string, string> = {
  pass: '核查通过',
  revise: '建议修订',
  insufficient: '资料不足',
  unavailable: '核查未完成',
  completed: '已完成',
  failed: '核查失败',
  running: '核查中',
};

const formatReviewOutcome = (item: ResearchReview): string => {
  const key = item.status === 'completed' ? item.verdict : item.status;
  return (key && REVIEW_STATUS_LABELS[key]) || key || '已记录';
};

export const ReportView: React.FC<ReportViewProps> = ({ report, readOnly = false }) => {
  const { watchlist, addWatchItemApi, removeWatchItemApi } = useWatchlist({ enabled: !readOnly });
  const { toast } = useToast();

  /* ---------------------------------------------------------------- */
  /*  State                                                            */
  /* ---------------------------------------------------------------- */

  const [expandedSections, setExpandedSections] = useState<Record<string | number, boolean>>({
    ...(report.sections ?? []).reduce((acc, sec) => ({ ...acc, [sec.order]: true }), {}),
    synthesis: true,
  });
  const [activeCitation, setActiveCitation] = useState<string | null>(null);
  const [actionState, setActionState] = useState({
    watchlist: false,
    share: false,
  });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [showOriginalDraft, setShowOriginalDraft] = useState(false);

  /* ---------------------------------------------------------------- */
  /*  Derived / memoized values                                        */
  /* ---------------------------------------------------------------- */

  const anchorPrefix = useMemo(() => normalizeAnchor(report.report_id || report.ticker || 'report'), [report.report_id, report.ticker]);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  // P0-4: 显示完整时间，让用户知道数据时效（避免拿过时数据决策）
  const formattedDate = useMemo(() => {
    const date = new Date(report.generated_at);
    if (Number.isNaN(date.getTime())) return report.generated_at;
    return `基于 ${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())} 数据生成`;
  }, [report.generated_at]);
  // P0-4: 紧凑场景用的短格式 "2026-05-29 14:32"（cockpit 单行 metadata）
  const formattedDateShort = useMemo(() => {
    const date = new Date(report.generated_at);
    if (Number.isNaN(date.getTime())) return report.generated_at;
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }, [report.generated_at]);
  const sections = useMemo(() => report.sections ?? [], [report.sections]);
  const metricItems = useMemo(() => extractMetrics(sections), [sections]);
  const sourceSummary = useMemo(() => buildSourceSummary(report.citations), [report.citations]);
  const evidenceBadges = useMemo(() => buildEvidenceBadges(report.citations || []), [report.citations]);
  const reportHints = useMemo(() => extractReportHints(report), [report]);
  const synthesisText = useMemo(() => readSynthesisReport(report), [report]);
  const visualArtifacts = useMemo(() => readVisualArtifacts(report), [report]);
  const artifactSources = useMemo<EvidenceItem[]>(
    () => (report.citations || []).map((citation) => ({
      title: citation.title,
      url: citation.url,
      snippet: citation.snippet,
      published_date: citation.published_date,
      source: citation.title,
      source_id: citation.source_id,
      source_id_original: (citation as any).source_id_original,
    } as EvidenceItem)),
    [report.citations],
  );
  const replayMeta = useMemo(() => {
    if (readOnly) return { reviews: [] as ResearchReview[], revision: null as { original?: string; content?: string; review_id?: string } | null };
    const meta = readObject(report.meta);
    const reviews = Array.isArray(meta?.reviews) ? (meta.reviews as ResearchReview[]) : [];
    const revision = readObject(meta?.report_revision) as { original?: string; content?: string; review_id?: string } | null;
    return { reviews, revision };
  }, [readOnly, report.meta]);
  const researchArtifacts = useMemo(() => {
    const artifacts = readReportArtifacts(report);
    const meta = readObject(report.meta);
    const dataContext = readObject(meta?.data_context);
    const reportHintsObject = readObject(report.report_hints);

    return {
      evidenceLedger: firstObject<EvidenceLedger>(
        report.evidence_ledger,
        artifacts.evidence_ledger,
        meta?.evidence_ledger,
        dataContext?.evidence_ledger,
      ),
      queryCoverage: firstObject<QueryCoverage>(
        report.query_coverage,
        artifacts.query_coverage,
        reportHintsObject?.query_coverage,
        meta?.query_coverage,
        dataContext?.query_coverage,
      ),
    };
  }, [report]);

  const unansweredTargets = useMemo(
    () => researchArtifacts.queryCoverage?.unanswered_targets || [],
    [researchArtifacts.queryCoverage],
  );
  const hasResearchArtifacts = Boolean(researchArtifacts.evidenceLedger);
  const watchlisted = useMemo(
    () => watchlist.some((item) => item.symbol.toUpperCase() === report.ticker?.toUpperCase()),
    [report.ticker, watchlist],
  );

  const { classifiedErrors, warningText, shouldShowWarning, formattedErrors } = useMemo(
    () => normalizeReportErrors(report),
    [report],
  );

  /* ---------------------------------------------------------------- */
  /*  Warning node                                                     */
  /* ---------------------------------------------------------------- */

  const warningNode = shouldShowWarning ? (
    <div className="rounded-lg border border-amber-200 bg-amber-50/80 text-amber-700 px-4 py-3 text-xs dark:border-amber-800/60 dark:bg-amber-900/20 dark:text-amber-200">
      <div className="font-semibold">⚠️ 报告提示</div>
      {warningText && <div className="mt-1">{warningText}</div>}
      {formattedErrors.length > 0 && (
        <ul className="mt-2 list-disc list-inside space-y-1">
          {classifiedErrors.map((err, idx) => (
            <li key={`${err.text}-${idx}`} className="flex items-start gap-2">
              <span className={`px-1.5 py-0.5 rounded-full text-2xs ${err.tone}`}>{err.label}</span>
              <span className="flex-1">{err.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  ) : null;

  const queryCoverageWarningNode = unansweredTargets.length > 0 ? (
    <div className="rounded-lg border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-900/20 dark:text-amber-200">
      <div className="flex items-center gap-2 font-semibold">
        <AlertTriangle size={14} />
        查询覆盖缺口
        <span className="ml-auto font-normal tabular-nums">待补充 {unansweredTargets.length} 项</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {unansweredTargets.slice(0, 6).map((target, index) => (
          <span
            key={`${formatCoverageTarget(target)}-${index}`}
            className="rounded border border-amber-200/80 bg-white/70 px-2 py-0.5 text-2xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-100"
          >
            {formatCoverageTarget(target)}
          </span>
        ))}
        {unansweredTargets.length > 6 && (
          <span className="px-2 py-0.5 text-2xs text-amber-700 dark:text-amber-200">
            +{unansweredTargets.length - 6}
          </span>
        )}
      </div>
    </div>
  ) : null;

  const visualArtifactsNode = visualArtifacts.length > 0 ? (
    <div className="space-y-4">
      {visualArtifacts.map((artifact) => (
        <ResearchArtifactView key={artifact.artifact_id} artifact={artifact} sources={artifactSources} />
      ))}
    </div>
  ) : null;

  const reviewHistoryNode = !readOnly && (replayMeta.reviews.length > 0 || replayMeta.revision) ? (
    <div className="rounded-xl border border-fin-border bg-fin-bg-secondary/60 px-4 py-3 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-fin-text">
          独立核查记录 · 共 {replayMeta.reviews.length} 轮
          {replayMeta.revision ? '（已按核查意见完成修订）' : ''}
        </span>
        {replayMeta.revision?.original && (
          <button
            type="button"
            onClick={() => setShowOriginalDraft((prev) => !prev)}
            className="text-fin-primary hover:underline font-medium"
          >
            {showOriginalDraft ? '收起修订前初稿' : '查看修订前初稿'}
          </button>
        )}
      </div>
      {replayMeta.reviews.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px] text-fin-text-secondary">
          {replayMeta.reviews.map((item, idx) => (
            <span key={item.review_id || idx} className="rounded-md border border-fin-border bg-fin-card px-2 py-0.5">
              第 {idx + 1} 轮：{formatReviewOutcome(item)}
              {Array.isArray(item.findings) && item.findings.length > 0 ? ` · ${item.findings.length} 项意见` : ''}
            </span>
          ))}
        </div>
      )}
      {showOriginalDraft && replayMeta.revision?.original && (
        <div className="mt-2 rounded-lg border border-fin-border bg-fin-card p-3 whitespace-pre-wrap text-fin-text-secondary max-h-80 overflow-auto">
          {replayMeta.revision.original}
        </div>
      )}
    </div>
  ) : null;

  /* ---------------------------------------------------------------- */
  /*  Effects                                                          */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    if (readOnly) return undefined;

    setActiveCitation(null);
  }, [readOnly, report.report_id]);

  useEffect(() => {
    if (isFullscreen) {
      setExpandedSections((prev) => ({ ...prev, synthesis: true }));
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') setIsFullscreen(false);
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
    return undefined;
  }, [isFullscreen]);

  /* ---------------------------------------------------------------- */
  /*  Handlers                                                         */
  /* ---------------------------------------------------------------- */

  const handleJumpToCitation = (ref: string) => {
    setActiveCitation(ref);
    const target = document.getElementById(`${anchorPrefix}-citation-${ref}`);
    if (target) {
      target.closest('details')?.setAttribute('open', '');
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleWatchlist = async () => {
    if (actionState.watchlist) return;
    setActionState((prev) => ({ ...prev, watchlist: true }));
    try {
      if (watchlisted) {
        await removeWatchItemApi(report.ticker);
        toast({ type: 'info', title: '已移除自选' });
      } else {
        await addWatchItemApi(report.ticker);
        toast({ type: 'success', title: '已加入自选' });
      }
    } catch {
      toast({ type: 'error', title: '自选更新失败' });
    } finally {
      setActionState((prev) => ({ ...prev, watchlist: false }));
    }
  };

  const handleShare = async () => {
    if (actionState.share) return;
    setActionState((prev) => ({ ...prev, share: true }));
    try {
      const response = shareUrl
        ? { share_url: shareUrl }
        : await apiClient.createReportShare(report.report_id);
      const absoluteUrl = new URL(response.share_url, window.location.origin).toString();
      await navigator.clipboard.writeText(absoluteUrl);
      setShareUrl(absoluteUrl);
      toast({ type: 'success', title: '分享链接已复制' });
    } catch {
      toast({ type: 'error', title: '分享链接创建或复制失败' });
    } finally {
      setActionState((prev) => ({ ...prev, share: false }));
    }
  };

  const handleRevokeShare = async () => {
    if (actionState.share) return;
    setActionState((prev) => ({ ...prev, share: true }));
    try {
      await apiClient.revokeReportShare(report.report_id);
      setShareUrl(null);
      toast({ type: 'info', title: '分享链接已撤销' });
    } catch {
      toast({ type: 'error', title: '撤销分享失败' });
    } finally {
      setActionState((prev) => ({ ...prev, share: false }));
    }
  };

  const handleExportMarkdown = () => {
    const lines = [
      `# ${report.title || `${report.ticker} 深度研究报告`}`,
      '',
      `- 标的：${report.ticker}${report.company_name ? ` (${report.company_name})` : ''}`,
      `- 生成时间：${formattedDateShort}`,
      '',
      report.summary ? `## 核心摘要\n\n${report.summary}\n` : '',
      synthesisText || '',
    ].filter(Boolean);
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${(report.ticker || 'report').replace(/[^a-zA-Z0-9._-]/g, '_')}_${report.report_id}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast({ type: 'success', title: '已导出 Markdown 报告' });
  };

  const toggleSynthesis = () => {
    setExpandedSections((prev) => ({ ...prev, synthesis: !prev.synthesis }));
  };

  const expandSynthesis = () => {
    setExpandedSections((prev) => ({ ...prev, synthesis: true }));
  };

  const collapseSynthesis = () => {
    setExpandedSections((prev) => ({ ...prev, synthesis: false }));
  };

  /* ---------------------------------------------------------------- */
  /*  Fullscreen mode render                                           */
  /* ---------------------------------------------------------------- */

  if (isFullscreen) {
    return (
      <div className="fixed inset-0 z-50 bg-t-bg overflow-auto">
        <button
          onClick={() => setIsFullscreen(false)}
          className="fixed top-4 right-4 z-[60] inline-flex items-center gap-1.5 px-3 py-1.5 bg-t-surface border border-t-border text-t-text2 rounded-full hover:bg-t-hover hover:text-t-text shadow-md transition-colors text-xs font-medium"
          title="退出全屏"
        >
          <X size={16} />
          退出全屏
        </button>
        <div className="p-8 max-w-5xl mx-auto">
          <div className="space-y-6">
            <ReportHeader
              report={report}
              formattedDate={formattedDate}
              evidenceBadges={evidenceBadges}
              sourceSummary={sourceSummary}
              reportHints={reportHints}
              warningNode={warningNode}
              fullscreen
            />

            {queryCoverageWarningNode}

            <div className="space-y-4">
              <SynthesisReportBlock
                synthesisReport={synthesisText}
                isExpanded={expandedSections['synthesis'] ?? false}
                onToggle={toggleSynthesis}
                onExpand={expandSynthesis}
                onCollapse={collapseSynthesis}
              />

              {visualArtifactsNode}
              {reviewHistoryNode}

              {report.fact_check && <FactCheckCard factCheck={report.fact_check} />}

              {hasResearchArtifacts && (
                <div className="space-y-3">
                  <EvidenceLedgerPanel ledger={researchArtifacts.evidenceLedger} />
                </div>
              )}

              <ReportEvidencePoolSection
                citations={report.citations}
                sourceSummary={sourceSummary}
                anchorPrefix={anchorPrefix}
                activeCitation={activeCitation}
                onSelectCitation={setActiveCitation}
                onJumpToCitation={handleJumpToCitation}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  /* ---------------------------------------------------------------- */
  /*  Normal (card) mode render                                        */
  /* ---------------------------------------------------------------- */

  return (
    <div className="bg-fin-panel rounded-2xl shadow-[0_10px_30px_-18px_rgba(15,23,42,0.45)] border border-fin-border overflow-hidden max-w-[var(--t-artifact-max,900px)] mx-auto my-4 relative">
      {/* ===== 方案A 紧凑指挥台主体 ===== */}
      <div className="p-6">
        <ReportCockpit
          readOnly={readOnly}
          report={report}
          formattedDate={formattedDateShort}
          evidenceBadges={evidenceBadges}
          metricItems={metricItems}
        />

        {queryCoverageWarningNode && <div className="mt-4">{queryCoverageWarningNode}</div>}
        {warningNode && <div className="mt-4">{warningNode}</div>}

        {/* 深入区：研究产物 / 完整证据账本（Agent 分析详情已并入核心观点去重） */}
        <div className="mt-6 space-y-4">
          {visualArtifactsNode}
          {reviewHistoryNode}
          {report.fact_check && <FactCheckCard factCheck={report.fact_check} />}

          {hasResearchArtifacts && (
            <div className="space-y-3">
              <EvidenceLedgerPanel ledger={researchArtifacts.evidenceLedger} />
            </div>
          )}

          <ReportEvidencePoolSection
            citations={report.citations}
            sourceSummary={sourceSummary}
            anchorPrefix={anchorPrefix}
            activeCitation={activeCitation}
            onSelectCitation={setActiveCitation}
            onJumpToCitation={handleJumpToCitation}
          />
        </div>
      </div>

      {/* Footer */}
      {!readOnly && (
        <div className="px-6 py-4 bg-fin-bg-secondary border-t border-fin-border flex flex-wrap items-center justify-between gap-3 text-[11px] text-fin-muted">
          <span>FinSight 深度研究引擎 · 数据与引用来源见正文及证据池</span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleWatchlist}
              disabled={actionState.watchlist}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-fin-border bg-fin-card text-fin-text-secondary text-[11px] hover:border-fin-primary hover:text-fin-primary transition disabled:opacity-60"
            >
              <Star size={12} className={watchlisted ? 'fill-current text-t-warning' : ''} />
              {watchlisted ? '移出自选' : '加入自选'}
            </button>
            <button
              type="button"
              onClick={handleExportMarkdown}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-fin-border bg-fin-card text-fin-text-secondary text-[11px] hover:border-fin-primary hover:text-fin-primary transition"
            >
              <Download size={12} />
              导出 Markdown
            </button>
            <button
              type="button"
              onClick={handleShare}
              disabled={actionState.share}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-fin-primary/30 bg-fin-primary/10 text-fin-primary text-[11px] hover:opacity-90 transition disabled:opacity-60"
            >
              <Share2 size={12} />
              {actionState.share ? '处理中…' : shareUrl ? '复制分享链接' : '分享链接'}
            </button>
            {shareUrl && (
              <button
                type="button"
                onClick={handleRevokeShare}
                disabled={actionState.share}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-fin-danger/30 bg-fin-danger/10 text-fin-danger text-[11px] hover:opacity-90 transition disabled:opacity-60"
              >
                <Link2Off size={12} />
                撤销分享
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsFullscreen(true)}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-fin-border bg-fin-card text-fin-text-secondary text-[11px] hover:border-fin-primary hover:text-fin-primary transition"
              title="全屏查看报告"
            >
              <Maximize2 size={12} />
              全屏阅读
            </button>
            <span className="text-2xs text-fin-muted">ID: {report.report_id}</span>
          </div>
        </div>
      )}
    </div>
  );
};
