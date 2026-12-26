import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavigateFunction } from 'react-router-dom';

import { apiClient } from '../api/client';
import { useDashboardStore } from '../store/dashboardStore';
import { useStore } from '../store/useStore';
import { performChatHandoff } from './useChatHandoff';

describe('performChatHandoff', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(apiClient, 'createConversation').mockResolvedValue({
      success: true,
      session_id: 'public:test-user:handoff',
    });
    vi.spyOn(apiClient, 'getConversation').mockResolvedValue({
      success: true,
      session_id: 'public:test-user:handoff',
    });
    useStore.getState().setAuthIdentity({ userId: 'test-user', email: null });
    useStore.getState().setSessionId('public:test-user:handoff');
    useStore.setState({ draft: '', pendingChatHandoffContextBySession: {} });
    useDashboardStore.setState({ activeAsset: null, activeSelections: [] });
  });

  it('keeps the selected object in the session draft and out of the URL', () => {
    const navigateMock = vi.fn();
    const navigate = navigateMock as unknown as NavigateFunction;
    const selection = {
      type: 'news' as const,
      id: 'news-1',
      title: 'Apple launches a product',
      snippet: 'private selection body',
    };

    expect(performChatHandoff({
      draft: '  请分析这条新闻  ',
      activeSymbol: ' aapl ',
      selections: [selection],
      sourceView: 'dashboard',
      sourceTab: ' news ',
    }, navigate)).toBe(true);

    expect(useStore.getState().draft).toBe('请分析这条新闻');
    expect(useDashboardStore.getState().activeSelections).toEqual([]);
    expect(useStore.getState().pendingChatHandoffContextBySession['public:test-user:handoff']).toEqual({
      sessionId: 'public:test-user:handoff',
      sourceView: 'dashboard', activeSymbol: 'AAPL', selections: [selection],
      sourceTab: 'news', selectedMetric:undefined,timeRange:undefined,dataRefs:undefined,
    });
    const destination = navigateMock.mock.calls[0]?.[0] as { pathname: string; search: string };
    expect(destination.pathname).toBe('/chat');
    expect(destination.search).toBe('');
    expect(destination.search).not.toContain('private');
    expect(destination.search).not.toContain('source');
  });

  it('keeps metric, interval and references in the request context and outside the URL', () => {
    const navigate = vi.fn();
    const selectedMetric = {id:'trailing_pe',label:'市盈率',value:25,unit:null};
    const timeRange = {start:'2026-10-01',end:'2026-10-31',period:'1mo'};
    expect(performChatHandoff({draft:'分析当前指标',activeSymbol:'AAPL',sourceView:'dashboard',sourceTab:'overview',
      selectedMetric,timeRange,dataRefs:['existing-ref']},navigate as unknown as NavigateFunction)).toBe(true);
    expect(useStore.getState().pendingChatHandoffContextBySession['public:test-user:handoff']).toMatchObject({
      selectedMetric,timeRange,dataRefs:['existing-ref']});
    expect(navigate.mock.calls[0][0].search).not.toContain('existing-ref');
    expect(navigate.mock.calls[0][0].search).not.toContain('trailing_pe');
  });

  it('rejects an empty draft without changing state or navigating', () => {
    const navigateMock = vi.fn();
    const navigate = navigateMock as unknown as NavigateFunction;
    expect(performChatHandoff({ draft: '  ', sourceView: 'dashboard' }, navigate)).toBe(false);
    expect(navigateMock).not.toHaveBeenCalled();
    expect(useStore.getState().pendingChatHandoffContextBySession).toEqual({});
  });

  it('同一指标重复转入只保留一份，切换指标或标的后原稿仍在', () => {
    const navigate = vi.fn() as unknown as NavigateFunction;
    const metric = { id: 'trailing_pe', value: 32.1 };
    const handoff = { draft: '请分析指标', activeSymbol: 'AAPL', sourceView: 'dashboard' as const, selectedMetric: metric };
    performChatHandoff(handoff, navigate);
    const original = useStore.getState().sessionId;
    performChatHandoff(handoff, navigate);
    expect(useStore.getState().sessionId).toBe(original);
    performChatHandoff({ ...handoff, selectedMetric: { id: 'eps', value: 6.68 } }, navigate);
    const second = useStore.getState().sessionId;
    expect(second).not.toBe(original);
    performChatHandoff({ ...handoff, activeSymbol: 'MSFT' }, navigate);
    expect(useStore.getState().sessionId).not.toBe(second);
    useStore.getState().selectConversation(original);
    expect(useStore.getState().draft).toBe(handoff.draft);
    expect(useStore.getState().pendingChatHandoffContextBySession[original]).toMatchObject({ activeSymbol: 'AAPL', selectedMetric: metric });
  });
});
