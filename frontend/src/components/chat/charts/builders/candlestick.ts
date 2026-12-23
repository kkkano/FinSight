import type { EChartsOption } from 'echarts';
import type { ResearchArtifact } from '../../../../types/runtime';
import { CHART_FONT_FAMILY, type FinancialChartTheme } from '../theme';

type ChartRow = Record<string, unknown>;

export interface CandlestickBuildInput {
  artifact: ResearchArtifact;
  rows: ChartRow[];
  labels: string[];
  theme: FinancialChartTheme;
}

/**
 * 构建 K 线与可选均线（MA20 / MA50 等）叠加图表，完整支持国际/A股涨跌配色。
 */
export function buildCandlestickOption({
  artifact,
  rows,
  labels,
  theme,
}: CandlestickBuildInput): EChartsOption | null {
  const spec = artifact.spec;
  if (!rows.length || !spec) return null;

  const dateLabels = labels.every((label) => /^\d{4}-\d{2}-\d{2}/.test(label));
  const ohlcData = rows.map((row) =>
    ['open', 'close', 'low', 'high'].map((key) =>
      typeof row[key] === 'number' && Number.isFinite(row[key] as number) ? (row[key] as number) : null,
    ),
  );

  // 允许在 candlestick 之外叠加 MA20 / MA50 等均线序列
  const ohlcFields = new Set(['open', 'close', 'high', 'low', 'volume']);
  const overlays = (spec.series ?? []).filter((item) => !ohlcFields.has(item.field));
  const overlayColors = [theme.indicatorAmber, theme.accent, theme.teal, theme.violet];

  const series: Array<Record<string, unknown>> = [
    {
      name: 'K线',
      type: 'candlestick',
      data: ohlcData,
      itemStyle: {
        color: theme.up,
        color0: theme.down,
        borderColor: theme.up,
        borderColor0: theme.down,
      },
    },
    ...overlays.map((item, idx) => ({
      name: item.name || item.field,
      type: 'line',
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 1.5, color: overlayColors[idx % overlayColors.length] },
      itemStyle: { color: overlayColors[idx % overlayColors.length] },
      data: rows.map((row) =>
        typeof row[item.field] === 'number' && Number.isFinite(row[item.field] as number)
          ? (row[item.field] as number)
          : null,
      ),
    })),
  ];

  return {
    color: theme.palette,
    backgroundColor: 'transparent',
    animation: false,
    textStyle: { color: theme.copy, fontFamily: CHART_FONT_FAMILY },
    tooltip: {
      trigger: 'axis',
      renderMode: 'richText',
      confine: true,
      backgroundColor: theme.solid,
      borderColor: theme.border,
      borderWidth: 1,
      textStyle: { color: theme.fg, fontSize: 12, fontFamily: CHART_FONT_FAMILY },
      axisPointer: { type: 'cross', lineStyle: { color: theme.faint, type: 'dashed' } },
    },
    legend: {
      top: 0,
      left: 0,
      textStyle: { color: theme.muted, fontSize: 12 },
    },
    grid: { top: 32, left: 12, right: 54, bottom: 28 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.faint,
        fontSize: 11,
        formatter: dateLabels ? (value: string) => value.slice(5, 10) : undefined,
      },
    },
    yAxis: {
      type: spec.scale === 'log' ? 'log' : 'value',
      position: 'right',
      scale: true,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.faint, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
    },
    ...(rows.length > 90 ? { dataZoom: [{ type: 'inside' }] } : {}),
    series,
  } as EChartsOption;
}
