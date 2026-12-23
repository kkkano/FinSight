import type { EChartsOption } from 'echarts';
import type { ResearchArtifact } from '../../../types/runtime';
import { normalizeArtifactAnnotations } from '../ResearchArtifactView.utils';
import { getFinancialChartTheme } from './theme';
import { buildLineAreaOption } from './builders/lineArea';
import { buildCandlestickOption } from './builders/candlestick';
import { buildBarCompositionOption } from './builders/barComposition';
import { buildDistributionOption } from './builders/distribution';
import { buildHeatmapOption } from './builders/heatmap';

export { getFinancialChartTheme } from './theme';
export { selectChartRenderer, exportEChartSvgString, exportEChartPngBlob, RENDERER_THRESHOLDS } from './rendererPolicy';

export type ChartRangeKey = '1mo' | '3mo' | '6mo' | '1y' | 'all';

export const RANGE_LABELS: Record<ChartRangeKey, string> = {
  '1mo': '1 个月',
  '3mo': '3 个月',
  '6mo': '6 个月',
  '1y': '1 年',
  all: '全部',
};

const RANGE_DAYS: Record<Exclude<ChartRangeKey, 'all'>, number> = {
  '1mo': 31,
  '3mo': 92,
  '6mo': 184,
  '1y': 366,
};

function parseRowDate(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const iso = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 纯客户端快照切片：按锚定结束日截出目标区间，绝不重新计算或篡改同日预热指标值。
 */
export function filterArtifactRowsByRange(
  rows: Array<Record<string, unknown>>,
  xKey: string,
  range: ChartRangeKey,
  displayStart?: string | null,
): Array<Record<string, unknown>> {
  if (!rows.length) return [];
  const baseRows =
    displayStart && /^\d{4}-\d{2}-\d{2}/.test(displayStart)
      ? rows.filter((row) => String(row[xKey] ?? '').slice(0, 10) >= displayStart.slice(0, 10))
      : rows;
  const pool = baseRows.length ? baseRows : rows;
  if (range === 'all') return pool;

  const endMs = parseRowDate(pool[pool.length - 1]?.[xKey]);
  if (endMs === null) return pool;
  const cutoffMs = endMs - RANGE_DAYS[range] * 86_400_000;
  const sliced = pool.filter((row) => {
    const ms = parseRowDate(row[xKey]);
    return ms !== null && ms >= cutoffMs;
  });
  return sliced.length >= 2 ? sliced : pool;
}

/**
 * 推导快照当前直接覆盖的可切换周期（优先使用后端声明的 covered_ranges，缺省时按日期跨度推断）。
 */
export function resolveCoveredRanges(artifact: ResearchArtifact): ChartRangeKey[] {
  const spec = artifact.spec as Record<string, unknown> | undefined;
  const available = spec?.available_ranges as { covered_ranges?: string[] } | string[] | undefined;
  const validKeys = new Set<ChartRangeKey>(['1mo', '3mo', '6mo', '1y', 'all']);

  if (Array.isArray(available)) {
    const filtered = available.filter((item): item is ChartRangeKey => validKeys.has(item as ChartRangeKey));
    if (filtered.length) return filtered;
  } else if (available && Array.isArray(available.covered_ranges)) {
    const filtered = available.covered_ranges.filter((item): item is ChartRangeKey => validKeys.has(item as ChartRangeKey));
    if (filtered.length) return filtered;
  }

  const rows = Array.isArray(artifact.data?.rows) ? artifact.data.rows : [];
  const xKey = artifact.spec?.x || 'date';
  if (rows.length < 15) return [];
  const firstMs = parseRowDate(rows[0]?.[xKey]);
  const lastMs = parseRowDate(rows[rows.length - 1]?.[xKey]);
  if (firstMs === null || lastMs === null) return [];
  const spanDays = (lastMs - firstMs) / 86_400_000;
  if (spanDays < 35) return [];

  const ranges: ChartRangeKey[] = ['1mo'];
  if (spanDays >= 75) ranges.push('3mo');
  if (spanDays >= 155) ranges.push('6mo');
  if (spanDays >= 320) ranges.push('1y');
  return ranges.length > 1 ? ranges : [];
}

/**
 * 图表注册表统一构建入口：面向注册表扩展，不修改核心运行时循环。
 */
export function buildRegisteredChart(
  artifact: ResearchArtifact,
  dark: boolean,
  convention: 'intl' | 'cn' = 'intl',
  options?: {
    range?: ChartRangeKey;
    rowsOverride?: Array<Record<string, unknown>>;
    annotationNumbers?: number[];
  },
): EChartsOption | null {
  const spec = artifact.spec;
  const rawRows = options?.rowsOverride ?? artifact.data?.rows;
  if (!Array.isArray(rawRows) || !rawRows.length || !spec?.x || !Array.isArray(spec.series) || !spec.series.length) {
    return null;
  }

  const metadata = (artifact as unknown as { metadata?: Record<string, unknown> }).metadata;
  const displayStart = typeof metadata?.display_start === 'string' ? metadata.display_start : undefined;
  // 调用方已显式传入预切片的 rowsOverride 且未再次指定 range 时，不得再用 spec.default_range 二次裁剪。
  const activeRange =
    options?.range !== undefined
      ? options.range
      : options?.rowsOverride
        ? undefined
        : ((spec as Record<string, unknown>).default_range as ChartRangeKey | undefined);
  const rows = activeRange ? filterArtifactRowsByRange(rawRows, spec.x, activeRange, displayStart) : rawRows;
  if (!rows.length) return null;

  const theme = getFinancialChartTheme(dark, convention);
  const labels = rows.map((row) => String(row[spec.x!] ?? ''));
  const annotations = normalizeArtifactAnnotations(spec.annotations ?? [], labels);
  const chartType = String(spec.chart_type || 'line');

  switch (chartType) {
    case 'candlestick':
      return buildCandlestickOption({ artifact, rows, labels, theme });
    case 'bar':
    case 'stacked_bar':
    case 'pie':
    case 'donut':
      return buildBarCompositionOption({ artifact, rows, labels, theme });
    case 'histogram':
    case 'scatter':
      return buildDistributionOption({ artifact, rows, labels, annotations, theme });
    case 'heatmap':
      return buildHeatmapOption({ artifact, rows, theme });
    case 'line':
    case 'area':
    case 'drawdown':
    case 'payoff':
    case 'line_with_event_windows':
    default:
      return buildLineAreaOption({
        artifact,
        rows,
        labels,
        annotations,
        theme,
        annotationNumbers: options?.annotationNumbers,
      });
  }
}
