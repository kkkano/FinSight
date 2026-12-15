import type {
  ChartPoint,
  DashboardData,
  EarningsHistoryEntry,
  FinancialStatement,
  PeerMetrics,
  TechnicalData,
  ValuationData,
} from '../../../types/dashboard';
import type { SmartChartData, SmartChartOhlcPoint, SmartChartSeries } from './types';

const FINANCIAL_NUMERIC_FIELDS = [
  'revenue',
  'gross_profit',
  'operating_income',
  'net_income',
  'eps',
  'total_assets',
  'total_liabilities',
  'operating_cash_flow',
  'free_cash_flow',
] as const;

type FinancialNumericField = (typeof FINANCIAL_NUMERIC_FIELDS)[number];

const TECHNICAL_NUMERIC_FIELDS = [
  'close',
  'ma5',
  'ma10',
  'ma20',
  'ma50',
  'ma100',
  'ma200',
  'ema12',
  'ema26',
  'rsi',
  'macd',
  'macd_signal',
  'macd_hist',
  'stoch_k',
  'stoch_d',
  'adx',
  'cci',
  'williams_r',
  'bollinger_upper',
  'bollinger_middle',
  'bollinger_lower',
  'avg_volume',
] as const;

type TechnicalNumericField = (typeof TECHNICAL_NUMERIC_FIELDS)[number];

const PEER_NUMERIC_FIELDS = [
  'trailing_pe',
  'forward_pe',
  'price_to_book',
  'ev_to_ebitda',
  'net_margin',
  'roe',
  'revenue_growth',
  'dividend_yield',
  'market_cap',
  'score',
] as const;

type PeerNumericField = (typeof PEER_NUMERIC_FIELDS)[number];

const VALUATION_NUMERIC_FIELDS = [
  'market_cap',
  'trailing_pe',
  'forward_pe',
  'price_to_book',
  'price_to_sales',
  'ev_to_ebitda',
  'dividend_yield',
  'beta',
  'week52_high',
  'week52_low',
] as const;

type ValuationNumericField = (typeof VALUATION_NUMERIC_FIELDS)[number];

const EARNINGS_NUMERIC_FIELDS = ['eps_estimate', 'eps_actual', 'surprise_pct'] as const;

type EarningsNumericField = (typeof EARNINGS_NUMERIC_FIELDS)[number];

function splitFields(fields: string, fallback: string[]): string[] {
  const parsed = fields.split(',').map((field) => field.trim()).filter(Boolean);
  return parsed.length > 0 ? parsed : fallback;
}

function formatFieldLabel(field: string): string {
  return field.replace(/_/g, ' ');
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isFinancialNumericField(field: string): field is FinancialNumericField {
  return (FINANCIAL_NUMERIC_FIELDS as readonly string[]).includes(field);
}

function isTechnicalNumericField(field: string): field is TechnicalNumericField {
  return (TECHNICAL_NUMERIC_FIELDS as readonly string[]).includes(field);
}

function isPeerNumericField(field: string): field is PeerNumericField {
  return (PEER_NUMERIC_FIELDS as readonly string[]).includes(field);
}

function isValuationNumericField(field: string): field is ValuationNumericField {
  return (VALUATION_NUMERIC_FIELDS as readonly string[]).includes(field);
}

function isEarningsNumericField(field: string): field is EarningsNumericField {
  return (EARNINGS_NUMERIC_FIELDS as readonly string[]).includes(field);
}

function readChartPointNumber(point: ChartPoint, field: string): number | null {
  switch (field) {
    case 'open': return isFiniteNumber(point.open) ? point.open : null;
    case 'high': return isFiniteNumber(point.high) ? point.high : null;
    case 'low': return isFiniteNumber(point.low) ? point.low : null;
    case 'close':
    case 'price': return isFiniteNumber(point.close) ? point.close : null;
    case 'value': return isFiniteNumber(point.value) ? point.value : null;
    case 'volume': return isFiniteNumber(point.volume) ? point.volume : null;
    case 'weight': return isFiniteNumber(point.weight) ? point.weight : null;
    default: return null;
  }
}

function formatChartPointLabel(point: ChartPoint, index: number): string {
  if (point.period) return point.period;
  if (point.name) return point.name;
  if (isFiniteNumber(point.time)) {
    return new Date(point.time).toLocaleDateString();
  }
  if (point.symbol) return point.symbol;
  return String(index + 1);
}

function buildMarketChartData(points: ChartPoint[], fields: string): SmartChartData | null {
  if (points.length === 0) return null;

  const valueField = splitFields(fields, ['close'])[0] ?? 'close';
  const labels = points.map(formatChartPointLabel);
  const values = points.map((point) =>
    readChartPointNumber(point, valueField)
    ?? readChartPointNumber(point, 'close')
    ?? readChartPointNumber(point, 'value')
    ?? 0
  );

  const ohlcRows = points.map((point): SmartChartOhlcPoint | null => {
    const open = readChartPointNumber(point, 'open');
    const close = readChartPointNumber(point, 'close');
    const low = readChartPointNumber(point, 'low');
    const high = readChartPointNumber(point, 'high');
    return open !== null && close !== null && low !== null && high !== null
      ? [open, close, low, high]
      : null;
  });
  const volumeValues = points.map((point) => readChartPointNumber(point, 'volume'));
  const data: SmartChartData = { labels, values };

  if (ohlcRows.every((row): row is SmartChartOhlcPoint => row !== null)) {
    data.ohlc = ohlcRows;
  }
  if (volumeValues.some((value) => value !== null)) {
    data.volume = volumeValues.map((value) => value ?? 0);
  }

  return data;
}

function readFinancialSeries(financials: FinancialStatement, field: string): number[] | null {
  if (!isFinancialNumericField(field)) return null;
  return financials[field].map((value) => (isFiniteNumber(value) ? value : 0));
}

function buildFinancialsData(financials: FinancialStatement, fields: string): SmartChartData | null {
  if (financials.periods.length === 0) return null;

  const series = splitFields(fields, ['revenue']).flatMap((field): SmartChartSeries[] => {
    const values = readFinancialSeries(financials, field);
    return values ? [{ name: formatFieldLabel(field), values }] : [];
  });
  const firstSeries = series[0];
  if (!firstSeries) return null;

  return {
    labels: financials.periods,
    values: firstSeries.values,
    ...(series.length > 1 ? { series } : {}),
  };
}

function readTechnicalValue(technicals: TechnicalData, field: string): number | null {
  if (!isTechnicalNumericField(field)) return null;
  const value = technicals[field];
  return isFiniteNumber(value) ? value : null;
}

function buildTechnicalsData(technicals: TechnicalData, fields: string): SmartChartData | null {
  const rows = splitFields(fields, ['rsi', 'macd', 'macd_signal', 'adx']).flatMap((field) => {
    const value = readTechnicalValue(technicals, field);
    return value === null ? [] : [{ label: formatFieldLabel(field), value }];
  });

  if (rows.length === 0) return null;
  return {
    labels: rows.map((row) => row.label),
    values: rows.map((row) => row.value),
  };
}

function readPeerMetric(peer: PeerMetrics, field: string): number | null {
  if (!isPeerNumericField(field)) return null;
  const value = peer[field];
  return isFiniteNumber(value) ? value : null;
}

function buildPeersData(peers: PeerMetrics[], fields: string): SmartChartData | null {
  if (peers.length === 0) return null;

  const field = splitFields(fields, ['trailing_pe'])[0] ?? 'trailing_pe';
  return {
    labels: peers.map((peer) => peer.symbol || peer.name),
    values: peers.map((peer) => readPeerMetric(peer, field) ?? 0),
  };
}

function readValuationValue(valuation: ValuationData, field: string): number | null {
  if (!isValuationNumericField(field)) return null;
  const value = valuation[field];
  return isFiniteNumber(value) ? value : null;
}

function buildValuationData(valuation: ValuationData, fields: string): SmartChartData | null {
  const fieldList = splitFields(fields, []);
  if (fieldList.length === 0) return null;

  return {
    labels: fieldList.map(formatFieldLabel),
    values: fieldList.map((field) => readValuationValue(valuation, field) ?? 0),
  };
}

function buildNewsData(news: DashboardData['news'], fields: string): SmartChartData | null {
  const rows = splitFields(fields, ['market', 'impact']).flatMap((field) => {
    const value = news[field];
    return Array.isArray(value) ? [{ label: formatFieldLabel(field), value: value.length }] : [];
  });

  if (rows.length === 0) return null;
  return {
    labels: rows.map((row) => row.label),
    values: rows.map((row) => row.value),
  };
}

function readEarningsSeries(history: EarningsHistoryEntry[], field: string): number[] | null {
  if (!isEarningsNumericField(field)) return null;
  return history.map((entry) => {
    const value = entry[field];
    return isFiniteNumber(value) ? value : 0;
  });
}

function buildEarningsData(history: EarningsHistoryEntry[], fields: string): SmartChartData | null {
  if (history.length === 0) return null;

  const series = splitFields(fields, ['eps_actual']).flatMap((field): SmartChartSeries[] => {
    const values = readEarningsSeries(history, field);
    return values ? [{ name: formatFieldLabel(field), values }] : [];
  });
  const firstSeries = series[0];
  if (!firstSeries) return null;

  return {
    labels: history.map((entry) => entry.quarter),
    values: firstSeries.values,
    ...(series.length > 1 ? { series } : {}),
  };
}

type ReferenceReader = (dashboard: DashboardData, fields: string) => SmartChartData | null;

const readers: Record<string, ReferenceReader> = {
  peers: ({ peers }, fields) => peers?.peers ? buildPeersData(peers.peers, fields) : null,
  financials: ({ financials }, fields) => financials ? buildFinancialsData(financials, fields) : null,
  valuation: ({ valuation }, fields) => valuation ? buildValuationData(valuation, fields) : null,
  market_chart: ({ charts }, fields) => Array.isArray(charts?.market_chart) ? buildMarketChartData(charts.market_chart, fields) : null,
  technicals: ({ technicals }, fields) => technicals ? buildTechnicalsData(technicals, fields) : null,
  news: ({ news }, fields) => news ? buildNewsData(news, fields) : null,
  earnings: ({ earnings_history }, fields) => earnings_history ? buildEarningsData(earnings_history, fields) : null,
};

export function resolveRefData(source: string, fields: string, dashboard: DashboardData | null): SmartChartData | null {
  if (!dashboard || !Object.hasOwn(readers, source)) return null;
  try {
    return readers[source](dashboard, fields);
  } catch {
    // 旧会话的快照可能缺少完整列，跳过无法还原的独立图表。
    return null;
  }
}
