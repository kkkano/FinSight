import React, { useEffect, useState } from 'react';
import {
  Command,
  Plus,
  Trash2,
  History,
  Target,
  LayoutDashboard,
  Loader2,
  MessageSquare,
  Sun,
  Settings,
  ChevronDown,
  ChevronRight,
  X,
} from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useDashboardStore } from '../store/dashboardStore';
import { useStore, type ConversationSummary } from '../store/useStore';
import { useWatchlist } from '../hooks/useWatchlist';
import { cleanConversationTitle, conversationTimeHint, groupConversations, recentConversationView } from '../utils/conversationHistory';
import { ConversationDeleteDialog } from './chat/ConversationDeleteDialog';
import { BRAND_LOGO_URL } from '../constants/brand';

interface SidebarProps {
  onSettingsClick?: () => void;
  onDashboardClick?: (symbol: string) => void;
  onChatClick?: () => void;
  onHistoryClick?: () => void;
  onTodayClick?: () => void;
  onTrackRecordClick?: () => void;
  currentView?: 'today' | 'chat' | 'dashboard' | 'history' | 'track-record';
  isMobileOpen?: boolean;
  onMobileOpen?: () => void;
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

const readStoredDashboardSymbol = (): string => {
  if (typeof window === 'undefined') return '';
  try {
    const raw = window.localStorage.getItem('fs_dashboard_active_v1');
    const parsed = raw ? JSON.parse(raw) : null;
    return typeof parsed?.symbol === 'string' ? parsed.symbol.trim() : '';
  } catch {
    return '';
  }
};

const Sidebar: React.FC<SidebarProps> = ({
  onSettingsClick,
  onDashboardClick,
  onChatClick,
  onHistoryClick,
  onTodayClick,
  onTrackRecordClick,
  currentView,
  isMobileOpen = false,
  onMobileOpen,
  onMobileClose,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { currentTicker, sessionId, conversationSummaries, chatLoadingBySession, unreadBySession, selectConversation, deleteConversation, startNewChat, authIdentity } = useStore();
  const { activeAsset: lastDashboardAsset } = useDashboardStore();
  const { watchlist } = useWatchlist();
  const [deleting, setDeleting] = useState<{ sessionId: string; title: string } | null>(null);
  const [recentCollapsed, setRecentCollapsed] = useState(readRecentCollapsed);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({ '7天内': false, '更早': true });
  const groups = groupConversations(conversationSummaries);
  const recent = recentConversationView(groups, sessionId, collapsedGroups);

  const compactMobile = false;
  const activeKey = currentView ?? (
    location.pathname.startsWith('/track-record') ? 'track-record' : location.pathname.startsWith('/today')
      ? 'today'
      : location.pathname.startsWith('/history')
        ? 'history'
        : 'chat'
  );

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

  const openDashboard = () => {
    if (!onDashboardClick) return;
    const fallbackSymbol = (
      lastDashboardAsset?.symbol
      || currentTicker
      || readStoredDashboardSymbol()
      || watchlist[0]?.symbol
      || 'AAPL'
    ).toString().trim();

    onDashboardClick(fallbackSymbol);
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
            onClick={isMobileOpen ? closeMobile : onMobileOpen}
            className="flex min-w-0 items-center gap-2.5 text-left"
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

        <button
          type="button"
          data-testid="sidebar-nav-command-palette"
          onClick={() => {
            window.dispatchEvent(new CustomEvent('finsight:open-command-palette'));
            closeMobile();
          }}
          className={[
            'mt-3 flex h-9 items-center gap-2 rounded-lg border border-t-border bg-t-bg px-3 text-[12px] text-t-text3 transition-colors hover:border-t-accent/50 hover:text-t-text',
            compactMobile ? 'max-lg:justify-center max-lg:px-0' : '',
          ].join(' ')}
          title="搜索/命令（⌘K）"
        >
          <Command size={15} className="shrink-0" />
          <span className={compactMobile ? 'max-lg:hidden' : ''}>搜索代码或命令…</span>
          <kbd className={`${compactMobile ? 'max-lg:hidden' : ''} ml-auto rounded border border-t-border bg-t-surface px-1.5 py-0.5 font-mono text-[10px] text-t-text3`}>⌘K</kbd>
        </button>

        <button type="button" className="mt-2.5 flex min-h-9 items-center justify-center gap-2 rounded-lg border border-t-accent/30 bg-t-accent/10 text-[13px] font-medium text-t-accent transition-colors hover:bg-t-accent/15 active:scale-[0.99]"
          aria-label="新建对话" onClick={() => { startNewChat(); onChatClick?.(); closeMobile(); }}><Plus size={15} /><span className={compactMobile ? 'max-lg:hidden' : ''}>新对话</span></button>
        <nav className="mt-1 flex min-h-0 flex-1 flex-col">
          <NavGroupLabel compact={compactMobile}>主工作区</NavGroupLabel>
          <NavItem icon={<MessageSquare size={16} />} label="对话" active={activeKey === 'chat'} compact={compactMobile} testId="sidebar-nav-chat" onClick={() => { onChatClick?.(); closeMobile(); }} />
          <NavItem icon={<LayoutDashboard size={16} />} label="看板" active={activeKey === 'dashboard'} compact={compactMobile} testId="sidebar-nav-dashboard" onClick={openDashboard} />
          <NavItem icon={<History size={16} />} label="历史" active={activeKey === 'history'} compact={compactMobile} testId="sidebar-nav-history" onClick={() => { onHistoryClick?.(); closeMobile(); }} />
          <NavItem icon={<Sun size={16} />} label="今日" active={activeKey === 'today'} compact={compactMobile} testId="sidebar-nav-today" onClick={() => { onTodayClick?.(); closeMobile(); }} />
          <NavItem icon={<Target size={16} />} label="战绩" active={activeKey === 'track-record'} compact={compactMobile} testId="sidebar-nav-track-record" onClick={() => { if (onTrackRecordClick) onTrackRecordClick(); else navigate('/track-record'); closeMobile(); }} />

          {groups.length > 0 && <div className={compactMobile ? 'mt-4 min-h-0 flex-1 overflow-y-auto max-lg:hidden' : 'mt-4 min-h-0 flex-1 overflow-y-auto'} data-testid="conversation-rail">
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
              {recent.totalCount > 8 && <button type="button" onClick={() => { onHistoryClick?.(); closeMobile(); }}
                className="mt-2 w-full rounded-md px-2.5 py-2 text-left text-xs text-t-text3 hover:bg-t-hover hover:text-t-text">
                查看全部 {recent.totalCount} 条 →
              </button>}
            </>}
          </div>}
          <div className="mt-auto border-t border-t-border pt-2">
            {authIdentity?.email && (
              <div className={`${compactMobile ? 'max-lg:hidden' : ''} mb-1.5 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11.5px] text-t-text3`} title={authIdentity.email}>
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-t-accent/15 text-[10px] font-semibold uppercase text-t-accent">
                  {authIdentity.email.slice(0, 1)}
                </span>
                <span className="min-w-0 flex-1 truncate">{authIdentity.email}</span>
              </div>
            )}
            {onSettingsClick && <NavItem icon={<Settings size={16} />} label="设置" active={false} compact={compactMobile} testId="sidebar-nav-settings" onClick={() => { onSettingsClick(); closeMobile(); }} />}
          </div>
        </nav>
      </aside>
      <ConversationDeleteDialog title={deleting?.title ?? null} onCancel={() => setDeleting(null)}
        onConfirm={() => { if (deleting) deleteConversation(deleting.sessionId); setDeleting(null); }} />
    </>
  );
};

const NavGroupLabel: React.FC<{ compact: boolean; children: React.ReactNode }> = ({ compact, children }) => (
  <div className={`${compact ? 'max-lg:hidden' : ''} px-3 pb-1 pt-4 text-xs text-t-text3`}>
    {children}
  </div>
);

const NavItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  active: boolean;
  compact: boolean;
  onClick: () => void;
  badge?: string;
  testId?: string;
}> = ({ icon, label, active, compact, onClick, badge, testId }) => (
  <button
    type="button"
    data-testid={testId}
    onClick={onClick}
    aria-current={active ? 'page' : undefined}
    title={label}
    className={[
      'relative flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-[13px] transition-colors',
      compact ? 'max-lg:justify-center max-lg:px-0' : '',
      active
        ? 'bg-t-card font-medium text-t-text shadow-sm ring-1 ring-t-border/70'
        : 'text-t-text2 hover:bg-t-hover hover:text-t-text',
    ].join(' ')}
  >
    {active && <span aria-hidden="true" className="absolute left-1 top-2 bottom-2 w-[3px] rounded-full bg-t-accent max-lg:hidden" />}
    <span className={`shrink-0 ${active ? 'text-t-accent' : ''}`}>{icon}</span>
    <span className={compact ? 'max-lg:hidden' : ''}>{label}</span>
    {badge && (
      <span className={`${compact ? 'max-lg:absolute max-lg:ml-5 max-lg:-mt-5 max-lg:px-1' : 'ml-auto px-1.5'} rounded-full bg-t-down text-2xs text-white`}>
        {badge}
      </span>
    )}
  </button>
);

export default Sidebar;
