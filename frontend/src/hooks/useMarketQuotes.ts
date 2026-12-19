import { useQueries } from '@tanstack/react-query';

import { quoteQuery } from './useDailyHistory';
import { parseQuotePayload } from '../utils/quote';

export type MarketQuoteSeed = {
  label: string;
  ticker: string;
  flag: string;
};

export type MarketQuote = {
  label: string;
  flag: string;
  price?: number;
  changePct?: number;
  loading?: boolean;
};

export const MARKET_INDICES: MarketQuoteSeed[] = [
  { label: 'NASDAQ', ticker: '^IXIC', flag: '🇺🇸' },
  { label: 'S&P 500', ticker: '^GSPC', flag: '🇺🇸' },
  { label: 'CSI 300', ticker: '000300.SS', flag: '🇨🇳' },
  { label: 'Gold', ticker: 'GC=F', flag: '🥇' },
  { label: 'BTC', ticker: 'BTC-USD', flag: '₿' },
];

export function useMarketQuotes(seeds: MarketQuoteSeed[] = MARKET_INDICES) {
  const results = useQueries({ queries: seeds.map(({ ticker }) => ({
    ...quoteQuery(ticker), staleTime: 5000, refetchInterval: 60_000,
  })) });
  const quotes = seeds.map(({ label, flag }, index): MarketQuote => {
    const result = results[index];
    const { price, changePct } = parseQuotePayload(result.data?.data);
    return { label, flag, price, changePct, loading: result.isLoading };
  });
  const refresh = async () => { await Promise.all(results.map((result) => result.refetch())); };
  return { quotes, refresh };
}
