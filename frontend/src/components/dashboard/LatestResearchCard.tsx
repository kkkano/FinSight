import { Link } from 'react-router-dom';
import { ArrowUpRight, FileText, MessageSquare, RefreshCw, Target } from 'lucide-react';
import { useChatHandoff } from '../../hooks/useChatHandoff';
import { useResearchResults } from '../../hooks/useResearchLibrary';
import { useStore } from '../../store/useStore';
import type { ResearchReference } from '../../types/chatHandoff';
import { hitLink, plainPreview, hitReference, researchLink, updateQuestion } from '../../utils/researchLinks';
import { PredictionAction } from '../research/PredictionAction';
import { PERSONAL_OUTCOME_LABELS } from '../right-panel/personalTrackRecord';
import { getEffectivePredictionStatus } from '../../utils/predictionPresentation';

const entryTypes = {
  message: { icon: MessageSquare, color: 'bg-t-accent/10 text-t-accent', label: '对话', action: '查看原回答' },
  report: { icon: FileText, color: 'bg-[var(--t-teal-soft)] text-[var(--t-teal)]', label: '报告', action: '阅读报告' },
  prediction: { icon: Target, color: 'bg-[var(--t-violet-soft)] text-[var(--t-violet)]', label: '预测', action: '查看判断与复盘' },
};

interface TimelineEntry {
  kind: keyof typeof entryTypes;
  title: string;
  text: string;
  time: number;
  url: string;
  report?: string | null;
  reference?: ResearchReference;
}

export function LatestResearchCard({ ticker, onResearch, full = false }: { ticker: string; onResearch: () => void; full?: boolean }) {
  const owner = useStore((s) => s.authIdentity?.userId);
  const handoff = useChatHandoff();
  const results = useResearchResults('', ticker, full ? 50 : 3);
  const timeline: TimelineEntry[] = results.messages.map((hit) => ({
    kind: 'message', title: hit.question || hit.title, text: plainPreview(hit.snippet), time: hit.timestamp,
    url: hitLink(hit), report: hit.report_id, reference: hit.message_id ? hitReference(hit) : undefined,
  }));
  for (const report of results.reports) {
    if (timeline.some((row) => row.report === report.report_id)) continue;
    const reference = { kind: 'report', report_id: report.report_id } as const;
    timeline.push({ kind: 'report', title: report.title || `${ticker} 研究报告`, text: plainPreview(report.summary || ''),
      time: Date.parse(report.generated_at || report.created_at || '') || 0, url: researchLink(reference), reference });
  }
  for (const { prediction, outcome } of results.predictions) {
    const status = getEffectivePredictionStatus(prediction.status, outcome?.status);
    const direction = { long: '上行', short: '回落', neutral: '区间' }[prediction.direction];
    timeline.push({ kind: 'prediction', title: `${ticker} · ${direction}假设 · ${PERSONAL_OUTCOME_LABELS[status] || status}`,
      text: prediction.thesis, time: Date.parse(prediction.created_at), url: researchLink({ kind: 'prediction', prediction_id: prediction.prediction_id }) });
  }
  timeline.sort((a, b) => b.time - a.time);
  const all = `/dashboard/${encodeURIComponent(ticker)}?tab=research`;
  return <section className="design-card">
    <div className="dashboard-card-title">
      <h2>{full ? '我的研究' : '最近研究'}</h2>
      {owner && !full && <Link className="ml-auto text-xs text-t-accent" to={all}>查看全部 →</Link>}
      {owner && full && <PredictionAction key={ticker} symbol={ticker} />}
    </div>
    {!owner ? <Link className="text-sm text-t-accent" to={`/welcome?from=${encodeURIComponent(all)}`}>登录查看与 {ticker} 有关的研究</Link> : <>
      {results.loading && <p className="design-caption" role="status">正在查找研究记录…</p>}
      {results.error && <button type="button" className="design-ghost" onClick={results.retry}>部分研究记录读取失败，重试</button>}
      {!timeline.length && !results.loading && !results.error && <div className="design-empty">还没有关于 {ticker} 的研究。<button type="button" onClick={onResearch} className="ml-2 text-t-accent">问 AI</button></div>}
      {timeline.slice(0, full ? undefined : 1).map((row) => {
        const { icon: Icon, label, color, action } = entryTypes[row.kind];
        return <article key={row.url} className="group flex gap-3 pt-3 max-sm:gap-2">
          <div className="flex shrink-0 flex-col items-center">
            <span className={`flex size-8 items-center justify-center rounded-lg ${color}`}><Icon size={16} /></span>
            {full && <span className="mt-2 w-px flex-1 bg-t-line group-last-of-type:hidden" />}
          </div>
          <div className="min-w-0 flex-1 break-words pb-4 group-last-of-type:pb-2">
            <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-t-text3">
              <span className="font-medium text-t-text2">{row.report ? '对话与报告' : label}</span>
              <time className="tabular-nums">{row.time ? new Date(row.time).toLocaleString('zh-CN') : '日期未记录'}</time>
            </div>
            <Link className="block text-[15px] font-semibold text-t-text hover:text-t-accent" to={row.url}>{row.title}</Link>
            <p className="mt-1.5 line-clamp-2 text-sm leading-6 text-t-text2">{row.text}</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-t-text2">
              <Link className="inline-flex min-h-8 items-center gap-1 text-t-accent hover:underline" to={row.url}>{action}<ArrowUpRight size={14} /></Link>
              {row.report && <Link className="inline-flex min-h-8 items-center gap-1 hover:text-t-accent" to={researchLink({ kind: 'report', report_id: row.report })}><FileText size={14} />归档报告</Link>}
              {row.reference && <button type="button" className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-t-line bg-t-bg2 px-2.5 hover:text-t-accent" onClick={() => handoff({ draft: updateQuestion(), activeSymbol: ticker,
                sourceView: 'research', reference: row.reference, referenceLabel: row.title })}><RefreshCw size={13} />更新这条研究</button>}
            </div>
          </div>
        </article>;
      })}
      {full && <Link className="design-caption" to={`/history?symbol=${encodeURIComponent(ticker)}`}>按标的检索全部对话 →</Link>}
    </>}
  </section>;
}
