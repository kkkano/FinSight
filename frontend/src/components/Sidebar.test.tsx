import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import Sidebar from './Sidebar';
import { useStore } from '../store/useStore';

vi.mock('../store/useStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/useStore')>();
  const readStore = (selector?: (state: ReturnType<typeof actual.useStore.getState>) => unknown) =>
    selector ? selector(actual.useStore.getState()) : actual.useStore.getState();
  return { ...actual, useStore: Object.assign(readStore, actual.useStore) };
});

describe('主导航收敛', () => {
  it('主导航只展示新对话、搜索、自选与行情', () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/history']}>
        <Sidebar currentView="history" />
      </MemoryRouter></QueryClientProvider>,
    );

    expect(html).not.toContain('data-testid="sidebar-nav-today"');
    expect(html).not.toContain('data-testid="sidebar-nav-track-record"');
    expect(html).toContain('data-testid="sidebar-nav-command-palette"');
    expect(html).toContain('data-testid="sidebar-nav-dashboard"');
    expect(html).toContain('data-testid="sidebar-nav-chat"');
    expect(html).not.toContain('data-testid="sidebar-nav-history"');
    expect(html).not.toContain('工作台');
    expect(html).not.toContain('A股市场');
    expect(html).not.toContain('筛选器');
    expect(html).not.toContain('回测');
    expect(html).not.toContain('订阅与提醒');
  });
});

describe('侧栏最近对话', () => {
  const original = useStore.getState();
  const now = new Date(2026, 10, 7, 12);
  const items = Array.from({ length: 12 }, (_, index) => ({
    sessionId: `sidebar-${index}`, title: `研究 ${index}（2026-11-05）`, lastMessagePreview: '', messageCount: 2,
    createdAt: +now - index * 3600000, updatedAt: +now - index * 3600000,
  }));
  const renderSidebar = () => renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter><Sidebar /></MemoryRouter></QueryClientProvider>,
  );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    useStore.setState({ authIdentity: { userId: 'sidebar', email: null }, conversationSummaries: items, sessionId: 'sidebar-11' });
  });

  afterEach(() => {
    useStore.setState({
      authIdentity: original.authIdentity,
      conversationSummaries: original.conversationSummaries,
      sessionId: original.sessionId,
      chatLoadingBySession: original.chatLoadingBySession,
      unreadBySession: original.unreadBySession,
    });
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('默认展开并保留前八条、选中项补位、完整标题与删除入口', () => {
    const html = renderSidebar();
    expect(html).toMatch(/aria-expanded="true"[^>]*>.*?最近对话/s);
    expect(html.match(/data-testid="conversation-item"/g)).toHaveLength(9);
    expect(html).toContain('data-session-id="sidebar-11" data-active="true"');
    expect(html).toContain('title="研究 0（2026-11-05）"');
    expect(html).toContain('truncate">研究 0</span>');
    expect(html).toContain('查看全部 12 条 →');
    expect(html.match(/data-testid="conversation-delete"/g)).toHaveLength(9);
  });

  it('读取已保存的整体收起状态', () => {
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => key === 'finsight.sidebar.recentCollapsed' ? 'true' : null } });
    const html = renderSidebar();
    expect(html).toMatch(/aria-expanded="false"[^>]*>.*?最近对话/s);
    expect(html).toContain('data-testid="conversation-rail"');
    expect(html).not.toContain('data-testid="conversation-item"');
  });

  it('旧组默认收起，组计数保留并让当前会话单独可见', () => {
    useStore.setState({ conversationSummaries: items.slice(0, 2).map((item) => ({ ...item, updatedAt: +new Date(2026, 9, 1) })), sessionId: 'sidebar-1' });
    const html = renderSidebar();
    expect(html).toMatch(/aria-expanded="false"[^>]*>.*?<span>更早<\/span><span[^>]*>· 2<\/span>/s);
    expect(html.match(/data-testid="conversation-item"/g)).toHaveLength(1);
    expect(html).toContain('data-session-id="sidebar-1" data-active="true"');
    expect(html).toContain('查看全部 2 条');
  });

  it('移动端关闭态完全隐藏不占窄侧栏，打开态展示抽屉与遮罩并使用统一折角 F 品牌图标', () => {
    const closedHtml = renderSidebar();
    expect(closedHtml).toContain('max-lg:hidden');
    expect(closedHtml).not.toContain('max-lg:w-14');
    expect(closedHtml).toContain('/logo.svg?v=20261223');
    expect(closedHtml).not.toContain('8672cb27dc15');

    const openHtml = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}><MemoryRouter><Sidebar isMobileOpen /></MemoryRouter></QueryClientProvider>,
    );
    expect(openHtml).toContain('data-testid="mobile-sidebar-backdrop"');
    expect(openHtml).toContain('data-mobile-open="true"');
    expect(openHtml).toContain('aria-label="收起导航菜单"');
  });

  it('会话进行中显示转圈、后台跑完显示未读圆点，且运行态优先于未读并过滤陈旧运行标记', () => {
    useStore.setState({
      conversationSummaries: [
        { ...items[0], runStatus: 'running' },
        { ...items[1], runStatus: 'completed' },
        { ...items[2], runStatus: 'running' },
      ],
      sessionId: 'sidebar-1',
      chatLoadingBySession: { 'sidebar-0': true, 'sidebar-2': false },
      unreadBySession: { 'sidebar-0': true, 'sidebar-1': true },
    });
    const html = renderSidebar();
    expect(html).toContain('data-session-id="sidebar-0" data-active="false" data-running="true" data-unread="false"');
    expect(html).toContain('data-session-id="sidebar-1" data-active="true" data-running="false" data-unread="true"');
    expect(html).toContain('data-session-id="sidebar-2" data-active="false" data-running="false" data-unread="false"');
    expect(html.match(/data-testid="conversation-running-spinner"/g)).toHaveLength(1);
    expect(html.match(/data-testid="conversation-unread-dot"/g)).toHaveLength(1);
  });
});
