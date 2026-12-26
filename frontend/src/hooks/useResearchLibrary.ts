import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/http';
import { apiClient } from '../api/client';
import type { components } from '../api/schema';
import { useStore } from '../store/useStore';
import type { ResearchReference } from '../types/chatHandoff';

export type ResearchHit = components['schemas']['ResearchHit'];
export type Tracking = components['schemas']['ResearchTracking'];
export type TrackingRequest = components['schemas']['TrackingRequest'];
export type MessageRef = Extract<ResearchReference, { kind: 'message' }>;
type Filters = { q?: string; symbol?: string; tracked?: boolean; status?: string; cursor?: number; limit?: number };

export const RESEARCH_SYNC_INTERVAL_MS = 60_000;

// 只记本次浏览的历史条目与位移。筛选词和研究内容留在各自的页面。
const positions = new Map<string, number>();

export function useListPosition(ready: boolean) {
  const element = useRef<HTMLElement>(null);
  const owner = useStore((s) => s.authIdentity?.userId);
  const { key } = useLocation();
  useLayoutEffect(() => {
    const node = element.current;
    if (!node || !ready) return;
    const id = `${owner}:${key}`;
    node.scrollTop = positions.get(id) ?? 0;
    return () => {
      positions.set(id, node.scrollTop);
      if (positions.size > 40) positions.delete(positions.keys().next().value!);
    };
  }, [key, owner, ready]);
  return element;
}

export function useSearchTerm(value: string) {
  const [term, setTerm] = useState(() => value.trim());
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(value.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [value]);
  return term === value.trim() ? term : '';
}

export function useResearchPage(filters: Filters, enabled = true) {
  const owner = useStore((s) => s.authIdentity?.userId);
  return useQuery({
    queryKey: ['research-library', owner, filters], enabled: Boolean(owner && enabled),
    queryFn: async ({ signal }) => {
      const { data } = await api.get<components['schemas']['ResearchPage']>('/api/conversations/search', { params: filters, signal });
      if (!Array.isArray(data.items)) throw new Error('研究记录读取失败');
      return data;
    },
    staleTime: 0, retry: false,
    refetchInterval: filters.tracked ? RESEARCH_SYNC_INTERVAL_MS : false,
    refetchOnWindowFocus: Boolean(filters.tracked),
  });
}

export function useResearchResults(text: string, symbol?: string, limit = 5, enabled = true) {
  const owner = useStore((s) => s.authIdentity?.userId);
  const q = useSearchTerm(text);
  const active = Boolean(enabled && owner && (q || symbol));
  const conversations = useResearchPage({ q, symbol, limit }, active);
  const reports = useQuery({
    queryKey: ['reports', owner, 'search', q, symbol, limit], enabled: active, retry: false,
    queryFn: ({ signal }) => apiClient.listReportIndex({ query: q || undefined, ticker: symbol, limit }, signal),
  });
  const predictions = useQuery({
    queryKey: ['predictions', owner, 'search', q, symbol, limit], enabled: active, retry: false,
    queryFn: ({ signal }) => apiClient.getPredictionHistory({ q: q || undefined, symbol, limit }, signal),
  });
  const sources = [conversations, reports, predictions];
  return {
    messages: active ? conversations.data?.items ?? [] : [],
    reports: active ? reports.data?.items ?? [] : [],
    predictions: active ? predictions.data?.items ?? [] : [],
    loading: active && sources.some((source) => source.isLoading),
    error: active && sources.some((source) => source.isError),
    retry: () => sources.forEach((source) => { if (source.isError) void source.refetch(); }),
  };
}

export function useTrackingChange() {
  const owner = useStore((s) => s.authIdentity?.userId);
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ ref, changes }: { ref: MessageRef; changes: TrackingRequest }) => {
      if (!owner || owner !== useStore.getState().authIdentity?.userId) throw new Error('请重新登录');
      const url = `/api/conversations/${encodeURIComponent(ref.session_id)}/messages/${encodeURIComponent(ref.message_id)}/tracking`;
      const result = await api.patch<{ tracking: Tracking | null }>(url, changes);
      return result.data.tracking;
    },
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['research-library', owner] }); },
  });
}
