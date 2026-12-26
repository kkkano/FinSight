import { queryOptions, useQuery } from '@tanstack/react-query';

import { apiClient } from '../api/client';
import { useStore } from '../store/useStore';

export const reportIndexKey = (owner: string | undefined) => ['reports', owner || 'anonymous', 'index'] as const;
export const reportDetailKey = (owner: string | undefined, reportId: string | null) =>
  ['reports', owner || 'anonymous', 'detail', reportId] as const;

export const REPORT_PAGE_SIZE = 100;

export const reportIndexQueryOptions = (owner: string | undefined, term = '', enabled = true, offset = 0, sessionId = '') => queryOptions({
  queryKey: [...reportIndexKey(owner), term, offset, sessionId],
  queryFn: ({ signal }) => apiClient.listReportIndex({ limit: REPORT_PAGE_SIZE + 1, offset, query: term || undefined, sessionId: sessionId || undefined }, signal),
  enabled: Boolean(owner && enabled),
  retry: false,
});

export const reportDetailQueryOptions = (owner: string | undefined, reportId: string | null) => queryOptions({
  queryKey: reportDetailKey(owner, reportId),
  queryFn: ({ signal }) => apiClient.getReportReplay({ reportId: reportId! }, signal),
  enabled: Boolean(owner && reportId),
  retry: false,
});

export function useReportHistory(term = '', enabled = true, offset = 0, sessionId = '') {
  const owner = useStore((state) => state.authIdentity?.userId);
  const query = useQuery(reportIndexQueryOptions(owner, term, enabled, offset, sessionId));
  const items = owner && enabled ? query.data?.items ?? [] : [];
  return { query, items: items.slice(0, REPORT_PAGE_SIZE), hasMore: items.length > REPORT_PAGE_SIZE };
}

export function useReportDetail(reportId: string | null) {
  const owner = useStore((state) => state.authIdentity?.userId);
  return useQuery(reportDetailQueryOptions(owner, reportId));
}
