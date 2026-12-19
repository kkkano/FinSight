import { useQuery } from '@tanstack/react-query';
import { useDailyHistory } from '../hooks/useDailyHistory';
import { isCandle, periodRows } from '../api/dailyHistory';
import ReactECharts from './charts/EChart';
import { ChartNoAxesCombined, Loader2 } from 'lucide-react';

import { apiClient } from '../api/client';
import { useChartTheme } from '../hooks/useChartTheme';
import type { ChartType } from '../types';
import {
  buildCandlestickOption,
  buildKlineSmartChartData,
  buildLineOption,
} from './SmartChart';
import { SourceBadge } from './ui/SourceBadge';
import { EmptyState } from './ui/EmptyState';

interface InlineChartProps {
  ticker: string;
  period?: string;
  chartType?: ChartType;
  /** 价格语义图使用 close；旧的收益率快捷图保持 return。 */
  valueMode?: 'close' | 'return';
}

const chartLabels: Partial<Record<ChartType, string>> = {
  candlestick: 'K-Line',
  line: 'Return trend',
  area: 'Cumulative returns',
  pie: 'Distribution',
  bar: 'Monthly compare',
  scatter: 'Correlation',
  heatmap: 'Heat map',
  tree: 'Hierarchy',
};

export const InlineChart: React.FC<InlineChartProps> = ({
  ticker,
  period = '1y',
  chartType = 'line',
  valueMode = 'return',
}) => {
  const chartTheme = useChartTheme();
  const months = ({ '1mo': 1, '3mo': 3, '6mo': 6, '1y': 12 } as Record<string, number>)[period];
  const daily = useDailyHistory(months ? ticker : undefined);
  const other = useQuery({
    queryKey: ['inline-kline', ticker, period],
    queryFn: ({ signal }) => apiClient.fetchKline(ticker, period, period === '5y' ? '1wk' : '1d', signal),
    enabled: !months, retry: false, staleTime: 60_000,
  });
  const query = months ? daily : other;
  const data = months ? periodRows(daily.data?.points ?? [], months).filter(isCandle)
    : other.data?.data.kline_data ?? other.data?.data.data ?? [];
  const meta = months ? daily.data?.meta : other.data?.data;
  const dataSource = meta?.provider || meta?.source;
  const dataAsOf = meta?.as_of;
  const dataQuality = meta?.quality;
  const dataDegraded = meta?.degraded;
  const errorCode = meta?.error_code;
  const loadError = query.isError;
  const loading = query.isLoading;

  if (loading) {
    return (
      <div className="flex items-center justify-center p-4 text-fin-muted">
        <Loader2 className="animate-spin mr-2" size={16} />
        正在读取行情…
      </div>
    );
  }

  if (data.length === 0) {
    const noDataMessage = errorCode === 'market_data_unavailable'
      ? '真实行情源暂时不可用，未生成任何占位数据。'
      : '行情源没有返回有效 K 线。';
    return (
      <div className="my-4 rounded-lg border border-fin-border bg-fin-panel px-4">
        <EmptyState
          icon={ChartNoAxesCombined}
          message={loadError ? '行情请求失败，请稍后重试。' : noDataMessage}
          action={{ label: '重试', onClick: () => void query.refetch() }}
        />
      </div>
    );
  }

  const isDegraded = dataDegraded || dataQuality !== 'trusted';

  const effectiveValueMode = chartType === 'candlestick' ? 'close' : valueMode;
  const smartData = buildKlineSmartChartData(data, effectiveValueMode);
  if (effectiveValueMode === 'close') {
    smartData.unit = inferTickerPriceUnit(ticker);
  }
  const chartLabel = chartType === 'line' && effectiveValueMode === 'close'
    ? 'Price trend'
    : chartLabels[chartType] || 'Chart';
  const title = `${ticker} ${chartLabel} (${period})`;
  const option = chartType === 'candlestick'
    ? buildCandlestickOption(smartData, title, chartTheme)
    : buildLineOption(smartData, title, chartTheme, chartType === 'area');

  return (
    <div className="my-4 p-4 bg-fin-panel rounded-lg border border-fin-border">
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="text-xs text-fin-muted">
          {ticker} {chartLabel} ({period})
        </div>
        <SourceBadge
          source={dataSource ?? undefined}
          asOf={dataAsOf}
          degraded={isDegraded}
        />
      </div>
      {isDegraded && (
        <div className="mb-2 px-3 py-2 rounded-md border border-amber-500/50 bg-amber-500/10 text-amber-600 text-xs font-medium">
          降级行情仅供查看，不会用于 AI Prediction 或 Outcome。
        </div>
      )}
      <ReactECharts
        option={option}
        style={{ height: '300px', width: '100%' }}
        opts={{ renderer: data.length > 200 ? 'canvas' : 'svg' }}
      />
    </div>
  );
};

function inferTickerPriceUnit(ticker: string): string {
  const normalized = ticker.trim().toUpperCase();
  if (normalized.endsWith('.HK')) return 'HK$';
  if (/\.(?:SS|SZ|BJ)$/.test(normalized)) return '¥';
  if (normalized.endsWith('.L')) return '£';
  if (/\.(?:PA|DE|AS|MI)$/.test(normalized)) return '€';
  if (normalized.endsWith('.T')) return '¥';
  return '$';
}
