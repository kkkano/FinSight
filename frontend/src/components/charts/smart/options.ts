import type { ChartTheme } from '../../../hooks/useChartTheme';
import type { SmartChartData, SmartChartType } from './types';
import { buildBarOption, buildLineOption, buildPieOption, buildScatterOption, buildGaugeOption } from './basic';
import { buildCandlestickOption, buildPriceVolumeOption, buildRsLineOption, buildDrawdownOption } from './market';
import { buildWaterfallOption, buildHeatmapOption, buildRadarOption, buildBubbleOption } from './comparison';
import { buildValuationBandOption, buildScenarioOption } from './valuation';

type ChartBuilder = (data: SmartChartData, title: string, theme: ChartTheme) => Record<string, unknown> | null;

const builders: Record<SmartChartType, ChartBuilder> = {
  bar: buildBarOption,
  line: buildLineOption,
  pie: buildPieOption,
  scatter: buildScatterOption,
  gauge: buildGaugeOption,
  candlestick: buildCandlestickOption,
  price_volume: buildPriceVolumeOption,
  rs_line: buildRsLineOption,
  waterfall: buildWaterfallOption,
  heatmap: buildHeatmapOption,
  radar: buildRadarOption,
  valuation_band: buildValuationBandOption,
  bubble: buildBubbleOption,
  drawdown: buildDrawdownOption,
  scenario: buildScenarioOption,
};

export function buildOption(type: SmartChartType, data: SmartChartData, title: string, theme: ChartTheme) {
  return Object.hasOwn(builders, type) ? builders[type](data, title, theme) : null;
}

const DENSE_SERIES_TYPES = new Set<SmartChartType>([
  'line',
  'candlestick',
  'price_volume',
  'rs_line',
  'valuation_band',
  'drawdown',
]);

function getSmartChartPointCount(data: SmartChartData): number {
  return Math.max(
    data.labels.length,
    data.values.length,
    data.ohlc?.length ?? 0,
    data.volume?.length ?? 0,
    ...(data.series?.map((series) => series.values.length) ?? [0]),
    ...(data.bands?.map((band) => band.values.length) ?? [0]),
  );
}

export function getSmartChartRenderer(type: SmartChartType, data: SmartChartData): 'canvas' | 'svg' {
  return DENSE_SERIES_TYPES.has(type) && getSmartChartPointCount(data) > 200 ? 'canvas' : 'svg';
}
