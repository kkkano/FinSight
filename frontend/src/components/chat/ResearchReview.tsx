import { AlertTriangle, Info, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { zh } from '../../locales/zh';
import { researchFailureMessage } from '../../store/researchStream';
import type { ResearchReview } from '../../types/runtime';
import styles from './ChatDesign.module.css';

export function ResearchReviewBlock({ review, answer, onRevise, disabled = false }: {
  review: ResearchReview;
  answer: string;
  onRevise?: () => void;
  disabled?: boolean;
}) {
  const findings = review.status === 'completed' ? review.findings ?? [] : [];
  const missing = review.status === 'completed' ? (review.coverage ?? []).filter((item) => !item.met) : [];
  const isPass = review.status === 'completed' && review.verdict === 'pass' && !findings.length && !missing.length;
  const isWarn = review.status === 'completed' && !isPass;
  const label = review.status === 'running' ? zh.chat.review.running
    : review.status === 'unavailable' ? researchFailureMessage(review, zh.chat.review.unavailable)
      : review.verdict === 'insufficient' ? zh.chat.review.insufficient
        : isPass ? zh.chat.review.passed : zh.chat.review.findings;
  const cardTone = isPass ? styles.reviewCardPass : isWarn ? styles.reviewCardWarn : '';
  return <aside className={`${styles.reviewCard} ${cardTone}`} aria-label={zh.chat.review.details} data-review-id={review.review_id}>
    <div className={styles.reviewHeader}>
      {review.status === 'running' ? <Loader2 size={15} className="animate-spin text-t-accent shrink-0" />
        : isPass ? <ShieldCheck size={15} className="text-t-success shrink-0" />
          : isWarn ? <AlertTriangle size={15} className="shrink-0" style={{ color: 'var(--t-amber)' }} />
            : <Info size={15} className="text-t-text3 shrink-0" />}
      <p role="status" className={`m-0 ${isPass ? 'text-t-success' : isWarn ? 'text-t-text' : 'text-t-text2'}`}>{label}</p>
      {findings.length > 0 && <span className={`num ${styles.reviewBadge}`}>{findings.length} 项待核对</span>}
      {missing.length > 0 && <span className={`num ${styles.reviewBadge}`}>{missing.length} 项未覆盖</span>}
    </div>
    {findings.length > 0 && <ul className={styles.resultArticles}>{findings.map((finding, index) => <li key={index}>
      <blockquote className={`${styles.detailText} ${styles.reviewQuote}`} data-quote-offset={answer.indexOf(finding.quote)}>{finding.quote}</blockquote>
      <p className="text-[13px] font-medium text-t-text">{finding.issue}</p>
      <dl className={styles.detailPairs}>
        <div className={styles.detailPair}><dt>{zh.chat.review.suggestion}</dt><dd>{finding.suggestion}</dd></div>
      </dl>
      <details className={`mt-1.5 text-xs ${styles.referenceDetails}`}><summary>{zh.chat.review.details}</summary>
        <dl className={`mt-1.5 ${styles.detailPairs}`}><div className={styles.detailPair}><dt>{zh.chat.review.evidence}</dt><dd>{finding.evidence}</dd></div></dl>
      </details>
    </li>)}</ul>}
    {missing.length > 0 && <div className="rounded-lg border border-t-border bg-t-surface/80 px-3 py-2 text-xs">
      <p className="m-0 font-medium text-t-text">{zh.chat.review.unmet}</p>
      <ul className="mt-1.5 list-disc pl-4 space-y-1 text-t-text2">{missing.map((item, index) => <li key={index}>{item.requirement}</li>)}</ul>
    </div>}
    {review.status === 'unavailable' && review.error_code && <details className={`text-xs ${styles.referenceDetails}`}>
      <summary>{zh.chat.review.details}</summary><pre className={`mt-1.5 font-mono text-[11px] text-t-text3 ${styles.detailText}`}>{review.error_code}</pre>
    </details>}
    {onRevise && review.status === 'completed' && (review.verdict !== 'pass' || findings.length > 0 || missing.length > 0)
      && <button type="button" className={styles.reviewReviseBtn} disabled={disabled} onClick={onRevise}><RefreshCw size={13} />{zh.chat.review.revise}</button>}
  </aside>;
}
