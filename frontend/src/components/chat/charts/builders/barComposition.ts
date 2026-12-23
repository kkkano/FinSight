import type { EChartsOption } from 'echarts';
import type { ResearchArtifact } from '../../../../types/runtime';
import { CHART_FONT_FAMILY, type FinancialChartTheme } from '../theme';

type ChartRow = Record<string, unknown>;

export interface BarCompositionBuildInput {
  artifact: ResearchArtifact;
  rows: ChartRow[];
  labels: string[];
  theme: FinancialChartTheme;
}

/**
 * 构建财报柱状图（bar）、堆叠收入构成图（stacked_bar）以及占比饼图/环图（pie / donut）。
 */
export function buildBarCompositionOption({
  artifact,
  rows,
  labels,
  theme,
}: BarCompositionBuildInput): EChartsOption | null {
  const spec = artifact.spec;
  const seriesSpecs = spec?.series ?? [];
  if (!rows.length || !seriesSpecs.length) return null;

  const chartType = String(spec?.chart_type || 'bar');

  if (chartType === 'pie' || chartType === 'donut') {
    const primary = seriesSpecs[0];
    const pieData = rows
      .map((row, idx) => {
        const value = row[primary.field];
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        return { name: labels[idx] || `#${idx + 1}`, value };
      })
      .filter((item): item is { name: string; value: number } => item !== null);
    if (!pieData.length) return null;

    return {
      color: [theme.accent, theme.indicatorAmber, theme.teal, theme.violet, theme.up, theme.down, theme.muted],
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
        formatter: `{b}：{c}${primary.unit ? ` ${primary.unit}` : ''} ({d}%)`,
      },
      legend: {
        bottom: 0,
        textStyle: { color: theme.muted, fontSize: 12 },
      },
      series: [
        {
          name: primary.name || primary.field,
          type: 'pie',
          radius: chartType === 'donut' ? ['46%', '72%'] : '68%',
          center: ['50%', '44%'],
          itemStyle: { borderColor: theme.background, borderWidth: 2 },
          label: { color: theme.copy, fontSize: 11, formatter: '{b} {d}%' },
          data: pieData,
        },
      ],
    } as EChartsOption;
  }

  const isStacked = chartType === 'stacked_bar';
  const barColors = [theme.accent, theme.indicatorAmber, theme.teal, theme.violet, theme.up, theme.down];

  return {
    color: barColors,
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
    legend: {
      top: 0,
      left: 0,
      textStyle: { color: theme.muted, fontSize: 12 },
    },
    grid: { top: 34, left: 12, right: 56, bottom: 28, containLabel: false },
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
      name: seriesSpecs[0]?.unit || '',
      nameTextStyle: { color: theme.faint, fontSize: 11 },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.faint, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
    },
    series: seriesSpecs.map((item, idx) => ({
      name: item.name || item.field,
      type: 'bar',
      ...(isStacked ? { stack: 'total' } : {}),
      barMaxWidth: 34,
      itemStyle: {
        color: barColors[idx % barColors.length],
        borderRadius: isStacked ? 0 : [4, 4, 0, 0],
      },
      data: rows.map((row) =>
        typeof row[item.field] === 'number' && Number.isFinite(row[item.field] as number)
          ? (row[item.field] as number)
          : null,
      ),
    })),
  } as EChartsOption;
}
