import type { ChartTheme } from '../../../hooks/useChartTheme';
import type { SmartChartData } from './types';
import { PRICE_CURRENCY_UNITS } from './types';
import {
  isRecord, formatSmartChartValue,
} from './shared';

export function buildBarOption(data: SmartChartData, title: string, theme: ChartTheme) {
  return {
    tooltip: {
      trigger: 'axis' as const,
      backgroundColor: theme.tooltipBackground,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText, fontSize: 11 },
    },
    grid: { left: 48, right: 16, top: 32, bottom: 24 },
    title: {
      text: title,
      left: 'center',
      textStyle: { color: theme.text, fontSize: 12, fontWeight: 500 },
    },
    xAxis: {
      type: 'category' as const,
      data: data.labels,
      axisLabel: { color: theme.muted, fontSize: 10, rotate: data.labels.length > 6 ? 30 : 0 },
      axisLine: { lineStyle: { color: theme.border } },
    },
    yAxis: {
      type: 'value' as const,
      axisLabel: {
        color: theme.muted,
        fontSize: 9,
        formatter: data.unit ? `{value}${data.unit}` : '{value}',
      },
      splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
    },
    series: [{
      type: 'bar',
      data: data.values.map((v, i) => ({
        value: v,
        itemStyle: { color: i === 0 ? theme.primary : theme.primarySoft, borderRadius: [3, 3, 0, 0] },
      })),
      barMaxWidth: 40,
    }],
  };
}

export function buildLineOption(
  data: SmartChartData,
  title: string,
  theme: ChartTheme,
  fillArea = true,
) {
  const formatValue = (value: unknown) => formatSmartChartValue(value, data.unit);
  const isPriceSeries = PRICE_CURRENCY_UNITS.has(String(data.unit ?? '').trim().toLowerCase());
  return {
    tooltip: {
      trigger: 'axis' as const,
      backgroundColor: theme.tooltipBackground,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText, fontSize: 11 },
      formatter: (params: unknown) => {
        const rows = Array.isArray(params) ? params : [params];
        const first = rows.find(isRecord);
        const axisLabel = first && (first.axisValueLabel ?? first.axisValue);
        const lines = axisLabel === undefined ? [] : [String(axisLabel)];
        for (const row of rows) {
          if (!isRecord(row)) continue;
          const rawValue = Array.isArray(row.value) ? row.value.at(-1) : row.value;
          const marker = typeof row.marker === 'string' ? row.marker : '';
          const name = typeof row.seriesName === 'string' && row.seriesName.trim() ? `${row.seriesName}: ` : '';
          lines.push(`${marker}${name}${formatValue(rawValue)}`);
        }
        return lines.join('<br/>');
      },
    },
    grid: { left: 48, right: 16, top: 32, bottom: 24 },
    title: {
      text: title,
      left: 'center',
      textStyle: { color: theme.text, fontSize: 12, fontWeight: 500 },
    },
    xAxis: {
      type: 'category' as const,
      data: data.labels,
      axisLabel: { color: theme.muted, fontSize: 10 },
      axisLine: { lineStyle: { color: theme.border } },
    },
    yAxis: {
      type: 'value' as const,
      scale: isPriceSeries,
      axisLabel: { color: theme.muted, fontSize: 9, formatter: formatValue },
      splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
    },
    series: [{
      type: 'line',
      data: data.values,
      smooth: true,
      showSymbol: true,
      symbolSize: 5,
      lineStyle: { color: theme.primary, width: 2 },
      itemStyle: { color: theme.primary },
      areaStyle: fillArea ? { opacity: 0.1 } : undefined,
    }],
  };
}

export function buildPieOption(data: SmartChartData, title: string, theme: ChartTheme) {
  const pieData = data.labels.map((label, i) => ({
    name: label,
    value: data.values[i],
  }));

  const colors = theme.colorPalette;

  return {
    tooltip: {
      trigger: 'item' as const,
      backgroundColor: theme.tooltipBackground,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText, fontSize: 11 },
    },
    title: {
      text: title,
      left: 'center',
      textStyle: { color: theme.text, fontSize: 12, fontWeight: 500 },
    },
    series: [{
      type: 'pie',
      radius: ['35%', '65%'],
      center: ['50%', '55%'],
      data: pieData,
      label: {
        color: theme.muted,
        fontSize: 10,
        formatter: '{b}: {d}%',
      },
      itemStyle: {
        borderColor: theme.tooltipBackground,
        borderWidth: 2,
      },
      color: colors,
    }],
  };
}

export function buildScatterOption(data: SmartChartData, title: string, theme: ChartTheme) {
  // For scatter, values are treated as Y coords, labels as X
  const scatterData = data.labels.map((_, i) => [i, data.values[i]]);

  return {
    tooltip: {
      trigger: 'item' as const,
      backgroundColor: theme.tooltipBackground,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText, fontSize: 11 },
      formatter: (p: { dataIndex: number; value: [number, number] }) =>
        `${data.labels[p.dataIndex]}: ${p.value[1]}`,
    },
    grid: { left: 48, right: 16, top: 32, bottom: 24 },
    title: {
      text: title,
      left: 'center',
      textStyle: { color: theme.text, fontSize: 12, fontWeight: 500 },
    },
    xAxis: {
      type: 'category' as const,
      data: data.labels,
      axisLabel: { color: theme.muted, fontSize: 10 },
      axisLine: { lineStyle: { color: theme.border } },
    },
    yAxis: {
      type: 'value' as const,
      axisLabel: { color: theme.muted, fontSize: 9 },
      splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
    },
    series: [{
      type: 'scatter',
      data: scatterData,
      symbolSize: 12,
      itemStyle: { color: theme.primary, opacity: 0.8 },
    }],
  };
}

export function buildGaugeOption(data: SmartChartData, title: string, theme: ChartTheme) {
  const value = data.values[0] ?? 0;
  const label = data.labels[0] ?? '';

  return {
    title: {
      text: title,
      left: 'center',
      textStyle: { color: theme.text, fontSize: 12, fontWeight: 500 },
    },
    series: [{
      type: 'gauge',
      startAngle: 200,
      endAngle: -20,
      min: 0,
      max: 100,
      detail: {
        valueAnimation: true,
        formatter: `{value}${data.unit ?? ''}`,
        fontSize: 16,
        color: theme.text,
        offsetCenter: [0, '60%'],
      },
      data: [{ value, name: label }],
      axisLine: {
        lineStyle: {
          width: 12,
          color: [
            [0.3, theme.danger],
            [0.7, theme.warning],
            [1, theme.success],
          ],
        },
      },
      pointer: { itemStyle: { color: theme.primary } },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false },
      title: { show: true, offsetCenter: [0, '80%'], fontSize: 11, color: theme.muted },
    }],
  };
}
