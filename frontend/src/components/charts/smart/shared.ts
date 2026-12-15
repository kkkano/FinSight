import type { ChartTheme } from '../../../hooks/useChartTheme';
import type { SmartChartEvent, SmartChartBand } from './types';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function formatSmartChartValue(value: unknown, unit?: string): string {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return String(value ?? '');
  const formatted = new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  }).format(numeric);
  const normalizedUnit = String(unit ?? '').trim();
  const loweredUnit = normalizedUnit.toLowerCase();
  if (!normalizedUnit) return formatted;
  if (normalizedUnit === '%' || loweredUnit === 'percent') return `${formatted}%`;
  if (['$', 'usd', 'us$', '美元'].includes(loweredUnit)) return `$${formatted}`;
  if (['hk$', 'hkd', '港元'].includes(loweredUnit)) return `HK$${formatted}`;
  if (['¥', '￥', 'cny', 'rmb', '人民币', '元'].includes(loweredUnit)) return `¥${formatted}`;
  if (['€', 'eur'].includes(loweredUnit)) return `€${formatted}`;
  if (['£', 'gbp'].includes(loweredUnit)) return `£${formatted}`;
  return `${formatted}${normalizedUnit}`;
}

export const FINANCIAL_CHART_COLORS = (theme: ChartTheme) => theme.colorPalette;

export function buildSmartChartTitle(title: string, theme: ChartTheme) {
  return {
    text: title,
    left: 'center',
    textStyle: { color: theme.text, fontSize: 12, fontWeight: 500 },
  };
}

export function buildAxisTooltip(theme: ChartTheme, axisPointerType: 'line' | 'cross' | 'shadow' = 'line') {
  return {
    trigger: 'axis' as const,
    confine: true,
    axisPointer: {
      type: axisPointerType,
      lineStyle: { color: theme.crosshair, width: 1, type: 'dashed' },
      crossStyle: { color: theme.crosshair, width: 1, type: 'dashed' },
    },
    backgroundColor: theme.tooltipBackground,
    borderColor: theme.tooltipBorder,
    textStyle: { color: theme.tooltipText, fontSize: 13 },
  };
}

export function buildCategoryAxis(labels: string[], theme: ChartTheme, rotate = 0) {
  const dateLabels = labels.every((label) => /^\d{4}-\d{2}-\d{2}/.test(label));
  return {
    type: 'category' as const,
    data: labels,
    axisLabel: {
      color: theme.textSecondary,
      fontSize: 12,
      rotate: dateLabels ? 0 : rotate,
      interval: 'auto' as const,
      hideOverlap: true,
      margin: 12,
      ...(dateLabels ? { formatter: (value: string) => value.slice(5, 10) } : {}),
    },
    axisLine: { lineStyle: { color: theme.border } },
    axisTick: { show: false, alignWithLabel: true },
    splitLine: { show: false },
  };
}

export function buildValueAxis(theme: ChartTheme, unit?: string, scale = false) {
  return {
    type: 'value' as const,
    scale,
    axisLabel: {
      color: theme.textSecondary,
      fontSize: 12,
      formatter: unit ? `{value}${unit}` : '{value}',
    },
    splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
  };
}

export function buildDataZoom(theme: ChartTheme, xAxisIndex: number | number[] = 0) {
  return [
    { type: 'inside' as const, xAxisIndex, start: 60, end: 100 },
    {
      type: 'slider' as const,
      xAxisIndex,
      bottom: 4,
      height: 22,
      borderColor: theme.border,
      fillerColor: theme.sliderFiller,
      handleStyle: { color: theme.primary },
      showDetail: false,
      textStyle: { color: theme.textSecondary, fontSize: 12 },
    },
  ];
}

export function alignValues(values: number[], length: number): number[] {
  return Array.from({ length }, (_, index) => values[index] ?? 0);
}

function firstNonZeroValue(values: number[]): number | null {
  const value = values.find((entry) => Number.isFinite(entry) && entry !== 0);
  return value === undefined ? null : value;
}

export function normalizeToBase100(values: number[]): number[] | null {
  const base = firstNonZeroValue(values);
  if (base === null) return null;
  return values.map((value) => (value / base) * 100);
}

export function calculateDrawdownValues(values: number[]): number[] {
  const alreadyDrawdown = values.every((value) => value <= 0);
  if (alreadyDrawdown) return values;

  let runningPeak = values[0] ?? 0;
  return values.map((value) => {
    runningPeak = Math.max(runningPeak, value);
    if (runningPeak === 0) return 0;
    return ((value - runningPeak) / runningPeak) * 100;
  });
}

export function getBandRange(bands: SmartChartBand[], labelsLength: number): { lower: number[]; spread: number[] } | null {
  if (bands.length < 2) return null;

  const lower: number[] = [];
  const spread: number[] = [];
  for (let index = 0; index < labelsLength; index += 1) {
    const values = bands
      .map((band) => band.values[index])
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (values.length < 2) return null;

    const min = Math.min(...values);
    const max = Math.max(...values);
    lower.push(min);
    spread.push(max - min);
  }

  return { lower, spread };
}

export function buildEventMarkPoints(
  events: SmartChartEvent[] | undefined,
  labels: string[],
  fallbackValues: number[],
  theme: ChartTheme,
) {
  if (!events?.length) return undefined;

  const points = events.flatMap((event) => {
    const index = event.index !== undefined
      ? Math.trunc(event.index)
      : event.date
        ? labels.indexOf(event.date)
        : -1;
    if (index < 0 || index >= labels.length) return [];

    const value = event.value ?? fallbackValues[index] ?? 0;
    const color = event.kind === 'risk'
      ? theme.danger
      : event.kind === 'catalyst'
        ? theme.success
        : theme.warning;

    return [{
      name: event.label,
      coord: [labels[index], value],
      value: event.label,
      itemStyle: { color },
      label: { formatter: event.label, color: theme.text, fontSize: 9 },
    }];
  });

  return points.length > 0
    ? { symbolSize: 36, data: points }
    : undefined;
}
