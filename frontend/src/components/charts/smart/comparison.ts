import type { ChartTheme } from '../../../hooks/useChartTheme';
import type { SmartChartData } from './types';
import {
  FINANCIAL_CHART_COLORS, buildSmartChartTitle, buildAxisTooltip, buildCategoryAxis, buildValueAxis, alignValues,
} from './shared';

export function buildWaterfallOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (!data.labels.length || !data.values.length) return null;

  let cumulative = 0;
  const helper: number[] = [];
  const deltas = alignValues(data.values, data.labels.length);
  const bars = deltas.map((delta) => {
    const start = cumulative;
    cumulative += delta;
    helper.push(delta >= 0 ? start : cumulative);
    return Math.abs(delta);
  });

  return {
    tooltip: {
      ...buildAxisTooltip(theme, 'shadow'),
      formatter: (params: Array<{ seriesName: string; axisValue: string; value: number }>) => {
        const row = params.find((item) => item.seriesName === '变动');
        const index = data.labels.indexOf(row?.axisValue ?? '');
        const value = deltas[index] ?? 0;
        const sign = value >= 0 ? '+' : '';
        return `<b>${row?.axisValue ?? ''}</b><br/>变动: ${sign}${value.toFixed(2)}${data.unit ?? ''}`;
      },
    },
    grid: { left: 50, right: 16, top: 34, bottom: 28 },
    title: buildSmartChartTitle(title, theme),
    xAxis: buildCategoryAxis(data.labels, theme, data.labels.length > 8 ? 30 : 0),
    yAxis: buildValueAxis(theme, data.unit),
    series: [
      {
        name: '占位',
        type: 'bar',
        stack: 'waterfall',
        silent: true,
        itemStyle: { color: 'rgba(0,0,0,0)', borderColor: 'rgba(0,0,0,0)' },
        emphasis: { itemStyle: { color: 'rgba(0,0,0,0)' } },
        data: helper,
      },
      {
        name: '变动',
        type: 'bar',
        stack: 'waterfall',
        data: bars.map((value, index) => ({
          value,
          itemStyle: {
            color: deltas[index] >= 0 ? theme.success : theme.danger,
            borderRadius: deltas[index] >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3],
          },
        })),
        barMaxWidth: 36,
        label: {
          show: true,
          position: 'top',
          color: theme.muted,
          fontSize: 9,
          formatter: (params: { dataIndex: number }) => {
            const value = deltas[params.dataIndex] ?? 0;
            if (Math.abs(value) < 0.01) return '';
            return `${value >= 0 ? '+' : ''}${value.toFixed(1)}`;
          },
        },
      },
    ],
  };
}

export function buildHeatmapOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (!data.series?.length) return null;

  const matrix = data.series.flatMap((series, rowIndex) =>
    alignValues(series.values, data.labels.length).map((value, columnIndex) => [columnIndex, rowIndex, value])
  );
  if (!matrix.length) return null;

  const values = matrix.map((entry) => entry[2]);
  const min = Math.min(...values);
  const max = Math.max(...values);

  return {
    tooltip: {
      trigger: 'item' as const,
      backgroundColor: theme.tooltipBackground,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText, fontSize: 11 },
      formatter: (params: { value: [number, number, number] }) => {
        const [columnIndex, rowIndex, value] = params.value;
        return `<b>${data.series?.[rowIndex]?.name ?? ''}</b><br/>${data.labels[columnIndex] ?? ''}: ${value.toFixed(2)}${data.unit ?? ''}`;
      },
    },
    title: buildSmartChartTitle(title, theme),
    grid: { left: 64, right: 18, top: 34, bottom: 42 },
    xAxis: buildCategoryAxis(data.labels, theme, data.labels.length > 8 ? 30 : 0),
    yAxis: {
      type: 'category' as const,
      data: data.series.map((series) => series.name),
      axisLabel: { color: theme.muted, fontSize: 10 },
      axisLine: { lineStyle: { color: theme.border } },
      axisTick: { show: false },
      splitLine: { show: false },
    },
    visualMap: {
      min,
      max,
      calculable: true,
      orient: 'horizontal' as const,
      left: 'center',
      bottom: 0,
      itemHeight: 70,
      itemWidth: 8,
      textStyle: { color: theme.muted, fontSize: 9 },
      inRange: { color: [theme.danger, theme.warning, theme.success] },
    },
    series: [{
      name: title || '热力',
      type: 'heatmap',
      data: matrix,
      label: {
        show: data.labels.length <= 8 && data.series.length <= 5,
        color: theme.text,
        fontSize: 9,
      },
      emphasis: {
        itemStyle: { shadowBlur: 8, shadowColor: theme.primarySoft },
      },
    }],
  };
}

export function buildRadarOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (data.labels.length < 3 || data.values.length < 3) return null;

  const radarSeries = data.series?.length
    ? data.series
    : [{ name: title || '指标', values: data.values }];
  const alignedSeries = radarSeries.map((series) => ({
    name: series.name,
    values: alignValues(series.values, data.labels.length),
  }));
  const indicators = data.labels.map((label, index) => {
    const maxValue = Math.max(
      ...alignedSeries.map((series) => Math.abs(series.values[index] ?? 0)),
      Math.abs(data.values[index] ?? 0),
      1,
    );
    return { name: label, max: maxValue * 1.2 };
  });
  const colors = FINANCIAL_CHART_COLORS(theme);

  return {
    tooltip: {
      trigger: 'item' as const,
      backgroundColor: theme.tooltipBackground,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText, fontSize: 11 },
    },
    title: buildSmartChartTitle(title, theme),
    legend: data.series?.length
      ? {
        bottom: 0,
        textStyle: { color: theme.muted, fontSize: 10 },
        itemWidth: 10,
        itemHeight: 6,
      }
      : undefined,
    radar: {
      center: ['50%', '55%'],
      radius: '62%',
      indicator: indicators,
      axisName: { color: theme.muted, fontSize: 10 },
      axisLine: { lineStyle: { color: theme.border } },
      splitLine: { lineStyle: { color: theme.grid } },
      splitArea: {
        areaStyle: { color: [theme.splitAreaA, theme.splitAreaB] },
      },
    },
    series: [{
      type: 'radar',
      data: alignedSeries.map((series, index) => ({
        name: series.name,
        value: series.values,
        areaStyle: { color: index === 0 ? theme.primaryFaint : undefined },
        lineStyle: { color: colors[index % colors.length], width: 2 },
        itemStyle: { color: colors[index % colors.length] },
      })),
    }],
  };
}

export function buildBubbleOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (!data.series || data.series.length < 2) return null;

  const xValues = data.series.length >= 3
    ? alignValues(data.series[0].values, data.labels.length)
    : alignValues(data.values, data.labels.length);
  const ySeries = data.series.length >= 3 ? data.series[1] : data.series[0];
  const sizeSeries = data.series.length >= 3 ? data.series[2] : data.series[1];
  if (!ySeries || !sizeSeries) return null;

  const yValues = alignValues(ySeries.values, data.labels.length);
  const sizeValues = alignValues(sizeSeries.values, data.labels.length);
  const maxSize = Math.max(...sizeValues.map(Math.abs), 1);
  const bubbleData = data.labels.map((label, index) => [
    xValues[index] ?? 0,
    yValues[index] ?? 0,
    sizeValues[index] ?? 0,
    label,
  ]);

  return {
    tooltip: {
      trigger: 'item' as const,
      backgroundColor: theme.tooltipBackground,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText, fontSize: 11 },
      formatter: (params: { value: [number, number, number, string] }) => {
        const [xValue, yValue, sizeValue, label] = params.value;
        const xName = data.series && data.series.length >= 3 ? data.series[0]?.name : 'X';
        return `<b>${label}</b><br/>${xName}: ${xValue.toFixed(2)}<br/>${ySeries.name}: ${yValue.toFixed(2)}<br/>${sizeSeries.name}: ${sizeValue.toFixed(2)}`;
      },
    },
    title: buildSmartChartTitle(title, theme),
    grid: { left: 50, right: 18, top: 34, bottom: 28 },
    xAxis: {
      ...buildValueAxis(theme),
      name: data.series.length >= 3 ? data.series[0]?.name : '',
      nameTextStyle: { color: theme.muted, fontSize: 10 },
    },
    yAxis: {
      ...buildValueAxis(theme),
      name: ySeries.name,
      nameTextStyle: { color: theme.muted, fontSize: 10 },
    },
    series: [{
      name: title || '气泡',
      type: 'scatter',
      data: bubbleData,
      symbolSize: (value: [number, number, number]) => 8 + (Math.abs(value[2]) / maxSize) * 28,
      itemStyle: {
        color: theme.primary,
        opacity: 0.72,
        borderColor: theme.tooltipBackground,
        borderWidth: 1,
      },
      label: {
        show: data.labels.length <= 10,
        formatter: (params: { value: [number, number, number, string] }) => params.value[3],
        color: theme.muted,
        fontSize: 9,
        position: 'top',
      },
    }],
  };
}
