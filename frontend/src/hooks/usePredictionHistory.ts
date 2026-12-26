import { useQuery } from '@tanstack/react-query';

import { apiClient } from '../api/client';
import {
  toPredictionFailure,
  type PredictionFailure,
} from '../api/domains/predictions';
import { useStore } from '../store/useStore';

export interface PredictionHistoryOptions {
  /** Disable network reads for anonymous surfaces such as Today. */
  enabled?: boolean;
  limit?: number;
  offset?: number;
  q?: string;
  symbol?: string;
  status?: string;
}

export function usePredictionHistory(options: PredictionHistoryOptions = {}) {
  const enabled = options.enabled ?? true;
  const limit = options.limit ?? 100;
  const filters = { limit, offset: options.offset, q: options.q, symbol: options.symbol, status: options.status };
  const owner = useStore((state) => state.authIdentity?.userId);
  const history = useQuery({
    queryKey: ['predictions', owner || 'anonymous', 'history', filters],
    queryFn: ({ signal }) => apiClient.getPredictionHistory(filters, signal),
    enabled: enabled && Boolean(owner), retry: false,
  });
  const stats = useQuery({
    queryKey: ['predictions', owner || 'anonymous', 'stats', 90],
    queryFn: ({ signal }) => apiClient.getPredictionStats({ days: 90 }, signal),
    enabled: enabled && Boolean(owner), retry: false,
  });
  const error = history.error ?? stats.error;
  const refresh = () => { void history.refetch(); void stats.refetch(); };
  return {
    items: owner && enabled ? history.data?.items ?? [] : [],
    stats: owner && enabled ? stats.data?.stats ?? null : null,
    loading: history.isLoading || stats.isLoading,
    failure: error ? toPredictionFailure(error) : null,
    refresh,
  };
}

export function usePredictionDetail(id?: string | null) {
  const owner = useStore((state) => state.authIdentity?.userId);
  return useQuery({
    queryKey: ['predictions', owner, 'detail', id], enabled: Boolean(owner && id), retry: false,
    queryFn: async ({ signal }) => {
      const result = await apiClient.getPrediction(id!, signal);
      if (!result.prediction || result.prediction.prediction_id !== id) throw new Error('找不到所选判断');
      return { ...result, prediction: result.prediction };
    },
  });
}

export function usePredictionRunState(runId: string | null | undefined) {
  const owner = useStore((state) => state.authIdentity?.userId);
  const normalized = String(runId || '').trim();
  const query = useQuery({
    queryKey: ['predictions', owner || 'anonymous', 'run', normalized],
    queryFn: ({ signal }) => apiClient.getPredictionRun(normalized, signal),
    enabled: Boolean(owner && normalized), retry: false,
  });
  const failure: PredictionFailure | null = query.error ? toPredictionFailure(query.error) : null;
  return { run: owner ? query.data ?? null : null, loading: query.isLoading, failure, refresh: () => { void query.refetch(); } };
}

export function usePredictionRun(runId: string | null | undefined) {
  return usePredictionRunState(runId).run;
}
