export const CHART_TYPES = [
  'bar',
  'line',
  'pie',
  'scatter',
  'gauge',
  'candlestick',
  'price_volume',
  'rs_line',
  'waterfall',
  'heatmap',
  'radar',
  'valuation_band',
  'bubble',
  'drawdown',
  'scenario',
] as const;

export type SmartChartType = (typeof CHART_TYPES)[number];

export interface SmartChartBlock {
  mode: 'inline' | 'ref';
  type: SmartChartType;
  title: string;
  /** 价格语义 inline 会被强制切换到真实行情通道，禁止消费模型数组。 */
  priceLike?: boolean;
  /** inline 图表可显式声明标的；也兼容 ticker 属性。 */
  symbol?: string;
  /** 行内图表的原始 JSON。 */
  dataJson?: string;
  /** 看板数据引用。 */
  source?: string;
  fields?: string;
  asOf?: string;
}

export type SmartChartOhlcPoint = [open: number, close: number, low: number, high: number];

export interface SmartChartSeries {
  name: string;
  values: number[];
  unit?: string;
}

export interface SmartChartBand {
  name: string;
  values: number[];
}

export interface SmartChartEvent {
  label: string;
  date?: string;
  index?: number;
  value?: number;
  kind?: string;
}

export interface SmartChartData {
  labels: string[];
  values: number[];
  unit?: string;
  series?: SmartChartSeries[];
  ohlc?: SmartChartOhlcPoint[];
  volume?: number[];
  bands?: SmartChartBand[];
  events?: SmartChartEvent[];
}

export const PRICE_CURRENCY_UNITS = new Set([
  '$',
  'usd',
  'us$',
  '美元',
  'hk$',
  'hkd',
  '港元',
  '¥',
  '￥',
  'cny',
  'rmb',
  '人民币',
  '元',
  '€',
  'eur',
  '£',
  'gbp',
]);
