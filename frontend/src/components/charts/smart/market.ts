import type { ChartTheme } from '../../../hooks/useChartTheme';
import type { SmartChartData } from './types';
import {
  formatSmartChartValue, FINANCIAL_CHART_COLORS, buildSmartChartTitle, buildAxisTooltip, buildCategoryAxis, buildValueAxis, buildDataZoom, alignValues, normalizeToBase100, calculateDrawdownValues, buildEventMarkPoints,
} from './shared';

export function buildCandlestickOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (!data.ohlc?.length || data.ohlc.length !== data.labels.length) return null;

  const closeValues = data.ohlc.map((row) => row[1]);
  const eventMarkPoints = buildEventMarkPoints(data.events, data.labels, closeValues, theme);

  return {
    animation: false,
    tooltip: buildAxisTooltip(theme, 'cross'),
    grid: { left: 52, right: 16, top: 34, bottom: data.labels.length > 24 ? 66 : 36 },
    title: buildSmartChartTitle(title, theme),
    xAxis: buildCategoryAxis(data.labels, theme, data.labels.length > 8 ? 30 : 0),
    yAxis: buildValueAxis(theme, data.unit, true),
    dataZoom: data.labels.length > 24 ? buildDataZoom(theme) : undefined,
    series: [{
      name: title || 'K线',
      type: 'candlestick',
      data: data.ohlc,
      itemStyle: {
        color: theme.success,
        color0: theme.danger,
        borderColor: theme.success,
        borderColor0: theme.danger,
      },
      ...(eventMarkPoints ? { markPoint: eventMarkPoints } : {}),
    }],
  };
}

export function buildPriceVolumeOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (!data.volume?.length || data.volume.length !== data.labels.length) return null;

  const hasOhlc = data.ohlc?.length === data.labels.length;
  const priceValues = hasOhlc ? data.ohlc?.map((row) => row[1]) ?? [] : alignValues(data.values, data.labels.length);
  if (priceValues.length !== data.labels.length) return null;

  const eventMarkPoints = buildEventMarkPoints(data.events, data.labels, priceValues, theme);
  const priceSeries = hasOhlc
    ? {
      name: '价格',
      type: 'candlestick',
      data: data.ohlc,
      xAxisIndex: 0,
      yAxisIndex: 0,
      itemStyle: {
        color: theme.success,
        color0: theme.danger,
        borderColor: theme.success,
        borderColor0: theme.danger,
      },
      ...(eventMarkPoints ? { markPoint: eventMarkPoints } : {}),
    }
    : {
      name: '价格',
      type: 'line',
      data: priceValues,
      xAxisIndex: 0,
      yAxisIndex: 0,
      smooth: true,
      showSymbol: false,
      lineStyle: { color: theme.primary, width: 2 },
      itemStyle: { color: theme.primary },
      areaStyle: { color: theme.primaryFaint },
      ...(eventMarkPoints ? { markPoint: eventMarkPoints } : {}),
    };

  return {
    animation: false,
    tooltip: buildAxisTooltip(theme, 'cross'),
    title: buildSmartChartTitle(title, theme),
    grid: [
      { left: 52, right: 18, top: 24, bottom: '36%' },
      { left: 52, right: 18, top: '68%', bottom: data.labels.length > 24 ? 66 : 36 },
    ],
    xAxis: [
      {
        ...buildCategoryAxis(data.labels, theme, 0),
        boundaryGap: false,
        gridIndex: 0,
        axisLabel: { show: false },
      },
      {
        ...buildCategoryAxis(data.labels, theme, data.labels.length > 8 ? 30 : 0),
        gridIndex: 1,
      },
    ],
    yAxis: [
      { ...buildValueAxis(theme, data.unit, true), gridIndex: 0 },
      {
        ...buildValueAxis(theme),
        gridIndex: 1,
        min: 0,
        splitNumber: 2,
        name: '成交量',
        nameGap: 12,
        nameTextStyle: { color: theme.textSecondary, fontSize: 12, align: 'left' },
        axisLabel: {
          color: theme.textSecondary,
          fontSize: 12,
          formatter: (value: number) => {
            if (value >= 1_000_000_000) return `${formatSmartChartValue(value / 1_000_000_000)}B`;
            if (value >= 1_000_000) return `${formatSmartChartValue(value / 1_000_000)}M`;
            if (value >= 1_000) return `${formatSmartChartValue(value / 1_000)}K`;
            return formatSmartChartValue(value);
          },
        },
        splitLine: { lineStyle: { color: theme.grid } },
      },
    ],
    dataZoom: data.labels.length > 24 ? buildDataZoom(theme, [0, 1]) : undefined,
    series: [
      priceSeries,
      {
        name: '成交量',
        type: 'bar',
        data: data.volume,
        xAxisIndex: 1,
        yAxisIndex: 1,
        itemStyle: { color: theme.textSecondary, opacity: 0.55 },
        barMaxWidth: 12,
      },
    ],
  };
}

export function buildRsLineOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (!data.series || data.series.length < 2) return null;

  const colors = FINANCIAL_CHART_COLORS(theme);
  const normalizedSeries = data.series.flatMap((series, index) => {
    const normalized = normalizeToBase100(alignValues(series.values, data.labels.length));
    if (!normalized) return [];

    return [{
      name: series.name,
      type: 'line',
      data: normalized,
      smooth: true,
      showSymbol: false,
      lineStyle: { color: colors[index % colors.length], width: index === 0 ? 2.4 : 1.8 },
      itemStyle: { color: colors[index % colors.length] },
    }];
  });

  if (normalizedSeries.length < 2) return null;

  return {
    tooltip: buildAxisTooltip(theme),
    legend: {
      top: 16,
      left: 'center',
      textStyle: { color: theme.muted, fontSize: 10 },
      itemWidth: 10,
      itemHeight: 6,
    },
    grid: { left: 48, right: 16, top: 48, bottom: 24 },
    title: buildSmartChartTitle(title, theme),
    xAxis: buildCategoryAxis(data.labels, theme, data.labels.length > 8 ? 30 : 0),
    yAxis: {
      ...buildValueAxis(theme, undefined, false),
      axisLabel: { color: theme.muted, fontSize: 9, formatter: '{value}' },
    },
    series: normalizedSeries,
  };
}

export function buildDrawdownOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (data.values.length < 2) return null;

  const drawdowns = calculateDrawdownValues(alignValues(data.values, data.labels.length));
  const minDrawdown = Math.min(...drawdowns);

  return {
    tooltip: {
      ...buildAxisTooltip(theme),
      formatter: (params: Array<{ axisValue: string; value: number }>) => {
        const point = params[0];
        if (!point) return '';
        return `<b>${point.axisValue}</b><br/>回撤: ${point.value.toFixed(2)}%`;
      },
    },
    grid: { left: 48, right: 16, top: 34, bottom: 26 },
    title: buildSmartChartTitle(title, theme),
    xAxis: buildCategoryAxis(data.labels, theme, data.labels.length > 8 ? 30 : 0),
    yAxis: {
      ...buildValueAxis(theme, '%'),
      max: 0,
      min: Math.min(minDrawdown * 1.15, -1),
    },
    series: [{
      name: '回撤',
      type: 'line',
      data: drawdowns,
      smooth: true,
      showSymbol: false,
      lineStyle: { color: theme.danger, width: 2 },
      itemStyle: { color: theme.danger },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: theme.primaryFaint },
            { offset: 1, color: theme.danger },
          ],
        },
        opacity: 0.22,
      },
      markLine: {
        symbol: 'none',
        silent: true,
        lineStyle: { color: theme.border, type: 'dashed' },
        label: { show: false },
        data: [{ yAxis: 0 }],
      },
    }],
  };
}
