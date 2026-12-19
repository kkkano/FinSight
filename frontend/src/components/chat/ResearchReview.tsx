import { AlertTriangle, ChevronRight, Info, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { zh } from '../../locales/zh';
import { researchFailureMessage } from '../../store/researchStream';
import type { ResearchReview } from '../../types/runtime';
import styles from './ChatDesign.module.css';

export function ResearchReviewBlock({ review, answer, onRevise, disabled = false, expanded = false, renderText }: {
  review: ResearchReview;
  answer: string;
  onRevise?: () => void;
  disabled?: boolean;
  expanded?: boolean;
  renderText?: (text: string) => React.ReactNode;
}) {
  const findings = review.status === 'completed' ? review.findings ?? [] : [];
  const missing = review.status === 'completed' ? (review.coverage ?? []).filter((item) => !item.met) : [];
  const isPass = review.status === 'completed' && review.verdict === 'pass' && !findings.length && !missing.length;
  const isWarn = review.status === 'completed' && !isPass;
  const canRevise = Boolean(onRevise && review.status !== 'running' && !isPass);
  const hasDetails = findings.length > 0 || missing.length > 0 || review.status === 'unavailable' || Boolean(review.coverage?.length) || canRevise;
  const label = review.status === 'running' ? zh.chat.review.running
    : review.status === 'unavailable' ? researchFailureMessage(review, zh.chat.review.unavailable)
      : review.verdict === 'insufficient' ? zh.chat.review.insufficient
        : isPass ? zh.chat.review.passed : zh.chat.review.findings;
  const cardTone = isPass ? styles.reviewCardPass : isWarn ? styles.reviewCardWarn : '';
  const icon = review.status === 'running' ? <Loader2 size={14} className="animate-spin text-t-accent shrink-0" />
    : isPass ? <ShieldCheck size={14} className="text-t-success shrink-0" />
      : isWarn ? <AlertTriangle size={14} className="shrink-0" style={{ color: 'var(--t-amber)' }} />
        : <Info size={14} className="text-t-text3 shrink-0" />;
  const statusClass = `m-0 ${isPass ? 'text-t-success' : isWarn ? 'text-t-text' : 'text-t-text2'}`;

  if (!hasDetails) {
    return <aside className={`${styles.reviewCard} ${cardTone}`} aria-label={zh.chat.review.details} data-review-id={review.review_id}>
      <div className={styles.reviewSummaryRow}>
        {icon}
        <p role="status" className={statusClass}>{label}</p>
      </div>
    </aside>;
  }

  return <aside className={`${styles.reviewCard} ${cardTone}`} aria-label={zh.chat.review.details} data-review-id={review.review_id}>
    <details className={styles.reviewDetails} open={expanded || undefined}>
      <summary className={styles.reviewSummary}>
        {icon}
        <span role="status" className={statusClass}>{label}</span>
        {findings.length > 0 && <span className={`num ${styles.reviewBadge}`}>{findings.length} 项待核对</span>}
        {missing.length > 0 && <span className={`num ${styles.reviewBadge}`}>{missing.length} 项未覆盖</span>}
        <span className={styles.reviewToggleHint}>
          <span>{zh.chat.review.details}</span>
          <ChevronRight size={13} className={styles.reviewChevron} aria-hidden="true" />
        </span>
      </summary>
      <div className={styles.reviewBody}>
        {findings.length > 0 && <ul className={styles.resultArticles}>{findings.map((finding, index) => <li key={index}>
          <blockquote className={`${styles.detailText} ${styles.reviewQuote}`} data-quote-offset={answer.indexOf(finding.quote)}>{renderText?.(finding.quote) ?? finding.quote}</blockquote>
          <p className="text-[13px] font-medium text-t-text">{finding.issue}</p>
          <dl className={styles.detailPairs}>
            <div className={styles.detailPair}><dt>{zh.chat.review.suggestion}</dt><dd>{renderText?.(finding.suggestion) ?? finding.suggestion}</dd></div>
            <div className={styles.detailPair}><dt>{zh.chat.review.evidence}</dt><dd>{renderText?.(finding.evidence) ?? finding.evidence}</dd></div>
          </dl>
        </li>)}</ul>}
        {missing.length > 0 && <div className="rounded-lg border border-t-border bg-t-surface/80 px-3 py-2 text-xs">
          <p className="m-0 font-medium text-t-text">{zh.chat.review.unmet}</p>
          <ul className="mt-1.5 list-disc pl-4 space-y-1 text-t-text2">{missing.map((item, index) => <li key={index}>{item.requirement}</li>)}</ul>
        </div>}
        {review.coverage?.some((item) => item.met) && <div className="text-xs text-t-text2">
          <p className="font-medium text-t-text">已核对</p>
          <ul className="mt-2 space-y-1.5">{review.coverage.filter((item) => item.met).map((item, index) =>
            <li key={index}>{item.requirement}</li>)}</ul>
        </div>}
        {canRevise && (
          <button type="button" className={styles.reviewReviseBtn} disabled={disabled} onClick={onRevise}>
            <RefreshCw size={13} />{disabled ? '等待当前研究完成' : review.status === 'unavailable' ? '继续核查' : zh.chat.review.revise}
          </button>
        )}
      </div>
    </details>
  </aside>;
}
