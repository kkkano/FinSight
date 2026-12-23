import { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronRight } from 'lucide-react';
import type { EvidenceItem } from '../../types';
import { sourceTitleDisplayName } from '../../utils/sourceDisplayName';
import { SourceDetails } from './SourceDetails';
import { SourceIcon } from './SourceIcon';
import { hasDataSourceDetails } from './SourceDetails.utils';
import styles from '../chat/ChatDesign.module.css';
import { evidenceCategory, evidenceSourceGroup, publicResearchText, sourceEntries, sourceHref } from './EvidenceSources.utils';

export function EvidenceSources({ sources, expanded = false, focusId }: {
  sources: EvidenceItem[];
  expanded?: boolean;
  focusId?: string;
}) {
  const entries = sourceEntries(sources);
  const [filter, setFilter] = useState('');
  const focusRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setFilter('');
  }, [focusId]);
  const focusedIndex = entries.find((entry) => focusId && entry.ids.includes(focusId))?.index;
  useEffect(() => {
    if (!expanded || focusedIndex === undefined) return;
    // 抽屉在父组件的 effect 中打开，等详情展开并完成布局后再定位。
    const frame = requestAnimationFrame(() => focusRef.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [expanded, focusId, focusedIndex, filter]);
  const groups = new Map<string, Array<{ source: EvidenceItem; index: number }>>();
  entries.forEach(({ source, index }) => {
    const name = expanded ? evidenceCategory(source) : evidenceSourceGroup(source);
    groups.set(name, [...(groups.get(name) || []), { source, index }]);
  });
  if (expanded) {
    const selected = groups.has(filter) ? filter : '';
    return <section aria-label="回答来源" data-testid="answer-sources">
      {groups.size > 1 && <div className={styles.sourceFilters} role="group" aria-label="筛选资料">
        {['', ...groups.keys()].map((group) => <button key={group} type="button" aria-pressed={selected === group}
          onClick={() => setFilter(group)}>{group || '全部'} {group ? groups.get(group)?.length : entries.length}</button>)}
      </div>}
      {entries.map(({ source, index, ids }) => {
        if (selected && evidenceCategory(source) !== selected) return null;
        const focused = index === focusedIndex;
        const publicId = publicResearchText(ids[0]) === ids[0] ? ids[0] : `source-${index + 1}`;
        return <div key={ids[0]} data-source-id={publicId} className={styles.sourceEntry} data-focused={focused}
          ref={focused ? focusRef : undefined}>
          <EvidenceSourceEntry source={source} index={index} focused={focused} />
        </div>;
      })}
    </section>;
  }
  return <section className={styles.sourceList} aria-label="回答来源">
    <details data-testid="answer-sources" className="group/sources">
      <summary className={styles.sourceGroupHeading}>
        <BookOpen size={13} className="shrink-0 text-t-accent" />
        <span>来源</span>
        <span className="!ml-1 rounded-full bg-t-bg-2 px-2 py-0.5 text-[11px] num text-t-text3">{groups.size} 类 · {entries.length} 项</span>
        <ChevronRight size={13} className="ml-auto shrink-0 text-t-text3 transition-transform group-open/sources:rotate-90" />
      </summary>
      {entries.length <= 6 ? <div className={styles.sourceGroupItems}>{entries.map(({ source, index }) => <EvidenceSourceEntry key={source.source_id || index} source={source} index={index} />)}</div>
      : <div className={styles.sourceGroups}>{[...groups].map(([name, entries]) => <details key={name} data-testid="source-group">
        <summary className={styles.sourceGroupHeading}>{name}<span>{entries.length} 项</span></summary>
        <div className={styles.sourceGroupItems}>{entries.map(({ source, index }) => <EvidenceSourceEntry key={source.source_id || index} source={source} index={index} />)}</div>
      </details>)}</div>}
    </details>
  </section>;
}

function EvidenceSourceEntry({ source, index, focused }: { source: EvidenceItem; index: number; focused?: boolean }) {
  const href = sourceHref(source.url);
  return href && !hasDataSourceDetails(source)
    ? <a href={href} target="_blank" rel="noopener noreferrer" className={styles.sourceLink}>
      <span className="num text-t-accent">{index + 1}</span><SourceIcon source={source} />
      <span className={styles.sourceArticleTitle}>{publicResearchText(sourceTitleDisplayName(source.title, source.source || href))}</span>
      <span className="shrink-0 text-xs text-t-text3">{evidenceSourceGroup(source)}</span>
      {source.as_of && <time className="shrink-0 text-xs text-t-text3">{source.as_of.slice(0, 10)}</time>}
    </a> : <SourceDetails focused={focused} source={source} index={index} className={styles.sourceLink} />;
}
