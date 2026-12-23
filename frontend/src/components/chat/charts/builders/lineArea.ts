import type { EChartsOption } from 'echarts';
import type { ResearchArtifact } from '../../../../types/runtime';
import { CHART_FONT_FAMILY, type FinancialChartTheme } from '../theme';

type ChartRow = Record<string, unknown>;
type ChartSeriesSpec = NonNullable<NonNullable<ResearchArtifact['spec']>['series']>[number] & {
  role?: 'primary' | 'indicator' | 'comparison' | 'benchmark' | 'reference';
};
type ChartAnnotation = NonNullable<NonNullable<ResearchArtifact['spec']>['annotations']>[number];

export interface LineAreaBuildInput {
  artifact: ResearchArtifact;
  rows: ChartRow[];
  labels: string[];
  annotations: ChartAnnotation[];
  theme: FinancialChartTheme;
  annotationNumbers?: number[];
}

function isDateAxis(labels: string[]): boolean {
  return labels.length > 0 && labels.every((label) => /^\d{4}-\d{2}-\d{2}/.test(label));
}

function formatDateTick(value: string): string {
  const day = value.slice(0, 10);
  if (day.length < 10) return value;
  const month = Number(day.slice(5, 7));
  const date = Number(day.slice(8, 10));
  return `${month}/${date}`;
}

function formatNumeric(value: number, unit?: string): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const formatted = abs >= 1000 ? value.toLocaleString('en-US', { maximumFractionDigits: 2 }) : value.toFixed(2);
  if (unit === '%') return `${formatted}%`;
  return unit ? `${formatted} ${unit}` : formatted;
}

/**
 * 构建极简专业金融折线/面积/多标的对比/水下回撤/期权损益图（对齐 FinSight-Research.html 视觉）。
 */
export function buildLineAreaOption({
  artifact,
  rows,
  labels,
  annotations,
  theme,
  annotationNumbers,
}: LineAreaBuildInput): EChartsOption | null {
  const spec = artifact.spec;
  const seriesSpecs = (spec?.series ?? []) as ChartSeriesSpec[];
  if (!rows.length || !seriesSpecs.length) return null;

  const chartType = String(spec?.chart_type || 'line');
  const isDrawdown = chartType === 'drawdown';
  const isPayoff = chartType === 'payoff';
  const isComparison = seriesSpecs.some((item) => item.role === 'comparison' || item.role === 'benchmark')
    || String(artifact.method?.kind || '').includes('comparison');
  const isAreaMode = chartType === 'area' || isDrawdown;
  const dateLabels = isDateAxis(labels);
  const windows = annotations.filter((item) => item.start !== undefined && item.end !== undefined);
  const referenceLines = annotations.filter((item) => typeof item.value === 'number' && Number.isFinite(item.value));

  const comparisonColors = [theme.primaryLine, theme.accent, theme.indicatorAmber, theme.teal, theme.violet];

  const builtSeries = seriesSpecs.map((item, idx) => {
    const role = item.role ?? (idx === 0 ? 'primary' : 'indicator');
    const values = rows.map((row) =>
      typeof row[item.field] === 'number' && Number.isFinite(row[item.field] as number)
        ? (row[item.field] as number)
        : null,
    );

    let color: string;
    let width = 1.6;
    let lineType: 'solid' | 'dashed' = 'solid';
    if (isDrawdown) {
      color = idx === 0 ? theme.down : theme.muted;
      width = idx === 0 ? 1.8 : 1.3;
    } else if (isPayoff) {
      color = idx === 0 ? theme.accent : theme.indicatorAmber;
      width = 2;
    } else if (isComparison) {
      color = comparisonColors[idx % comparisonColors.length];
      width = role === 'benchmark' ? 1.5 : 1.9;
      lineType = role === 'benchmark' ? 'dashed' : 'solid';
    } else if (role === 'primary') {
      color = theme.primaryLine;
      width = 2;
    } else if (role === 'indicator') {
      color = idx === 1 ? theme.indicatorAmber : theme.accent;
      width = 1.6;
    } else if (role === 'reference') {
      color = theme.muted;
      width = 1.2;
      lineType = 'dashed';
    } else {
      color = theme.palette[idx % theme.palette.length];
    }

    // 找出最后一个有效数据点，为主线绘制终点圆点（复刻 FinSight-Research.html 末端节点）
    let lastValidIndex = -1;
    for (let i = values.length - 1; i >= 0; i -= 1) {
      if (values[i] !== null) {
        lastValidIndex = i;
        break;
      }
    }

    const markLineData: Array<Record<string, unknown>> = idx === 0
      ? referenceLines.map((ann) => ({
          name: ann.label || '',
          yAxis: ann.value,
          lineStyle: { color: theme.faint, type: 'dashed', width: 1 },
          label: { color: theme.muted, fontSize: 11, formatter: ann.label || '{c}' },
        }))
      : [];
    if (idx === 0 && (isComparison || isPayoff || isDrawdown) && !markLineData.some((line) => line.yAxis === 0)) {
      markLineData.push({
        name: '零基准',
        yAxis: 0,
        lineStyle: { color: theme.border, type: 'dashed', width: 1 },
        label: { show: false },
      });
    }

    const markPointData =
      role === 'primary' && !isComparison && lastValidIndex >= 0
        ? [
            {
              coord: [lastValidIndex, values[lastValidIndex]],
              symbol: 'circle',
              symbolSize: 7,
              itemStyle: {
                color,
                borderColor: theme.background,
                borderWidth: 2,
              },
            },
          ]
        : [];

    const wantsArea = (isAreaMode && idx === 0) || (!isComparison && !isPayoff && role === 'primary' && seriesSpecs.length <= 3);

    return {
      name: item.name || item.field,
      type: 'line' as const,
      data: values,
      showSymbol: false,
      symbol: 'circle',
      symbolSize: 5,
      smooth: false,
      connectNulls: false,
      lineStyle: { width, color, type: lineType },
      itemStyle: { color },
      ...(wantsArea
        ? {
            areaStyle: isDrawdown
              ? { color: theme.downSoft }
              : {
                  color: {
                    type: 'linear' as const,
                    x: 0,
                    y: 0,
                    x2: 0,
                    y2: 1,
                    colorStops: [
                      { offset: 0, color: theme.primaryAreaTop },
                      { offset: 1, color: theme.primaryAreaBottom },
                    ],
                  },
                },
          }
        : {}),
      ...(markPointData.length ? { markPoint: { silent: true, animation: false, label: { show: false }, data: markPointData } } : {}),
      ...(markLineData.length ? { markLine: { silent: true, symbol: ['none', 'none'], data: markLineData } } : {}),
      ...(idx === 0 && windows.length
        ? {
            markArea: {
              silent: false,
              label: { fontSize: 10, color: theme.muted },
              itemStyle: { color: theme.downSoft },
              data: windows.map((win, position) => {
                const label = `区间${annotationNumbers?.[position] ?? position + 1}`;
                const description = `${label} · ${win.label || ''}\n${win.start} → ${win.end}`;
                return [
                  {
                    name: label,
                    xAxis: win.start,
                    label: { position: 'insideTop', offset: [0, (position % 3) * 14] },
                    tooltip: { trigger: 'item', formatter: description },
                  },
                  { xAxis: win.end },
                ];
              }),
            },
          }
        : {}),
    };
  });

  const tooltipFormatter = (payload: unknown): string => {
    const items = (Array.isArray(payload) ? payload : [payload]).filter(
      (entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'),
    );
    if (!items.length) return '';
    const axisValue = String(items[0].axisValue ?? '');
    const index = labels.indexOf(axisValue);
    const lines = [dateLabels ? axisValue.slice(0, 10) : axisValue];
    for (const entry of items) {
      const sName = String(entry.seriesName ?? '');
      const matchedSpec = seriesSpecs.find((s) => (s.name || s.field) === sName);
      const val = typeof entry.value === 'number' ? formatNumeric(entry.value, matchedSpec?.unit) : '—';
      lines.push(`${sName}：${val}`);
    }
    if (index >= 0 && windows.length) {
      windows.forEach((win, position) => {
        const startIdx = labels.indexOf(String(win.start));
        const endIdx = labels.indexOf(String(win.end));
        if (startIdx >= 0 && endIdx >= 0 && index >= startIdx && index <= endIdx) {
          lines.push(`区间${annotationNumbers?.[position] ?? position + 1} · ${win.label || ''}`);
        }
      });
    }
    return lines.join('\n');
  };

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
      axisPointer: {
        type: 'line',
        lineStyle: { color: theme.faint, width: 1, type: 'dashed' },
      },
      formatter: tooltipFormatter,
    },
    legend: {
      show: true,
      top: 0,
      left: 0,
      icon: 'rect',
      itemWidth: 14,
      itemHeight: 2,
      itemGap: 14,
      textStyle: { color: theme.muted, fontSize: 12 },
    },
    grid: {
      top: 32,
      left: 12,
      right: 54,
      bottom: 28,
      containLabel: false,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.faint,
        fontSize: 11,
        margin: 10,
        formatter: dateLabels ? formatDateTick : undefined,
      },
    },
    yAxis: {
      type: spec?.scale === 'log' ? 'log' : 'value',
      name: seriesSpecs[0]?.unit || '',
      nameTextStyle: { color: theme.faint, fontSize: 10 },
      position: 'right',
      scale: true,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.faint,
        fontSize: 11,
        formatter: (val: number) => {
          const unit = seriesSpecs[0]?.unit;
          return unit === '%' ? `${val.toFixed(1)}%` : String(Number(val.toFixed(2)));
        },
      },
      splitLine: {
        lineStyle: { color: theme.grid, type: 'dashed', width: 1 },
      },
    },
    series: builtSeries,
  } as EChartsOption;
}
