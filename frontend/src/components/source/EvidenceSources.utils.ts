import { hasDataSourceDetails, publicSourceText, sourceDetailRows } from './SourceDetails.utils';
import type { EvidenceItem } from '../../types';
import { knownSourceDisplayName, sourceDisplayName } from '../../utils/sourceDisplayName';
import { citationId } from '../../utils/researchCitations';

/** 只处理协议中的资料句柄，保留原始来源和引用编号用于绑定。 */
export const publicResearchText = (value: string) => publicSourceText(value).replace(/\bh_[a-zA-Z0-9_-]+\b/g, '研究数据');

/** 仅清理旧消息中单独出现的机器诊断和固定占位文案。 */
export function publicNotice(value: string, errorCode?: string): string {
  const content = value.trim();
  if (/^(?:正在处理你的问题|结果已返回，展开查看关键数据|这次处理出错了|工具已执行)[。.…]*$/.test(content)) return '';
  if (content === errorCode || /^(?:[a-z]+_)+[a-z0-9_]+$|^fetch_failed:\w+$/i.test(content)) return '';
  return publicResearchText(errorCode ? content.replaceAll(errorCode, '') : content);
}

export function sourceHref(value?: string) {
  if (!value || !/^https?:\/\//i.test(value) || publicResearchText(value) !== value) return undefined;
  return value.trim();
}

const categories: Record<string, string> = {
  quote: '行情', series: '行情', market_price: '行情', price_snapshot: '行情', price_history: '行情', technical_snapshot: '行情',
  get_stock_price: '行情', get_stock_historical_data: '行情', get_option_chain_metrics: '行情', get_technical_snapshot: '行情',
  get_economic_events: '宏观', get_official_macro_releases: '宏观', get_fred_data: '宏观', macro: '宏观',
  'bea.gov': '宏观', 'bls.gov': '宏观', 'federalreserve.gov': '宏观', 'fred.stlouisfed.org': '宏观',
  'gu.qq.com': '行情', 'quote.eastmoney.com': '行情', 'cboe.com': '行情', 'stooq.com': '行情',
  fund: '基金', etf: '基金', 'invesco.com': '基金', 'nasdaqtrader.com': '基金',
  filing: '公告', 'sec.gov': '公告', news: '新闻', news_context: '新闻',
};

export function evidenceCategory(source: EvidenceItem): string {
  const metadata = source.metadata ?? source.meta;
  const category = metadata?.category;
  if (typeof category === 'string' && category.trim()) return publicResearchText(category);
  const host = sourceHref(source.url)?.split('/')[2]?.toLowerCase().replace(/^www\./, '');
  const key = [metadata?.tool, source.kind, host].find((value): value is string =>
    typeof value === 'string' && Object.hasOwn(categories, value));
  return key ? categories[key] : evidenceSourceGroup(source);
}

export function evidenceSourceGroup(source: EvidenceItem): string {
  const named = knownSourceDisplayName(source.source_name) || knownSourceDisplayName(source.source);
  if (named) return named;
  if (source.url) {
    try {
      const host = new URL(source.url).hostname.replace(/^www\./, '');
      if (/(^|\.)yahoo\.com$/.test(host)) return 'Yahoo Finance';
      if (/(^|\.)chartmill\.com$/.test(host)) return 'ChartMill';
      if (/(^|\.)reuters\.com$/.test(host)) return '路透社';
      return source.source_name || source.source && !source.source.includes('_') ? publicResearchText(sourceDisplayName(source.source_name || source.source)) : host;
    } catch { /* 非网址来源仍使用已保存的服务名称。 */ }
  }
  return publicResearchText(sourceDisplayName(source.source_name || source.source));
}


/** 显示时合并重复资料。保留原始数组和全部引用 ID，正文引用仍按原 ID 解析。 */
export function sourceEntries(sources: EvidenceItem[]) {
  const entries = new Map<string, { source: EvidenceItem; index: number; ids: string[] }>();
  sources.forEach((source, index) => {
    const id = citationId(source, index);
    const url = sourceHref(source.url);
    const key = url && !hasDataSourceDetails(source) ? url
      : source.title || url || source.source || source.source_name ? JSON.stringify([url, source.title, source.kind,
        source.snippet, source.limitations, sourceDetailRows(source)]) : id;
    const entry = entries.get(key);
    if (entry) entry.ids.push(id);
    else entries.set(key, { source, index, ids: [id] });
  });
  return Array.from(entries.values());
}
