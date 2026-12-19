import { useQueries, useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import { cachedDailyHistory, loadDailyHistory, type DailyHistory } from '../api/dailyHistory';
import type { MarketDataResponse, QuoteData } from '../types';

function dailyQuery(ticker: string) {
  return {
    queryKey: ['dashboard-kline', ticker, '1y'],
    queryFn: ({ signal }: { signal: AbortSignal }) => loadDailyHistory(ticker, signal),
    enabled: Boolean(ticker),
    initialData: () => cachedDailyHistory(ticker),
    initialDataUpdatedAt: 0,
    staleTime: 60_000,
    retry: false,
  };
}

export function useDailyHistory(symbol?: string) {
  return useQuery(dailyQuery(symbol?.trim().toUpperCase() ?? ''));
}

export function quoteQuery(ticker: string) {
  return {
    queryKey: ['dashboard-quote', ticker],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const response = await apiClient.fetchStockPrice(ticker, AbortSignal.any([signal, AbortSignal.timeout(6000)]));
      const value = response.data?.data;
      if ((response.ticker && response.ticker.toUpperCase() !== ticker) || response.data?.status === 'error'
          || !Number.isFinite(value?.price) || value.price <= 0) throw new Error('报价暂时不可用');
      return response;
    },
    enabled: Boolean(ticker),
    staleTime: 60_000,
    retry: false,
  };
}

export function closingQuote(history?: DailyHistory) {
  const last = history?.points.at(-1);
  const previous = history?.points.at(-2);
  if (!last || !history) return;
  return {
    price: last.close,
    change: previous ? last.close - previous.close : null,
    change_percent: previous ? (last.close / previous.close - 1) * 100 : null,
    data_kind: 'daily_close' as const,
    currency: history.meta.currency,
    source_timestamp: last.time,
  };
}

export function currentQuote(response: MarketDataResponse<QuoteData> | undefined, history?: DailyHistory) {
  const envelope = response?.data;
  const time = envelope?.data?.source_timestamp || envelope?.as_of;
  const day = history?.points.at(-1)?.time;
  return day && time && time.slice(0, 10) < day ? undefined : envelope;
}

/** 报价与日线分别就绪，每行独立更新，主图与自选共用请求。 */
export function useWatchlistPrices(items: { symbol: string }[], poll = false) {
  const quotes = useQueries({ queries: items.map(({ symbol }) => ({
    ...quoteQuery(symbol), refetchInterval: poll ? 60_000 : (false as const),
  })) });
  const histories = useQueries({ queries: items.map(({ symbol }) => ({
    ...dailyQuery(symbol), refetchInterval: poll ? 300_000 : (false as const),
  })) });
  return items.map(({ symbol }, index) => {
    const history = histories[index];
    const quote = quotes[index];
    const envelope = currentQuote(quote.data, history.data);
    return {
      symbol, history: history.data, envelope, value: envelope?.data ?? closingQuote(history.data),
      loading: quote.isFetching || history.isFetching,
      cached: envelope ? quote.isError || envelope.cached : history.isError || history.data?.cached,
      refresh: () => { void quote.refetch(); void history.refetch(); },
    };
  });
}
