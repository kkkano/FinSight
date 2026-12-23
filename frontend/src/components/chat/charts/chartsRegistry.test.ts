import { describe, expect, it } from 'vitest';
import type { ResearchArtifact } from '../../../types/runtime';
import {
  buildRegisteredChart,
  filterArtifactRowsByRange,
  resolveCoveredRanges,
  selectChartRenderer,
} from './index';

function makeDailyRows(count: number) {
  const rows: Array<Record<string, unknown>> = [];
  const start = Date.parse('2026-01-02T00:00:00Z');
  for (let i = 0; i < count; i += 1) {
    const d = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    rows.push({
      date: d,
      close: Number((500 + i * 0.5).toFixed(2)),
      ma20: Number((495 + i * 0.5).toFixed(2)),
      open: Number((499 + i * 0.5).toFixed(2)),
      high: Number((502 + i * 0.5).toFixed(2)),
      low: Number((498 + i * 0.5).toFixed(2)),
    });
  }
  return rows;
}

describe('chat chart registry & renderer policy', () => {
  it('uses SVG by default and switches to Canvas on high-density thresholds', () => {
    const small: ResearchArtifact = {
      artifact_id: 'chart_0000000000000001',
      kind: 'chart',
      title: 'QQQ',
      spec: { chart_type: 'line', x: 'date', series: [{ field: 'close', name: '收盘价' }, { field: 'ma20', name: 'MA20' }] },
      data: { rows: makeDailyRows(250) },
    };
    expect(selectChartRenderer(small)).toBe('svg');

    const denseLines: ResearchArtifact = {
      ...small,
      data: { rows: makeDailyRows(1600) },
    };
    expect(selectChartRenderer(denseLines)).toBe('canvas');

    const denseHeatmap: ResearchArtifact = {
      artifact_id: 'chart_0000000000000002',
      kind: 'chart',
      title: '相关性矩阵',
      spec: { chart_type: 'heatmap', x: 'x', series: [{ field: 'value', name: '相关性' }] },
      data: { rows: Array.from({ length: 405 }, (_, i) => ({ x: `A${i % 21}`, y: `B${Math.floor(i / 21)}`, value: 0.5 })) },
    };
    expect(selectChartRenderer(denseHeatmap)).toBe('canvas');
  });

  it('slices covered ranges without altering same-day prewarmed MA values', () => {
    const rows = makeDailyRows(370);
    const sliced1m = filterArtifactRowsByRange(rows, 'date', '1mo');
    const sliced3m = filterArtifactRowsByRange(rows, 'date', '3mo');
    const sliced1y = filterArtifactRowsByRange(rows, 'date', '1y');

    expect(sliced1m.length).toBeLessThan(sliced3m.length);
    expect(sliced3m.length).toBeLessThan(sliced1y.length);

    const lastDate = rows[rows.length - 1].date;
    const find = (arr: Array<Record<string, unknown>>) => arr.find((r) => r.date === lastDate);
    expect(find(sliced1m)?.ma20).toBe(find(sliced3m)?.ma20);
    expect(find(sliced3m)?.ma20).toBe(find(sliced1y)?.ma20);

    const artifact: ResearchArtifact = {
      artifact_id: 'chart_0000000000000003',
      kind: 'chart',
      title: 'QQQ 走势',
      spec: { chart_type: 'area', x: 'date', series: [{ field: 'close', name: 'QQQ' }, { field: 'ma20', name: 'MA20' }] },
      data: { rows },
    };
    expect(resolveCoveredRanges(artifact)).toEqual(['1mo', '3mo', '6mo', '1y']);
  });

  it('builds options for all registered financial chart families', () => {
    const rows = makeDailyRows(40);
    const chartTypes = [
      'line',
      'area',
      'drawdown',
      'payoff',
      'candlestick',
      'bar',
      'stacked_bar',
      'pie',
      'donut',
      'histogram',
      'scatter',
    ] as const;

    for (const chartType of chartTypes) {
      const artifact: ResearchArtifact = {
        artifact_id: `chart_${chartType}`,
        kind: 'chart',
        title: chartType,
        spec: {
          chart_type: chartType as never,
          x: 'date',
          series: [
            { field: 'close', name: '主序列' },
            { field: 'ma20', name: 'MA20' },
          ],
        },
        data: { rows },
      };
      const optDark = buildRegisteredChart(artifact, true, 'intl');
      const optLight = buildRegisteredChart(artifact, false, 'cn');
      expect(optDark, `dark option for ${chartType}`).not.toBeNull();
      expect(optLight, `light option for ${chartType}`).not.toBeNull();
    }

    const heatmapArtifact: ResearchArtifact = {
      artifact_id: 'chart_heatmap',
      kind: 'chart',
      title: '估值敏感性',
      spec: { chart_type: 'heatmap' as never, x: 'wacc', series: [{ field: 'fair_value', name: '估值', unit: 'USD' }] },
      data: {
        rows: [
          { wacc: '8%', y: '2%', fair_value: 120 },
          { wacc: '9%', y: '2%', fair_value: 105 },
          { wacc: '8%', y: '3%', fair_value: 138 },
          { wacc: '9%', y: '3%', fair_value: 118 },
        ],
      },
    };
    const hmOpt = buildRegisteredChart(heatmapArtifact, true, 'intl');
    expect(hmOpt).not.toBeNull();
  });

  it('does not re-slice pre-sliced rowsOverride using spec.default_range', () => {
    const rows = makeDailyRows(367);
    const artifact: ResearchArtifact = {
      artifact_id: 'chart_no_double_slice',
      kind: 'chart',
      title: 'QQQ 走势',
      spec: {
        chart_type: 'area',
        x: 'date',
        default_range: '3mo',
        series: [{ field: 'close', name: '收盘价' }],
      },
      data: { rows },
    };

    // 未传 rowsOverride 时按 default_range='3mo' 切片
    const defaultOpt = buildRegisteredChart(artifact, true, 'intl') as { xAxis?: { data?: string[] } };
    expect(defaultOpt?.xAxis?.data?.length).toBeLessThan(100);

    // 传入由组件选中的全量 rowsOverride 时，必须保持 367 个绘制点而不被 default_range 二次裁剪
    const fullOpt = buildRegisteredChart(artifact, true, 'intl', { rowsOverride: rows }) as {
      xAxis?: { data?: string[] };
      series?: Array<{ data?: unknown[] }>;
    };
    expect(fullOpt?.xAxis?.data?.length).toBe(367);
    expect(fullOpt?.series?.[0]?.data?.length).toBe(367);
  });
});
