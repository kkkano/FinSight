import type { ChartTheme } from '../../../hooks/useChartTheme';
import type { SmartChartData } from './types';
import {
  FINANCIAL_CHART_COLORS, buildSmartChartTitle, buildAxisTooltip, buildCategoryAxis, buildValueAxis, alignValues, getBandRange, buildEventMarkPoints,
} from './shared';

export function buildValuationBandOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (!data.bands?.length) return null;

  const bands = data.bands;
  const range = getBandRange(bands, data.labels.length);
  if (!range) return null;

  const currentValues = alignValues(data.values, data.labels.length);
  const currentValue = currentValues[currentValues.length - 1];
  const colors = FINANCIAL_CHART_COLORS(theme);

  return {
    tooltip: buildAxisTooltip(theme),
    title: buildSmartChartTitle(title, theme),
    grid: { left: 52, right: 18, top: 36, bottom: 28 },
    xAxis: buildCategoryAxis(data.labels, theme, data.labels.length > 8 ? 30 : 0),
    yAxis: buildValueAxis(theme, data.unit, true),
    series: [
      {
        name: '估值区间下沿',
        type: 'line',
        stack: 'valuation-band',
        data: range.lower,
        symbol: 'none',
        lineStyle: { opacity: 0 },
        areaStyle: { opacity: 0 },
        tooltip: { show: false },
      },
      {
        name: '估值区间',
        type: 'line',
        stack: 'valuation-band',
        data: range.spread,
        symbol: 'none',
        lineStyle: { opacity: 0 },
        areaStyle: { color: theme.primaryFaint },
        tooltip: { show: false },
      },
      ...bands.map((band, index) => ({
        name: band.name,
        type: 'line',
        data: alignValues(band.values, data.labels.length),
        smooth: true,
        showSymbol: false,
        lineStyle: {
          color: colors[(index + 1) % colors.length],
          width: index === Math.floor(bands.length / 2) ? 2 : 1.2,
          opacity: 0.75,
        },
        itemStyle: { color: colors[(index + 1) % colors.length] },
      })),
      {
        name: '当前值',
        type: 'line',
        data: currentValues,
        smooth: true,
        showSymbol: true,
        symbolSize: 5,
        lineStyle: { color: theme.primary, width: 2.4 },
        itemStyle: { color: theme.primary },
        markLine: currentValue === undefined
          ? undefined
          : {
            symbol: 'none',
            silent: true,
            lineStyle: { color: theme.warning, type: 'dashed', width: 1.5 },
            label: {
              formatter: `当前 ${currentValue.toFixed(2)}${data.unit ?? ''}`,
              color: theme.warning,
              fontSize: 10,
            },
            data: [{ yAxis: currentValue }],
          },
      },
    ],
  };
}

export function buildScenarioOption(data: SmartChartData, title: string, theme: ChartTheme) {
  if (!data.series?.length || !data.bands?.length) return null;

  const range = getBandRange(data.bands, data.labels.length);
  if (!range) return null;

  const colors = FINANCIAL_CHART_COLORS(theme);
  const eventMarkPoints = buildEventMarkPoints(data.events, data.labels, data.series[0]?.values ?? [], theme);

  return {
    tooltip: buildAxisTooltip(theme),
    legend: {
      top: 16,
      left: 'center',
      textStyle: { color: theme.muted, fontSize: 10 },
      itemWidth: 10,
      itemHeight: 6,
    },
    title: buildSmartChartTitle(title, theme),
    grid: { left: 52, right: 18, top: 50, bottom: 28 },
    xAxis: buildCategoryAxis(data.labels, theme, data.labels.length > 8 ? 30 : 0),
    yAxis: buildValueAxis(theme, data.unit, true),
    series: [
      {
        name: '情景区间下沿',
        type: 'line',
        stack: 'scenario-band',
        data: range.lower,
        symbol: 'none',
        lineStyle: { opacity: 0 },
        areaStyle: { opacity: 0 },
        tooltip: { show: false },
      },
      {
        name: '情景区间',
        type: 'line',
        stack: 'scenario-band',
        data: range.spread,
        symbol: 'none',
        lineStyle: { opacity: 0 },
        areaStyle: { color: theme.primaryFaint },
        tooltip: { show: false },
      },
      ...data.series.map((series, index) => ({
        name: series.name,
        type: 'line',
        data: alignValues(series.values, data.labels.length),
        smooth: true,
        showSymbol: index === 0,
        symbolSize: 5,
        lineStyle: { color: colors[index % colors.length], width: index === 0 ? 2.4 : 1.8 },
        itemStyle: { color: colors[index % colors.length] },
        ...(index === 0 && eventMarkPoints ? { markPoint: eventMarkPoints } : {}),
      })),
    ],
  };
}
