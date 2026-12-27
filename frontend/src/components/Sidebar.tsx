import React, { useEffect, useState } from 'react';
import {
  Search,
  Plus,
  Trash2,
  ChartNoAxesCombined,
  Loader2,
  Settings,
  ChevronDown,
  ChevronRight,
  X,
} from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { quoteQuery } from '../hooks/useDailyHistory';
import { useStore, type ConversationSummary } from '../store/useStore';
import { useWatchlist } from '../hooks/useWatchlist';
import { cleanConversationTitle, conversationTimeHint, groupConversations, recentConversationView } from '../utils/conversationHistory';
import { ConversationDeleteDialog } from './chat/ConversationDeleteDialog';
import { TickerLogo } from './common/TickerLogo';
import { BRAND_LOGO_URL } from '../constants/brand';

interface SidebarProps {
  onSettingsClick?: () => void;
  onDashboardClick?: (symbol: string) => void;
  onChatClick?: () => void;
  onHistoryClick?: () => void;
  currentView?: 'chat' | 'dashboard' | 'history' | 'track-record';
  isMobileOpen?: boolean;
  onMobileClose?: () => void;
}

const RECENT_COLLAPSED_KEY = 'finsight.sidebar.recentCollapsed';

const readRecentCollapsed = (): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(RECENT_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
};

const Sidebar: React.FC<SidebarProps> = ({
  onSettingsClick,
  onDashboardClick,
  onChatClick,
  onHistoryClick,
  currentView,
  isMobileOpen = false,
  onMobileClose,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { sessionId, conversationSummaries, chatLoadingBySession, unreadBySession, selectConversation, deleteConversation, startNewChat, authIdentity } = useStore();
  const { watchlist, mutation: watchlistChange } = useWatchlist();
  const [deleting, setDeleting] = useState<{ sessionId: string; title: string } | null>(null);
  const [recentCollapsed, setRecentCollapsed] = useState(readRecentCollapsed);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({ '7天内': false, '更早': true });
  const drafts = useStore((state) => state.draftBySession);
  const groups = groupConversations(authIdentity ? conversationSummaries : []);
  const recent = recentConversationView(groups, sessionId, collapsedGroups);

  const [stocksOpen, setStocksOpen] = useState(true);
  const stocks = stocksOpen ? watchlist.slice(0, 4) : [];
  const quotes = useQueries({ queries: stocks.map(({ symbol }) => quoteQuery(symbol)) });
  const activeKey = currentView ?? (location.pathname.startsWith('/dashboard') ? 'dashboard' : 'chat');

  const closeMobile = () => onMobileClose?.();

  useEffect(() => {
    if (!isMobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onMobileClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isMobileOpen, onMobileClose]);

  const toggleRecent = () => {
    const collapsed = !recentCollapsed;
    setRecentCollapsed(collapsed);
    try {
      window.localStorage.setItem(RECENT_COLLAPSED_KEY, String(collapsed));
    } catch {
      // 浏览器禁用存储时，本次会话仍可折叠。
    }
  };

  const renderConversation = (conversation: ConversationSummary) => {
    const group = groups.find((item) => item.items.some((entry) => entry.sessionId === conversation.sessionId));
    const timeHint = group ? conversationTimeHint(conversation, group) : null;
    const active = conversation.sessionId === sessionId;
    const liveLoading = chatLoadingBySession[conversation.sessionId];
    const isRunning = Boolean(liveLoading) || (liveLoading !== false && conversation.runStatus === 'running');
    const isUnread = !isRunning && Boolean(unreadBySession[conversation.sessionId]);
    return <div role="listitem" key={conversation.sessionId} data-testid="conversation-item"
      data-session-id={conversation.sessionId} data-active={active ? 'true' : 'false'}
      data-running={isRunning ? 'true' : 'false'} data-unread={isUnread ? 'true' : 'false'}
      className={'group relative flex min-h-9 items-center rounded-lg transition-colors ' + (active ? 'bg-t-surface text-t-text shadow-sm ring-1 ring-t-border/70' : 'text-t-text2 hover:bg-t-hover')}>
      <button type="button" className={'flex min-w-0 flex-1 items-center gap-2 px-2.5 py-[7px] text-left text-[13px] ' + (active ? 'font-medium text-t-text' : 'text-t-text2 group-hover:text-t-text')}
        title={conversation.title} aria-current={active ? 'page' : undefined}
        onClick={() => { selectConversation(conversation.sessionId); onChatClick?.(); closeMobile(); }}>
        {isRunning ? (
          <Loader2 size={13} className="shrink-0 animate-spin text-t-accent" aria-hidden="true" data-testid="conversation-running-spinner" />
        ) : isUnread ? (
          <span className="h-2 w-2 shrink-0 rounded-full bg-t-accent" aria-hidden="true" data-testid="conversation-unread-dot" />
        ) : null}
        <span className="min-w-0 flex-1 truncate">{cleanConversationTitle(conversation.title)}</span>
        {(isRunning || isUnread) && <span className="sr-only">{isRunning ? '进行中' : '未读'}</span>}
        {timeHint && <span className="shrink-0 text-2xs tabular-nums text-t-text3 group-hover:hidden max-lg:inline">{timeHint}</span>}
      </button>
      <button type="button" className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-t-text3 opacity-0 transition-opacity hover:bg-fin-danger/10 hover:text-fin-danger group-hover:opacity-100 focus-visible:opacity-100 max-lg:h-9 max-lg:w-9 max-lg:opacity-100"
        aria-label="删除会话" title="删除会话" data-testid="conversation-delete" onClick={() => setDeleting(conversation)}><Trash2 size={14} /></button>
    </div>;
  };

  const openDashboard = (symbol = '') => {
    if (onDashboardClick) onDashboardClick(symbol);
    else navigate(symbol ? `/dashboard/${encodeURIComponent(symbol)}` : '/dashboard');
    closeMobile();
  };

  const newChat = () => {
    if (authIdentity) startNewChat();
    navigate('/chat');
    closeMobile();
  };

  return (
    <>
      {isMobileOpen && (
        <div
          data-testid="mobile-sidebar-backdrop"
          className="fixed inset-0 z-30 bg-black/55 lg:hidden"
          onClick={closeMobile}
          aria-hidden="true"
        />
      )}
      <aside
        data-testid="sidebar"
        data-mobile-open={isMobileOpen ? 'true' : 'false'}
        role="navigation"
        aria-label="主导航栏"
        className={[
          'relative z-40 flex h-full w-[240px] shrink-0 flex-col border-r border-t-border px-3 py-4',
          isMobileOpen
            ? 'max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:flex max-lg:w-[260px] max-lg:max-w-[85vw] max-lg:shadow-2xl'
            : 'max-lg:hidden',
        ].join(' ')}
        style={{ background: 'var(--t-bg-2)' }}
      >
        <div className="flex h-9 items-center justify-between px-2">
          <button
            type="button"
            className="flex min-w-0 items-center gap-2.5 text-left"
            onClick={() => { navigate(authIdentity ? '/chat' : '/'); closeMobile(); }}
            aria-label="FinSight 首页"
            title="FINSIGHT"
          >
            <img src={BRAND_LOGO_URL} alt="" aria-hidden="true" className="h-7 w-7 shrink-0" />
            <span className="text-[15px] font-semibold tracking-tight text-t-text">
              FinSight
            </span>
          </button>
          {isMobileOpen && (
            <button
              type="button"
              onClick={closeMobile}
              className="hidden h-11 w-11 items-center justify-center rounded-md text-t-text3 hover:bg-t-hover hover:text-t-text max-lg:flex"
              aria-label="收起导航菜单"
            >
              <X size={16} />
            </button>
          )}
        </div>

        <button type="button" data-testid="sidebar-nav-command-palette"
          onClick={() => { window.dispatchEvent(new CustomEvent('finsight:open-command-palette')); closeMobile(); }}
          className="mt-3 flex min-h-9 items-center gap-2 rounded-lg border border-t-border bg-t-bg px-3 text-[13px] text-t-text3 transition-colors hover:border-t-accent/50 hover:text-t-text max-lg:min-h-11" title="搜索 (Ctrl / ⌘ K)">
          <Search size={15} />搜索研究或股票…
          <kbd className="ml-auto rounded border border-t-border bg-t-surface px-1.5 py-0.5 font-sans text-[11px] max-lg:hidden">Ctrl K</kbd>
        </button>
        <button type="button" className="mb-3 mt-2.5 flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-t-accent/35 bg-t-accent/10 px-3 text-sm font-medium text-t-accent transition-colors hover:bg-t-accent/15 max-lg:min-h-11"
          data-testid="sidebar-nav-chat" aria-label="新建对话" onClick={newChat}><Plus size={16} />新对话</button>
        <nav className="flex min-h-0 flex-1 flex-col">
          <NavItem icon={<ChartNoAxesCombined size={16} />} label="自选与行情" active={activeKey === 'dashboard'} testId="sidebar-nav-dashboard" onClick={() => openDashboard()} />
          <div className="mt-2 min-h-0 flex-1 overflow-y-auto border-t border-t-border pt-3">
            {watchlist.length > 0 && <section className="mb-3 border-b border-t-border pb-3">
              <button type="button" onClick={() => setStocksOpen(!stocksOpen)} aria-expanded={stocksOpen}
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-2 text-xs font-medium text-t-text3 hover:bg-t-hover max-lg:min-h-11">
                {stocksOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}自选
              </button>
              {stocks.map(({ symbol, name }, index) => {
                const price = quotes[index].data?.data?.data;
                const pct = price?.change_percent;
                const selected = location.pathname === `/dashboard/${encodeURIComponent(symbol)}`;
                const removing = watchlistChange.isPending && watchlistChange.variables.ticker === symbol;
                const removeLabel = `将 ${symbol} 移出自选`;
                return <div key={symbol} className={`flex items-center rounded-lg transition-colors ${selected ? 'bg-t-accent/10' : 'hover:bg-t-hover'}`}>
                  <button type="button" onClick={() => openDashboard(symbol)} title={price?.source_timestamp || quotes[index].data?.data?.as_of || symbol}
                    aria-current={selected ? 'page' : undefined}
                    className="flex min-h-10 min-w-0 flex-1 items-center gap-1 rounded-lg py-1 pl-1.5 text-[13px] max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11">
                    <span className="flex shrink-0" aria-hidden="true"><TickerLogo symbol={symbol} name={name} size={20} /></span>
                    <span className="max-w-[46%] shrink-0 truncate font-medium text-t-text" title={symbol}>{symbol}</span>
                    <span className="num ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-1 text-xs text-t-text2">
                      <span>{typeof price?.price === 'number' && Number.isFinite(price.price) ? price.price.toFixed(2) : '—'}</span>
                      {typeof pct === 'number' && <span className={`min-w-[52px] rounded-md px-1 py-0.5 text-right text-[11.5px] ${pct > 0 ? 'bg-t-up/10 text-t-up' : pct < 0 ? 'bg-t-down/10 text-t-down' : 'text-t-text3'}`}>{pct > 0 ? '+' : ''}{pct.toFixed(2)}%</span>}
                    </span>
                  </button>
                  <button type="button" aria-label={removeLabel} title={removeLabel} disabled={watchlistChange.isPending}
                    className="grid size-7 shrink-0 place-items-center rounded-md text-t-text3 hover:bg-fin-danger/10 hover:text-fin-danger focus-visible:text-fin-danger disabled:opacity-50 max-lg:size-11 [@media(pointer:coarse)]:size-11"
                    onClick={() => watchlistChange.mutate({ ticker: symbol, remove: true })}>
                    {removing ? <Loader2 size={14} className="animate-spin" /> : <X size={14} />}
                  </button>
                </div>;
              })}
              {stocksOpen && watchlistChange.isError && <p role="alert" className="px-2 py-1 text-xs text-fin-danger">移除 {watchlistChange.variables.ticker} 失败，请重试。</p>}
              {stocksOpen && watchlist.length > stocks.length && <button className="px-3 py-2 text-xs text-t-text3 hover:text-t-accent" onClick={() => openDashboard()}>查看全部自选</button>}
            </section>}
          {authIdentity && Object.entries(drafts).filter(([id, draft]) => draft.trim() && !conversationSummaries.some((item) => item.sessionId === id && item.messageCount)).map(([id, draft]) => (
            <button type="button" className="w-full truncate rounded-lg px-3 py-2 text-left text-sm text-t-text2 hover:bg-t-hover" key={id}
              onClick={() => { selectConversation(id); onChatClick?.(); closeMobile(); }}><span className="mr-2 text-xs text-t-accent">草稿</span>{draft}</button>
          ))}
          {groups.length > 0 && <div data-testid="conversation-rail">
            <button type="button" onClick={toggleRecent} aria-expanded={!recentCollapsed}
              className="flex w-full items-center gap-1.5 rounded-md px-2.5 py-2 text-left text-xs text-t-text3 hover:bg-t-hover hover:text-t-text">
              {recentCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}最近对话
            </button>
            {!recentCollapsed && <>
              <div role="list" aria-label="会话列表">
                {recent.groups.map((group) => <div key={group.label}>
                  <button type="button" aria-expanded={!collapsedGroups[group.label]}
                    onClick={() => setCollapsedGroups((current) => ({ ...current, [group.label]: !current[group.label] }))}
                    className="flex w-full items-center gap-1.5 rounded-md px-2.5 pb-1 pt-3 text-left text-xs text-t-text3 hover:text-t-text">
                    {collapsedGroups[group.label] ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <span>{group.label}</span><span className="ml-auto tabular-nums">· {group.count}</span>
                  </button>
                  {!collapsedGroups[group.label] && group.items.map(renderConversation)}
                </div>)}
                {recent.pinnedConversation && <div className="mt-2 border-t border-t-border pt-2">{renderConversation(recent.pinnedConversation)}</div>}
              </div>
            </>}
            <button type="button" data-testid="sidebar-all-research" onClick={() => {
              if (onHistoryClick) onHistoryClick();
              else navigate('/history');
              closeMobile();
            }}
              className="mt-2 w-full rounded-md px-2.5 py-2 text-left text-xs text-t-text3 hover:bg-t-hover hover:text-t-text">
              查看全部 {recent.totalCount} 条 →
            </button>
          </div>}
          {authIdentity && groups.length === 0 && <button type="button" data-testid="sidebar-all-research" className="px-3 py-2 text-xs text-t-text3 hover:text-t-accent" onClick={() => { navigate('/history'); closeMobile(); }}>全部研究</button>}
          </div>
          <div className="mt-auto border-t border-t-border pt-2">
            {!authIdentity && <button type="button" onClick={() => { navigate('/welcome?from=' + encodeURIComponent(location.pathname + location.search)); closeMobile(); }}
              className="mb-2 w-full rounded-lg bg-t-accent py-2 text-sm text-white dark:text-black">登录</button>}
            {authIdentity?.email && (
              <div className={`mb-1.5 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11.5px] text-t-text3`} title={authIdentity.email}>
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-t-accent/15 text-[10px] font-semibold uppercase text-t-accent">
                  {authIdentity.email.slice(0, 1)}
                </span>
                <span className="min-w-0 flex-1 truncate">{authIdentity.email}</span>
              </div>
            )}
            {onSettingsClick && <NavItem icon={<Settings size={16} />} label="设置" active={false} testId="sidebar-nav-settings" onClick={() => { onSettingsClick(); closeMobile(); }} />}
          </div>
        </nav>
      </aside>
      <ConversationDeleteDialog title={deleting?.title ?? null} onCancel={() => setDeleting(null)}
        onConfirm={() => { if (deleting) deleteConversation(deleting.sessionId); setDeleting(null); }} />
    </>
  );
};

const NavItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
  testId?: string;
}> = ({ icon, label, active, onClick, testId }) => (
  <button
    type="button"
    data-testid={testId}
    onClick={onClick}
    aria-current={active ? 'page' : undefined}
    title={label}
    className={[
      'relative flex min-h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-[14px] transition-colors',
      active
        ? 'bg-t-card font-medium text-t-text shadow-sm ring-1 ring-t-border/70'
        : 'text-t-text2 hover:bg-t-hover hover:text-t-text',
    ].join(' ')}
  >
    {active && <span aria-hidden="true" className="absolute left-1 top-2 bottom-2 w-[3px] rounded-full bg-t-accent max-lg:hidden" />}
    <span className={`shrink-0 ${active ? 'text-t-accent' : ''}`}>{icon}</span>
    <span>{label}</span>
  </button>
);

export default Sidebar;
