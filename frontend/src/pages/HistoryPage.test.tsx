import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PredictionHistoryItem, PredictionStatsResponse } from '../api/domains/predictions';
import { useStore } from '../store/useStore';
import { HistoryPage } from './HistoryPage';
import { formatPercentagePoints, formatRatioPercent } from './historyFormatting';

const history = vi.hoisted(() => ({
  items: [] as PredictionHistoryItem[],
  stats: null as PredictionStatsResponse['stats'] | null,
  loading: false,
}));

vi.mock('../store/useStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/useStore')>();
  return { ...actual, useStore: Object.assign((selector?: (state: ReturnType<typeof actual.useStore.getState>) => unknown) =>
    selector ? selector(actual.useStore.getState()) : actual.useStore.getState(), actual.useStore) };
});

vi.mock('../hooks/usePredictionHistory', () => ({
  usePredictionDetail: () => ({ data: null }),
  usePredictionHistory: () => ({ ...history, failure: null, refresh: vi.fn() }),
  usePredictionRun: () => ({ llm_provider: 'StepFun', llm_model: 'step-5-preview' }),
}));

function renderHistory(path = '/history') {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={new QueryClient()}><HistoryPage /></QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('History 页面', () => {
  beforeEach(() => {
    useStore.setState({authIdentity:{userId:'history-test',email:null}});
    history.items = [];
    history.stats = null;
    history.loading = false;
  });

  it('首屏使用清楚的中文视图名称', () => {
    const html = renderHistory();

    expect(html).toContain('全部研究');
    expect(html).toContain('个人预测');
    expect(html).toContain('研究报告');
    expect(html).toContain('搜索对话');
    expect(html).toContain('全部状态');
    expect(html).not.toContain('0.0%');
  });

  it('详情按百分点展示行情变动与情景概率，命中率按比例展示', () => {
    history.items = [{
      prediction: {
        prediction_id: 'prediction-aapl',
        run_id: 'run-aapl',
        symbol: 'AAPL',
        agent: 'technical',
        direction: 'long',
        confidence: 60,
        thesis: '趋势仍然偏多，关注前高附近的量价表现。',
        anchor: { timeframe: '1d', time: '2026-10-01', price: 200 },
        scenarios: [{ name: '低概率回撤', probability: 0.5, invalidation: '跌破支撑。' }],
        status: 'open',
        prompt_version: 'v1',
        source_type: 'ai',
        created_at: '2026-10-01T08:00:00Z',
        updated_at: '2026-10-01T08:00:00Z',
      },
      outcome: {
        prediction_id: 'prediction-aapl',
        status: 'open',
        pct_since_anchor: -2.001,
        algorithm_version: 'outcome-v1',
      },
    }];
    history.stats = {
      days: 90,
      symbol: null,
      predictions: 10,
      resolved: 8,
      hits: 6,
      misses: 2,
      invalidated: 0,
      hit_rate: 0.75,
      by_source: {},
      by_direction: {},
    };

    const html = renderHistory('/history?view=predictions');

    expect(html).toContain('-2.0%');
    expect(html).not.toContain('-200.1%');
    expect(html).toContain('情景概率 0.5%');
    expect(html).toContain('75.0%');
    expect(html).toContain('判断结果');
    expect(html).toContain('StepFun / step-5-preview');
    expect(html).toContain('aria-pressed="true"');
  });
});

describe('历史百分比单位', () => {
  it.each([
    [-2.001, '-2.0%'],
    [-0.5, '-0.5%'],
    [0, '0.0%'],
    [0.5, '0.5%'],
    [1, '1.0%'],
    [100, '100.0%'],
  ])('百分点 %s 保持其单位', (value, expected) => {
    expect(formatPercentagePoints(value)).toBe(expected);
  });

  it.each([
    [0, '0.0%'],
    [0.005, '0.5%'],
    [0.5, '50.0%'],
    [1, '100.0%'],
  ])('比例 %s 转换为百分比', (value, expected) => {
    expect(formatRatioPercent(value)).toBe(expected);
  });

  it.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY])('缺失或无效值 %s 显示占位符', (value) => {
    expect(formatPercentagePoints(value)).toBe('--');
    expect(formatRatioPercent(value)).toBe('--');
  });
});
