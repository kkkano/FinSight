import type { EChartsOption } from 'echarts';
import type { ResearchArtifact } from '../../../../types/runtime';
import { CHART_FONT_FAMILY, type FinancialChartTheme } from '../theme';

type ChartRow = Record<string, unknown>;
type ChartAnnotation = NonNullable<NonNullable<ResearchArtifact['spec']>['annotations']>[number];

export interface DistributionBuildInput {
  artifact: ResearchArtifact;
  rows: ChartRow[];
  labels: string[];
  annotations: ChartAnnotation[];
  theme: FinancialChartTheme;
}

/**
 * 构建收益率分布直方图（histogram + 均值/分位参考线）与散点图（scatter）。
 */
export function buildDistributionOption({
  artifact,
  rows,
  labels,
  annotations,
  theme,
}: DistributionBuildInput): EChartsOption | null {
  const spec = artifact.spec;
  const seriesSpecs = spec?.series ?? [];
  if (!rows.length || !seriesSpecs.length) return null;

  const chartType = String(spec?.chart_type || 'histogram');
  const refMarks = annotations.filter((item) => typeof item.value === 'number' && Number.isFinite(item.value));

  if (chartType === 'scatter') {
    return {
      color: [theme.accent, theme.indicatorAmber, theme.teal, theme.violet],
      backgroundColor: 'transparent',
      animation: false,
      textStyle: { color: theme.copy, fontFamily: CHART_FONT_FAMILY },
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        backgroundColor: theme.solid,
        borderColor: theme.border,
        textStyle: { color: theme.fg, fontSize: 12 },
      },
      legend: { top: 0, left: 0, textStyle: { color: theme.muted, fontSize: 12 } },
      grid: { top: 34, left: 16, right: 54, bottom: 28 },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: theme.border } },
        axisLabel: { color: theme.faint, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        position: 'right',
        scale: true,
        axisLabel: { color: theme.faint, fontSize: 11 },
        splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
      },
      series: seriesSpecs.map((item) => ({
        name: item.name || item.field,
        type: 'scatter',
        symbolSize: 7,
        data: rows.map((row) =>
          typeof row[item.field] === 'number' && Number.isFinite(row[item.field] as number)
            ? (row[item.field] as number)
            : null,
        ),
      })),
    } as EChartsOption;
  }

  const primary = seriesSpecs[0];
  return {
    color: [theme.accent],
    backgroundColor: 'transparent',
    animation: false,
    textStyle: { color: theme.copy, fontFamily: CHART_FONT_FAMILY },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      renderMode: 'richText',
      confine: true,
      backgroundColor: theme.solid,
      borderColor: theme.border,
      textStyle: { color: theme.fg, fontSize: 12 },
    },
    grid: { top: 28, left: 14, right: 52, bottom: 28 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: theme.border } },
      axisTick: { show: false },
      axisLabel: { color: theme.faint, fontSize: 11 },
    },
    yAxis: {
      type: 'value',
      position: 'right',
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.faint, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
    },
    series: [
      {
        name: primary.name || primary.field,
        type: 'bar',
        barCategoryGap: '8%',
        itemStyle: { color: theme.accent, borderRadius: [3, 3, 0, 0] },
        data: rows.map((row) =>
          typeof row[primary.field] === 'number' && Number.isFinite(row[primary.field] as number)
            ? (row[primary.field] as number)
            : null,
        ),
        ...(refMarks.length
          ? {
              markLine: {
                silent: true,
                symbol: ['none', 'none'],
                lineStyle: { color: theme.indicatorAmber, type: 'dashed' },
                label: { color: theme.muted, fontSize: 11 },
                data: refMarks.map((item) => ({ name: item.label || '', xAxis: String(item.value) })),
              },
            }
          : {}),
      },
    ],
  } as EChartsOption;
}
