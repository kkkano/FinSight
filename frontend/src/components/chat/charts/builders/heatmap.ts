import type { EChartsOption } from 'echarts';
import type { ResearchArtifact } from '../../../../types/runtime';
import { CHART_FONT_FAMILY, type FinancialChartTheme } from '../theme';

type ChartRow = Record<string, unknown>;

export interface HeatmapBuildInput {
  artifact: ResearchArtifact;
  rows: ChartRow[];
  theme: FinancialChartTheme;
}

/**
 * 构建相关性矩阵与估值敏感性热力图（heatmap）；大矩阵由 rendererPolicy 自动切 Canvas。
 */
export function buildHeatmapOption({ artifact, rows, theme }: HeatmapBuildInput): EChartsOption | null {
  const spec = artifact.spec as (NonNullable<ResearchArtifact['spec']> & { y?: string }) | undefined;
  const seriesSpecs = spec?.series ?? [];
  if (!rows.length || !spec?.x || !seriesSpecs.length) return null;

  const xKey = spec.x;
  const yKey = spec.y || (rows[0] && 'y' in rows[0] ? 'y' : rows[0] && 'row' in rows[0] ? 'row' : 'y');
  const valKey = seriesSpecs[0].field;
  const unit = seriesSpecs[0].unit || '';

  const xCategories = Array.from(new Set(rows.map((row) => String(row[xKey] ?? ''))));
  const yCategories = Array.from(new Set(rows.map((row) => String(row[yKey] ?? ''))));
  const points: Array<[number, number, number | '-']> = [];
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (const row of rows) {
    const xi = xCategories.indexOf(String(row[xKey] ?? ''));
    const yi = yCategories.indexOf(String(row[yKey] ?? ''));
    if (xi < 0 || yi < 0) continue;
    const raw = row[valKey];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      minVal = Math.min(minVal, raw);
      maxVal = Math.max(maxVal, raw);
      points.push([xi, yi, Number(raw.toFixed(4))]);
    } else {
      points.push([xi, yi, '-']);
    }
  }
  if (!points.length || !Number.isFinite(minVal) || !Number.isFinite(maxVal)) return null;
  if (minVal === maxVal) {
    minVal -= 1;
    maxVal += 1;
  }

  return {
    backgroundColor: 'transparent',
    animation: false,
    textStyle: { color: theme.copy, fontFamily: CHART_FONT_FAMILY },
    tooltip: {
      position: 'top',
      renderMode: 'richText',
      confine: true,
      backgroundColor: theme.solid,
      borderColor: theme.border,
      textStyle: { color: theme.fg, fontSize: 12 },
      formatter: (params: unknown) => {
        const p = params as { value?: [number, number, number | string] };
        const [xi, yi, val] = p.value ?? [0, 0, '—'];
        return `${yCategories[yi] ?? ''} × ${xCategories[xi] ?? ''}：${val}${unit ? ` ${unit}` : ''}`;
      },
    },
    grid: { top: 18, left: 68, right: 20, bottom: 52 },
    xAxis: {
      type: 'category',
      data: xCategories,
      splitArea: { show: false },
      axisLine: { lineStyle: { color: theme.border } },
      axisLabel: { color: theme.faint, fontSize: 11 },
    },
    yAxis: {
      type: 'category',
      data: yCategories,
      splitArea: { show: false },
      axisLine: { lineStyle: { color: theme.border } },
      axisLabel: { color: theme.faint, fontSize: 11 },
    },
    visualMap: {
      min: minVal,
      max: maxVal,
      calculable: false,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      textStyle: { color: theme.muted, fontSize: 11 },
      inRange: {
        color: theme.dark ? ['#3b1d24', '#1a1d24', '#1b4332'] : ['#fce8e6', '#f6f6f7', '#d8f3dc'],
      },
    },
    series: [
      {
        name: seriesSpecs[0].name || valKey,
        type: 'heatmap',
        data: points,
        label: {
          show: xCategories.length * yCategories.length <= 64,
          color: theme.fg,
          fontSize: 11,
        },
        itemStyle: { borderColor: theme.background, borderWidth: 1 },
      },
    ],
  } as EChartsOption;
}
