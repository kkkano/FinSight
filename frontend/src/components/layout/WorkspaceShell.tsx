import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { MouseEvent } from 'react';
import { AlertTriangle, Menu, WifiOff } from 'lucide-react';
import Sidebar from '../Sidebar';
import { SettingsModal } from '../SettingsModal';
import { useStore } from '../../store/useStore';
import { useIsMobileLayout } from '../../hooks/useIsMobileLayout';
import { ChatWorkspace } from './ChatWorkspace';
import { DashboardWorkspace } from './DashboardWorkspace';
import { HistoryWorkspace } from './HistoryWorkspace';
import { TodayPage } from '../../pages/TodayPage';
import { AiDisclaimer } from '../common/AiDisclaimer';
import { ApplicationUpdateBanner } from '../common/ApplicationUpdateBanner';
import { useWorkspaceHealth } from '../../hooks/useWorkspaceHealth';
import { ContextPanelShell } from './ContextPanelShell';
import { useDashboardStore } from '../../store/dashboardStore';

export type WorkspaceView = 'today' | 'chat' | 'dashboard' | 'history';

type WorkspaceShellProps = {
  view: WorkspaceView;
  dashboardSymbol: string | null;
  initialReportId?: string | null;
  initialChatDraft?: string | null;
  navigateToChat: () => void;
  navigateToDashboard: (symbol: string) => void;
  navigateToHistory: () => void;
  navigateToToday: () => void;
};

const DEFAULT_PANEL_WIDTH = 420;
const MIN_PANEL_WIDTH = 360;
const MAX_PANEL_WIDTH = 520;
const PANEL_WIDTH_STORAGE_KEY = 'finsight_right_panel_width';

const getDynamicPanelMaxWidth = () => {
  if (typeof window === 'undefined') return MAX_PANEL_WIDTH;
  const viewport = window.innerWidth || 0;
  if (!viewport) return MAX_PANEL_WIDTH;

  // 预留左侧导航与主内容空间，避免右侧面板把中间布局“挤飞”。
  const ratioBound = Math.floor(viewport * 0.38);
  const reserveBound = viewport - 760;
  const dynamicMax = Math.min(MAX_PANEL_WIDTH, ratioBound, reserveBound);
  return Math.max(MIN_PANEL_WIDTH, dynamicMax);
};

const clampPanelWidth = (value: number, maxWidth = getDynamicPanelMaxWidth()) =>
  Math.max(MIN_PANEL_WIDTH, Math.min(maxWidth, value));

export function WorkspaceShell({
  view,
  dashboardSymbol,
  initialReportId,
  initialChatDraft,
  navigateToChat,
  navigateToDashboard,
  navigateToHistory,
  navigateToToday,
}: WorkspaceShellProps) {
  const navigate = useNavigate();

  const isMobile = useIsMobileLayout();
  const { theme, setTheme, showRightPanel, setShowRightPanel } = useStore();
  const activeSymbol = useDashboardStore((state) => state.activeAsset?.symbol);
  const currentTicker = useStore((state) => state.currentTicker);
  const workspaceHealth = useWorkspaceHealth();

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [panelWidth, setPanelWidth] = useState(() => {
    try {
      const saved = localStorage.getItem(PANEL_WIDTH_STORAGE_KEY);
      if (saved) {
        const parsed = Number(saved);
        if (!Number.isNaN(parsed)) {
          return clampPanelWidth(parsed, getDynamicPanelMaxWidth());
        }
      }
    } catch {
      // localStorage unavailable
    }
    return DEFAULT_PANEL_WIDTH;
  });

  const panelWidthRef = useRef(panelWidth);
  useEffect(() => {
    panelWidthRef.current = panelWidth;
    try {
      localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(panelWidth));
    } catch {
      // localStorage unavailable
    }
  }, [panelWidth]);

  useEffect(() => {
    const handleOpenSettings = () => setIsSettingsOpen(true);
    window.addEventListener('finsight:open-settings', handleOpenSettings as EventListener);
    return () => {
      window.removeEventListener('finsight:open-settings', handleOpenSettings as EventListener);
    };
  }, []);

  const handleResizeStart = useCallback(
    (event: MouseEvent) => {
      if (isMobile) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = panelWidthRef.current;

      const onMouseMove = (moveEvent: globalThis.MouseEvent) => {
        const diff = startX - moveEvent.clientX;
        setPanelWidth(clampPanelWidth(startWidth + diff, getDynamicPanelMaxWidth()));
      };
      const onMouseUp = () => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };

      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    },
    [isMobile],
  );

  useEffect(() => {
    if (isMobile) return;
    const onResize = () => {
      setPanelWidth((prev) => clampPanelWidth(prev, getDynamicPanelMaxWidth()));
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, [isMobile]);

  const openDashboard = (symbol: string) => {
    const normalized = symbol.trim();
    if (!normalized) {
      // No symbol known — navigate to /dashboard to show the stock picker UI
      navigate('/dashboard');
      return;
    }
    navigateToDashboard(normalized);
  };

  const expandPanel = useCallback(() => setShowRightPanel(true), [setShowRightPanel]);
  const collapsePanel = useCallback(() => setShowRightPanel(false), [setShowRightPanel]);
  const contextPanelProps = {
    panelWidth,
    isExpanded: showRightPanel,
    onExpand: expandPanel,
    onCollapse: collapsePanel,
    onResizeStart: handleResizeStart,
  };

  return (
    <div className="flex h-dvh w-full bg-fin-bg text-fin-text font-sans overflow-hidden">
      <Sidebar
        onSettingsClick={() => setIsSettingsOpen(true)}
        onDashboardClick={(s) => { openDashboard(s); setIsSidebarOpen(false); }}
        onChatClick={() => { navigateToChat(); setIsSidebarOpen(false); }}
        onHistoryClick={() => { navigateToHistory(); setIsSidebarOpen(false); }}
        onTodayClick={() => { navigateToToday(); setIsSidebarOpen(false); }}
        onTrackRecordClick={() => { navigate('/track-record'); setIsSidebarOpen(false); }}
        currentView={view}
        isMobileOpen={isSidebarOpen}
        onMobileOpen={() => setIsSidebarOpen(true)}
        onMobileClose={() => setIsSidebarOpen(false)}
      />

      <div id="main-content" className="flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden">
        {view !== 'chat' && (
          <header className="hidden h-14 shrink-0 items-center gap-2 border-b border-t-border bg-t-bg px-3 max-lg:flex">
            <button
              type="button"
              data-testid="mobile-sidebar-toggle"
              onClick={() => setIsSidebarOpen(true)}
              aria-label="打开导航菜单"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-t-text2 hover:bg-t-hover hover:text-t-text"
            >
              <Menu size={20} />
            </button>
            <span className="truncate text-[14.5px] font-semibold tracking-tight text-t-text">
              {view === 'dashboard' ? (dashboardSymbol || activeSymbol || '个股看板') : view === 'history' ? '研究历史' : '今日市场'}
            </span>
          </header>
        )}
        <ApplicationUpdateBanner />
        {view === 'today' && <div className="mx-3 mt-3 shrink-0"><AiDisclaimer variant="banner" /></div>}
        {workspaceHealth && workspaceHealth.state !== 'ok' ? (
          <details data-testid="workspace-health-banner" open={workspaceHealth.state === 'unreachable'}
            className={'mx-3 mt-2 shrink-0 rounded-lg border px-3 py-1.5 text-xs ' + (workspaceHealth.state === 'unreachable'
              ? 'border-fin-danger/30 text-fin-danger' : 'border-t-border text-t-text3')}>
            <summary className="flex min-h-7 cursor-pointer items-center gap-2">
              {workspaceHealth.state === 'unreachable' ? <WifiOff size={13} /> : <AlertTriangle size={13} />}
              <span>{workspaceHealth.title}</span>
            </summary>
            <p className="pb-1 pt-1 text-t-text2">{workspaceHealth.message}</p>
          </details>
        ) : null}

        <div className="relative flex flex-1 min-w-0 min-h-0 overflow-hidden">
          <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          {view === 'today' ? (
            <div className="h-full min-h-0 flex-1 overflow-hidden">
              <div className="h-full min-h-0 overflow-y-auto p-5 max-sm:p-3">
                <div className="mx-auto" style={{ maxWidth: 'var(--t-shell-max)' }}>
                  <TodayPage />
                </div>
              </div>
            </div>
          ) : view === 'dashboard' ? (
            <DashboardWorkspace
              symbol={dashboardSymbol}
              onBackToChat={navigateToChat}
              onSymbolChange={openDashboard}
            />
          ) : view === 'history' ? (
            <HistoryWorkspace />
          ) : (
            <ChatWorkspace
              theme={theme}
              onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              onDashboardRequest={openDashboard}
              onOpenSidebar={() => setIsSidebarOpen(true)}
              contextPanel={contextPanelProps}
              initialReportId={initialReportId}
              initialDraft={initialChatDraft}
            />
          )}
          </div>
          <ContextPanelShell {...contextPanelProps} isMobile={isMobile} showCollapsedToggle={view !== 'chat'}
            symbol={(view === 'chat' ? currentTicker : dashboardSymbol || activeSymbol) || undefined} />
        </div>
      </div>

      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  );
}
