import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EvidenceSources } from "./EvidenceSources";
import { evidenceSourceGroup, sourceEntries } from './EvidenceSources.utils';
import { SourceIcon } from './SourceIcon';

describe('grouped answer sources', () => {
  it('keeps six or fewer sources flat and preserves provider names, evidence numbers and titles', () => {
    const sources = [
      { source_id: 'S1', title: '公司更新', source: 'Yahoo', url: 'https://finance.yahoo.com/news/one' },
      { source_id: 'S2', title: '行业跟踪', source: 'ChartMill', url: 'https://chartmill.com/news/two' },
      { source_id: 'S3', title: '供应链变化', source: 'yfinance', url: 'https://uk.finance.yahoo.com/news/three' },
    ];
    const html = renderToStaticMarkup(<EvidenceSources sources={sources} />);
    expect(html).not.toContain('data-testid="source-group"');
    expect(html).toContain('2 类 · 3 项');
    expect(html).toContain('Yahoo Finance');
    expect(html).toContain('https://finance.yahoo.com/favicon.ico');
    expect(html).toContain('https://chartmill.com/favicon.ico');
    expect(html).toContain('供应链变化');
    expect(html).toContain('>3</span>');
    expect(html).not.toContain('<details open');
  });

  it('groups larger source lists while keeping all seven reference numbers', () => {
    const sources = Array.from({ length: 7 }, (_, index) => ({ source_id: `S${index + 1}`, title: `资料${index + 1}`,
      source: index < 4 ? 'Yahoo' : 'reuters', url: `https://example.com/${index + 1}` }));
    const html = renderToStaticMarkup(<EvidenceSources sources={sources} />);
    expect(html.match(/data-testid="source-group"/g)).toHaveLength(2);
    expect(html).toContain('>7</span>');
    expect(html).toContain('2 类 · 7 项');
  });

  it('uses the media host when a news source has no provider label', () => {
    expect(evidenceSourceGroup({ title: '新闻', url: 'https://uk.finance.yahoo.com/news/example' })).toBe('Yahoo Finance');
  });

  it.each([
    ['腾讯财经', 'gu.qq.com'], ['Invesco', 'www.invesco.com'], ['Nasdaq Trader', 'www.nasdaqtrader.com'],
    ['Nasdaq', 'www.nasdaq.com'], ['BEA', 'www.bea.gov'], ['Fed', 'www.federalreserve.gov'],
    ['BLS', 'www.bls.gov'], ['Cboe', 'www.cboe.com'], ['SEC', 'www.sec.gov'], ['Eastmoney', 'quote.eastmoney.com'],
    ['TickerTick', 'tickertick.com'], ['Yahoo', 'finance.yahoo.com'], ['Stooq', 'stooq.com'],
    ['Finnhub', 'finnhub.io'], ['FRED', 'fred.stlouisfed.org'], ['Reuters', 'www.reuters.com'],
  ])('resolves %s when only the publisher was saved', (name, host) => {
    const html = renderToStaticMarkup(<SourceIcon source={{ source_name: name, source: 'unmapped_feed' }} />);
    expect(html).toContain(`https://${host}/favicon.ico`);
  });

  it('retains citation aliases, filters by category and opens the matching public data details', () => {
    const price = { source_id: '1', title: 'QQQ h_internal', kind: 'price_snapshot', currency: 'USD', source: 'tencent',
      url: 'https://gu.qq.com/usQQQ.OQ', snippet: '根据 h_abc 计算', limitations: ['h_abc 延迟未知', 'provider_request_failed'] };
    const sources = [price, { source_id: '2', title: '日程', url: 'https://www.bea.gov/news/schedule' },
      { ...price, source_id: '3', metadata: { data_ref: 'h_alias' } }];
    const entries = sourceEntries(sources);
    expect(entries).toHaveLength(2);
    expect(entries[0].ids).toEqual(['1', '3']);
    const html = renderToStaticMarkup(<EvidenceSources expanded sources={sources} focusId="3" />);
    expect(html).toMatch(/data-source-id="1"[^>]*data-focused="true"/);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('行情 1');
    expect(html).toContain('宏观 1');
    expect(html).not.toMatch(/h_internal|h_alias|h_abc|provider_request_failed/);
  });
});
