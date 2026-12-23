import { useState } from 'react';
import { Globe2 } from 'lucide-react';
import type { EvidenceItem } from '../../types';
import { sourceHref } from './EvidenceSources.utils';
import styles from '../chat/ChatDesign.module.css';

const publisherHosts: Record<string, string> = {
  yahoo: 'finance.yahoo.com', yfinance: 'finance.yahoo.com', yahoo_finance: 'finance.yahoo.com',
  yahoo_chart: 'finance.yahoo.com', yahoo_quote: 'finance.yahoo.com', yfinance_options: 'finance.yahoo.com',
  tencent: 'gu.qq.com', sec: 'www.sec.gov', sec_companyfacts: 'www.sec.gov', sec_edgar: 'www.sec.gov',
  tencent_finance: 'gu.qq.com', 腾讯财经: 'gu.qq.com', invesco: 'www.invesco.com', 景顺: 'www.invesco.com',
  nasdaqtrader: 'www.nasdaqtrader.com', nasdaq_trader: 'www.nasdaqtrader.com', nasdaq: 'www.nasdaq.com',
  bea: 'www.bea.gov', 美国经济分析局: 'www.bea.gov', fed: 'www.federalreserve.gov', 美联储: 'www.federalreserve.gov',
  federal_reserve: 'www.federalreserve.gov', bls: 'www.bls.gov', 美国劳工统计局: 'www.bls.gov',
  cboe: 'www.cboe.com', eastmoney: 'quote.eastmoney.com', east_money: 'quote.eastmoney.com', 东方财富: 'quote.eastmoney.com',
  tickertick: 'tickertick.com', sec_company_facts: 'www.sec.gov', 路透社: 'www.reuters.com',
  fred: 'fred.stlouisfed.org', finnhub: 'finnhub.io', stooq: 'stooq.com', reuters: 'www.reuters.com',
};

function sourceHost(source: EvidenceItem) {
  const href = sourceHref(source.url);
  if (href) {
    try {
      const url = new URL(href);
      if (['https:', 'http:'].includes(url.protocol) && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname)) return url.hostname;
    } catch { /* 旧资料可能仅保存了来源名称。 */ }
  }
  for (const value of [source.source_name, source.source]) {
    const provider = value?.trim().toLowerCase().replace(/[ -]+/g, '_');
    if (provider && Object.hasOwn(publisherHosts, provider)) return publisherHosts[provider];
  }
  return '';
}

export function SourceIcon({ source }: { source: EvidenceItem }) {
  const [failed, setFailed] = useState('');
  const host = sourceHost(source);
  const initial = host.replace(/^www\./, '').charAt(0).toUpperCase();
  return <span className={styles.sourceIcon} aria-hidden="true">
    {host && failed !== host ? <img key={host} src={`https://${host}/favicon.ico?size=32`} alt="" width={18} height={18} loading="lazy"
      referrerPolicy="no-referrer" onError={() => setFailed(host)} /> : initial || <Globe2 size={14} />}
  </span>;
}

export function SourceIcons({ sources }: { sources: EvidenceItem[] }) {
  const sites = new Map<string, EvidenceItem>();
  for (const source of sources) {
    const host = sourceHost(source);
    if (host) sites.set(host, source);
    if (sites.size === 4) break;
  }
  if (!sites.size) return <Globe2 size={15} aria-hidden="true" />;
  return <span className={styles.sourceIcons}>
    {Array.from(sites, ([host, source]) => <SourceIcon key={host} source={source} />)}
  </span>;
}
