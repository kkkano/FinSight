import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useDailyHistory } from './useDailyHistory';
import { loadReport, quarterlyStatements } from '../api/quarterlyReports';
import { loadNewsLeads } from '../api/newsLeads';
import { supplementDashboard } from '../utils/supplementDashboard';
import { buildApiUrl } from '../config/runtime';
import type { ActiveAsset, DashboardData, DashboardResponse } from '../types/dashboard';

export const DashboardContext = createContext<{ asset: ActiveAsset; data: DashboardData | null } | null>(null);

const dashboardQueryKey = (symbol: string) => ['dashboard', symbol] as const;

const fetchDashboard = async (symbol: string, signal: AbortSignal): Promise<DashboardResponse> => {
  const response = await fetch(buildApiUrl(`/api/dashboard?symbol=${encodeURIComponent(symbol)}`), { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const error = new Error(payload?.detail?.message || payload?.message || `HTTP ${response.status}`);
    throw Object.assign(error, { status: response.status, error_code: payload?.detail?.error_code || payload?.detail?.code || payload?.error_code });
  }
  const payload: DashboardResponse = await response.json();
  if (!payload.data || payload.success === false || payload.state?.active_asset?.symbol?.toUpperCase() !== symbol.toUpperCase()) {
    throw new Error('看板数据与标的不匹配');
  }
  return payload;
};

export function useDashboardData(symbol: string | null, enabled = true, includeNews = true) {
  const client = useQueryClient();
  const ticker = enabled ? symbol?.trim().toUpperCase() ?? '' : '';
  const history = useDailyHistory(ticker);
  const [waitingFor, setWaitingFor] = useState('');
  useEffect(() => {
    setWaitingFor('');
    if (!ticker) return;
    const timer = setTimeout(() => setWaitingFor(ticker), 2500);
    return () => clearTimeout(timer);
  }, [ticker]);
  const query = useQuery({
    queryKey: dashboardQueryKey(ticker),
    queryFn: ({ signal }) => fetchDashboard(ticker, signal),
    enabled: Boolean(ticker), staleTime: 60_000, retry: false,
  });
  const primary = query.data?.data;
  const ready = Boolean(ticker) && (query.isFetched || waitingFor === ticker);
  const usStock = ready && /^[A-Z]{1,5}$/.test(ticker) && (!query.data || query.data.state.active_asset.type === 'equity');
  const needReports = usStock && !primary?.financials?.periods?.length;
  const income = useQuery({
    queryKey: ['dashboard-reports', ticker, 'income'],
    queryFn: ({ signal }) => loadReport(ticker, 'INCOME', signal),
    enabled: needReports, staleTime: 3600_000, retry: false,
  });
  const balance = useQuery({
    queryKey: ['dashboard-reports', ticker, 'balance'],
    queryFn: ({ signal }) => loadReport(ticker, 'BALANCE', signal),
    enabled: needReports, staleTime: 3600_000, retry: false,
  });
  const stockNews = useQuery({
    queryKey: ['dashboard-news', ticker],
    queryFn: ({ signal }) => loadNewsLeads(ticker, signal),
    enabled: includeNews && usStock && !primary?.news?.impact?.length, staleTime: 300_000, retry: false,
  });
  const marketNews = useQuery({
    queryKey: ['dashboard-news', 'market'],
    queryFn: ({ signal }) => loadNewsLeads('', signal),
    enabled: includeNews && ready && !primary?.news?.market?.length, staleTime: 300_000, retry: false,
  });
  const dashboardData = useMemo(() => supplementDashboard(primary, {
    history: history.data,
    financials: income.data && quarterlyStatements(income.data, balance.data),
    reportLatency: income.data?.latency, stockNews: stockNews.data, marketNews: marketNews.data,
  }), [primary, history.data, income.data, balance.data, stockNews.data, marketNews.data]);
  const refetch = useCallback(async (nextSymbol: string) => {
    const normalized = nextSymbol.trim().toUpperCase();
    if (!normalized) return;
    await Promise.all([
      client.invalidateQueries({ queryKey: dashboardQueryKey(normalized), exact: true }),
      client.invalidateQueries({ queryKey: ['dashboard-reports', normalized] }),
      client.invalidateQueries({ queryKey: ['dashboard-news', normalized] }),
      client.invalidateQueries({ queryKey: ['dashboard-news', 'market'] }),
      client.invalidateQueries({ queryKey: ['company-profile', normalized] }),
    ]);
  }, [client]);
  return {
    refetch, dashboardData,
    capabilities: query.data?.state.capabilities ?? null,
    asset: query.data?.state.active_asset ?? null,
    isLoading: history.isFetching || income.isFetching || balance.isFetching || stockNews.isFetching
      || marketNews.isFetching || (query.isFetching && !dashboardData),
    error: query.error,
  };
}

export function useDashboardSnapshot() {
  return useContext(DashboardContext)?.data ?? null;
}

export function useDashboardAsset() {
  return useContext(DashboardContext)?.asset ?? null;
}
