import { API_BASE_URL } from '../config/runtime';
import { api } from './http';

export interface TickerDirectoryItem {
  symbol: string;
  name: string;
  name_zh?: string | null;
  exchange: string;
  market: string;
  asset_type: string;
  logo_url: string;
  hot_rank?: number;
}

export interface TickerSearchResponse {
  items: TickerDirectoryItem[];
  total: number;
  query: string;
  source: string;
}

export interface TickerTrendingResponse {
  items: TickerDirectoryItem[];
  source: string;
  updated_at: string;
}

// 来自行情服务的公司标志，随前端发布，离线演示也可显示。
const companyIcons = new Set(['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA']);

export function bundledCompanyIcon(symbol: string): string | undefined {
  const ticker = symbol === 'GOOG' ? 'GOOGL' : symbol;
  if (companyIcons.has(ticker)) return `/company-icons/${ticker}.png`;
}

export function getTickerLogoUrl(symbol: string): string {
  const normalized = (symbol || '').trim().toUpperCase();
  const local = bundledCompanyIcon(normalized);
  if (local) return local;
  const base = (API_BASE_URL || '').replace(/\/$/, '');
  return `${base}/api/market/logo/${encodeURIComponent(normalized)}`;
}

export async function searchTickers(
  query: string,
  limit = 20,
  offset = 0,
  signal?: AbortSignal,
): Promise<TickerSearchResponse> {
  const { data } = await api.get<TickerSearchResponse>('/api/market/search', {
    params: { q: query, limit, offset },
    signal,
  });
  return data;
}

export async function getTrendingTickers(
  limit = 12,
  signal?: AbortSignal,
): Promise<TickerTrendingResponse> {
  const { data } = await api.get<TickerTrendingResponse>('/api/market/trending', {
    params: { limit },
    signal,
  });
  return data;
}
