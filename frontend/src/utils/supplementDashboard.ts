import { isCandle, type DailyHistory } from '../api/dailyHistory';
import type { loadNewsLeads } from '../api/newsLeads';
import type { DashboardData, DataSourceMeta, FinancialStatement } from '../types/dashboard';
import { dailyTechnicals } from './dailyTechnicals';

type Leads = Awaited<ReturnType<typeof loadNewsLeads>>;

type Supplements = {
  history?: DailyHistory;
  financials?: FinancialStatement | null;
  reportLatency?: number;
  stockNews?: Leads;
  marketNews?: Leads;
};

function fallbackMeta(provider: string, source: string, asOf: string, latency = 0): DataSourceMeta {
  return {
    provider, source_type: source, as_of: asOf, latency_ms: latency, fallback_used: true,
    status: 'degraded', confidence: 0.35,
  };
}

function closingValuation(history: DailyHistory, financials?: FinancialStatement | null) {
  const { points, marketCap } = history;
  const last = points.at(-1)!;
  const end = Date.parse(last.time);
  const year = points.filter(({ time }) => end - Date.parse(time) < 364 * 86400000);
  const complete = end - Date.parse(points[0].time) >= 360 * 86400000 && year.every(isCandle);
  const result = {
    market_cap: marketCap, currency: history.meta.currency, market_cap_currency: history.meta.currency,
    week52_low: complete ? Math.min(...year.map((row) => row.low!)) : null,
    week52_high: complete ? Math.max(...year.map((row) => row.high!)) : null,
  };
  if (financials?.frequency !== 'quarterly' || financials.currency !== history.meta.currency) return result;
  const dates = financials.period_ends?.slice(0, 4).map((day) => Date.parse(day));
  if (!dates?.length || dates[0] > end || end - dates[0] > 180 * 86400000) return result;
  const equity = financials.balance_summary?.equity;
  const eps = financials.eps.slice(0, 4);
  const consecutive = dates.length === 4 && dates.slice(1).every((at, i) => {
    const gap = (dates[i] - at) / 86400000;
    return gap >= 75 && gap <= 105;
  });
  const annualEps = consecutive && eps.length === 4 && eps.every((n): n is number => n != null && Number.isFinite(n))
    ? eps.reduce((sum, n) => sum + n, 0) : null;
  return {
    ...result, trailing_pe: annualEps && annualEps > 0 ? last.close / annualEps : null,
    price_to_book: marketCap && equity && equity > 0 ? marketCap / equity : null,
  };
}

export function supplementDashboard(primary: DashboardData | undefined, extra: Supplements): DashboardData | null {
  const { history, financials, stockNews, marketNews } = extra;
  if (!primary && !history && !financials && !stockNews && !marketNews) return null;
  const meta = { ...primary?.meta };
  const data: DashboardData = {
    ...primary, meta, snapshot: { ...primary?.snapshot }, charts: { ...primary?.charts },
    news: { market: [], impact: [], ...primary?.news },
  };
  if (!data.financials?.periods?.length && financials) {
    data.financials = financials;
    data.financials_fallback_reason = null;
    data.snapshot = { ...data.snapshot, financial_currency: financials.currency,
      revenue: financials.revenue[0], eps: financials.eps[0], gross_margin: financials.gross_margin?.[0] == null ? null : financials.gross_margin[0] / 100 };
    meta.financials = fallbackMeta('eastmoney', 'financial_statement', financials.period_ends![0], extra.reportLatency);
  }
  if (history?.points.length) {
    const { points } = history;
    const asOf = points.at(-1)!.time;
    const daily = fallbackMeta(history.meta.provider || 'unknown', 'timeseries', asOf);
    daily.cached = history.cached;
    if (!data.charts.market_chart?.length && points.every(isCandle)) {
      data.charts.market_chart = points.map(({ time, ...values }) => ({ ...values, time: Date.parse(time) / 1000, period: time }));
      meta.market_chart = daily;
    }
    if (!data.technicals?.close || !data.indicator_series?.dates?.length) {
      const computed = dailyTechnicals(points);
      if (computed && !data.technicals?.close) {
        data.technicals = computed.technicals;
        data.technicals_fallback_reason = null;
        meta.technicals = { ...daily, source_type: 'daily_calculation' };
      }
      if (computed && !data.indicator_series?.dates?.length) {
        data.indicator_series = computed.series;
        meta.indicator_series = { ...daily, source_type: 'daily_calculation' };
      }
    }
    if (!data.valuation || !Object.values(data.valuation).some(Number.isFinite)) {
      data.valuation = closingValuation(history, data.financials);
      data.valuation_fallback_reason = null;
      const estimated = Boolean(data.valuation.trailing_pe || data.valuation.price_to_book);
      const reportSource = meta.financials?.provider;
      meta.valuation = { ...daily, source_type: 'closing_valuation', estimated,
        provider: estimated && reportSource === 'eastmoney' && daily.provider === 'tencent' ? '腾讯财经、东方财富' : daily.provider };
      meta.closing_price = daily;
    }
  }
  if (!data.news.impact?.length && stockNews) {
    data.news.impact = stockNews.items;
    meta.news_impact = fallbackMeta('tickertick', 'discovery', stockNews.items[0].ts.slice(0, 10), stockNews.latency);
  }
  if (!data.news.market?.length && marketNews) {
    data.news.market = marketNews.items;
    meta.news_market = fallbackMeta('tickertick', 'discovery', marketNews.items[0].ts.slice(0, 10), marketNews.latency);
  }
  return data;
}
