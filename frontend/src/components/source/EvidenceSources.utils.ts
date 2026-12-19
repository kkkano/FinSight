import { hasDataSourceDetails } from './SourceDetails.utils';
import type { EvidenceItem } from '../../types';
import { knownSourceDisplayName, sourceDisplayName } from '../../utils/sourceDisplayName';

export function evidenceSourceGroup(source: EvidenceItem): string {
  const named = knownSourceDisplayName(source.source_name) || knownSourceDisplayName(source.source);
  if (named) return named;
  if (source.url) {
    try {
      const host = new URL(source.url).hostname.replace(/^www\./, '');
      if (/(^|\.)yahoo\.com$/.test(host)) return 'Yahoo Finance';
      if (/(^|\.)chartmill\.com$/.test(host)) return 'ChartMill';
      if (/(^|\.)reuters\.com$/.test(host)) return '路透社';
      return source.source_name || source.source && !source.source.includes('_') ? sourceDisplayName(source.source_name || source.source) : host;
    } catch { /* 非网址来源仍使用已保存的服务名称。 */ }
  }
  return sourceDisplayName(source.source_name || source.source);
}


/** 显示时合并重复资料。保留原始数组和全部引用 ID，正文引用仍按原 ID 解析。 */
export function sourceEntries(sources: EvidenceItem[]) {
  const entries = new Map<string, { source: EvidenceItem; index: number; ids: string[] }>();
  sources.forEach((source, index) => {
    const id = String(source.source_id || `source-${index + 1}`);
    const key = source.url && !hasDataSourceDetails(source) ? source.url.trim()
      : source.title ? JSON.stringify([source.url, source.title, source.source_name || source.source,
        source.as_of, source.published_date, source.snippet, source.limitations, source.kind, source.period,
        source.price_basis, source.currency, source.unit, source.dividends_included, source.metadata, source.meta]) : id;
    const entry = entries.get(key);
    if (entry) entry.ids.push(id);
    else entries.set(key, { source, index, ids: [id] });
  });
  return Array.from(entries.values());
}
