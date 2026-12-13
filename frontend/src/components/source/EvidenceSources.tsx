import { BookOpen, ChevronRight } from 'lucide-react';
import type { EvidenceItem } from '../../types';
import { sourceTitleDisplayName } from '../../utils/sourceDisplayName';
import { SourceDetails } from './SourceDetails';
import { hasDataSourceDetails } from './SourceDetails.utils';
import styles from '../chat/ChatDesign.module.css';
import { evidenceSourceGroup } from "./EvidenceSources.utils";

export function EvidenceSources({ sources }: { sources: EvidenceItem[] }) {
  const groups = new Map<string, Array<{ source: EvidenceItem; index: number }>>();
  sources.forEach((source, index) => {
    const name = evidenceSourceGroup(source);
    groups.set(name, [...(groups.get(name) || []), { source, index }]);
  });
  return <section className={styles.sourceList} aria-label="回答来源">
    <details data-testid="answer-sources" className="group/sources">
      <summary className={styles.sourceGroupHeading}>
        <BookOpen size={13} className="shrink-0 text-t-accent" />
        <span>来源</span>
        <span className="!ml-1 rounded-full bg-t-bg-2 px-2 py-0.5 text-[11px] num text-t-text3">{groups.size} 类 · {sources.length} 项</span>
        <ChevronRight size={13} className="ml-auto shrink-0 text-t-text3 transition-transform group-open/sources:rotate-90" />
      </summary>
      {sources.length <= 6 ? <div className={styles.sourceGroupItems}>{sources.map((source, index) => <EvidenceSourceEntry key={source.source_id || index} source={source} index={index} />)}</div>
      : <div className={styles.sourceGroups}>{[...groups].map(([name, entries]) => <details key={name} data-testid="source-group">
        <summary className={styles.sourceGroupHeading}>{name}<span>{entries.length} 项</span></summary>
        <div className={styles.sourceGroupItems}>{entries.map(({ source, index }) => <EvidenceSourceEntry key={source.source_id || index} source={source} index={index} />)}</div>
      </details>)}</div>}
    </details>
  </section>;
}

function EvidenceSourceEntry({ source, index }: { source: EvidenceItem; index: number }) {
  return source.url && !hasDataSourceDetails(source)
    ? <a href={source.url} target="_blank" rel="noopener noreferrer" className={styles.sourceLink}>
      <span className="num text-t-accent">{index + 1}</span>
      <span className={styles.sourceArticleTitle}>{sourceTitleDisplayName(source.title, source.source || source.url)}</span>
      <span className="shrink-0 text-xs text-t-text3">{evidenceSourceGroup(source)}</span>
      {source.as_of && <time className="shrink-0 text-xs text-t-text3">{source.as_of.slice(0, 10)}</time>}
    </a> : <SourceDetails source={source} index={index} className={styles.sourceLink} />;
}
