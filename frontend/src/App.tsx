import { useState, useCallback, useEffect, type ReactElement } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useRef } from 'react';
import { WorkspaceShell } from './components/layout/WorkspaceShell';
import { WelcomePage } from './components/welcome/WelcomePage';
import { ToastProvider } from './components/ui';
import { RateLimitToastListener } from './components/common/RateLimitToastListener';
import { CommandPalette } from './components/CommandPalette';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { getSupabaseClient } from './api/supabaseClient';
import { SharedReportPage } from './pages/SharedReportPage';
import { TrackRecordPage } from './pages/TrackRecordPage';
import { buildAnonymousSessionId, useStore } from './store/useStore';
import { useDashboardStore } from './store/dashboardStore';
import { resolveProtectedRouteAccess } from './auth/access';

const WELCOME_GATE_KEY = 'finsight-welcome-gate-passed';

const hasWelcomeGatePassed = (): boolean => {
  if (typeof window === 'undefined') return false;
  return window.sessionStorage.getItem(WELCOME_GATE_KEY) === '1';
};

const markWelcomeGatePassed = (): void => {
  if (typeof window === 'undefined') return;
  window.sessionStorage.setItem(WELCOME_GATE_KEY, '1');
};

const decodeSymbolParam = (raw?: string): string | null => {
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

function ChatRoute() {
  const navigate = useNavigate();
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const reportId = searchParams.get('report_id') || null;
  const [initialHandoff] = useState(() => ({
    draft: searchParams.get('prompt') || null,
    symbol: searchParams.get('context_symbol') || null,
  }));
  const consumedRef = useRef(false);

  useEffect(() => {
    if (consumedRef.current) return;
    const { draft, symbol } = initialHandoff;
    if (!draft && !symbol) return;
    consumedRef.current = true;

    const normalizedSymbol = String(symbol ?? '').trim().toUpperCase();
    if (normalizedSymbol) {
      const dashboard = useDashboardStore.getState();
      if (dashboard.activeAsset?.symbol !== normalizedSymbol) {
        dashboard.setActiveAsset({
          symbol: normalizedSymbol,
          display_name: normalizedSymbol,
          type: dashboard.activeAsset?.type ?? 'equity',
        });
      }
    }

    const next = new URLSearchParams(location.search);
    next.delete('prompt');
    next.delete('context_symbol');
    navigate(
      { pathname: location.pathname, search: next.toString() ? `?${next.toString()}` : '', hash: location.hash },
      { replace: true },
    );
  }, [initialHandoff, location.hash, location.pathname, location.search, navigate]);

  return (
    <WorkspaceShell
      view="chat"
      dashboardSymbol={null}
      initialReportId={reportId}
      initialChatDraft={initialHandoff.draft}
      navigateToChat={() => navigate('/chat')}
      navigateToDashboard={(symbol) => navigate(`/dashboard/${encodeURIComponent(symbol)}`)}
      navigateToHistory={() => navigate('/history')}
      navigateToToday={() => navigate('/today')}
    />
  );
}

function DashboardRoute() {
  const navigate = useNavigate();
  const { symbol } = useParams();
  return (
    <WorkspaceShell
      view="dashboard"
      dashboardSymbol={decodeSymbolParam(symbol)}
      navigateToChat={() => navigate('/chat')}
      navigateToDashboard={(nextSymbol) => navigate(`/dashboard/${encodeURIComponent(nextSymbol)}`)}
      navigateToHistory={() => navigate('/history')}
      navigateToToday={() => navigate('/today')}
    />
  );
}

function HistoryRoute() {
  const navigate = useNavigate();
  return (
    <WorkspaceShell
      view="history"
      dashboardSymbol={null}
      navigateToChat={() => navigate('/chat')}
      navigateToDashboard={(nextSymbol) => navigate(`/dashboard/${encodeURIComponent(nextSymbol)}`)}
      navigateToHistory={() => navigate('/history')}
      navigateToToday={() => navigate('/today')}
    />
  );
}

function TodayRoute() {
  const navigate = useNavigate();
  return (
    <WorkspaceShell
      view="today"
      dashboardSymbol={null}
      navigateToChat={() => navigate('/chat')}
      navigateToDashboard={(nextSymbol) => navigate(`/dashboard/${encodeURIComponent(nextSymbol)}`)}
      navigateToHistory={() => navigate('/history')}
      navigateToToday={() => navigate('/today')}
    />
  );
}

function EntryGuard({ children }: { children: ReactElement }) {
  const authIdentity = useStore((state) => state.authIdentity);
  const location = useLocation();
  const hash = String(location.hash || '').toLowerCase();
  const searchParams = new URLSearchParams(location.search);

  const isAuthCallback =
    hash.includes('access_token=')
    || hash.includes('type=magiclink')
    || hash.includes('type=recovery')
    || searchParams.has('code');

  if (isAuthCallback || authIdentity?.userId) return children;

  if (hasWelcomeGatePassed()) return children;

  const from = `${location.pathname}${location.search}`;
  return <Navigate to={`/welcome?from=${encodeURIComponent(from)}`} replace />;
}

function AuthenticatedGuard({ children }: { children: ReactElement }) {
  const authIdentity = useStore((state) => state.authIdentity);
  const entryMode = useStore((state) => state.entryMode);
  const location = useLocation();

  const access = resolveProtectedRouteAccess(authIdentity?.userId, entryMode);
  if (access === 'allow') return children;
  if (access === 'pending') return null;

  const from = `${location.pathname}${location.search}`;
  return <Navigate to={`/welcome?from=${encodeURIComponent(from)}`} replace />;
}

function RootRedirect() {
  const location = useLocation();
  const symbol = new URLSearchParams(location.search).get('symbol')?.trim();
  if (symbol) {
    return <Navigate to={`/dashboard/${encodeURIComponent(symbol)}${location.search}`} replace />;
  }
  return <Navigate to={{ pathname: '/today', search: '' }} replace />;
}

function UnknownRouteRedirect() {
  const authIdentity = useStore((state) => state.authIdentity);
  const entryMode = useStore((state) => state.entryMode);
  if (entryMode === 'pending') return null;
  return <Navigate to={authIdentity?.userId ? '/today' : '/welcome'} replace />;
}

function WelcomeRoute() {
  return <WelcomePage />;
}

function App() {
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const setAuthIdentity = useStore((state) => state.setAuthIdentity);
  const setEntryMode = useStore((state) => state.setEntryMode);
  const setSessionId = useStore((state) => state.setSessionId);
  const ownerId = useStore((state) => state.authIdentity?.userId);
  const refreshConversationSummaries = useStore((state) => state.refreshConversationSummaries);

  useEffect(() => {
    if (ownerId) void refreshConversationSummaries();
  }, [ownerId, refreshConversationSummaries]);

  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) {
      setAuthIdentity(null);
      setEntryMode('anonymous');
      const currentSessionId = useStore.getState().sessionId;
      if (!String(currentSessionId || '').startsWith('public:anonymous:')) {
        setSessionId(buildAnonymousSessionId());
      }
      return;
    }

    let isMounted = true;
    let authEventVersion = 0;
    const applySession = (session: { user?: { id?: string; email?: string | null } } | null | undefined) => {
      if (!isMounted) return;

      const user = session?.user;
      const userId = String(user?.id || '').trim();
      const email = user?.email ? String(user.email).trim() : null;

      if (userId) {
        markWelcomeGatePassed();
        setAuthIdentity({ userId, email });
        setEntryMode('authenticated');
        return;
      }

      setAuthIdentity(null);
      setEntryMode('anonymous');
      const currentSessionId = useStore.getState().sessionId;
      if (!String(currentSessionId || '').startsWith('public:anonymous:')) {
        setSessionId(buildAnonymousSessionId());
      }
    };

    client.auth
      .getSession()
      .then(({ data }) => {
        if (authEventVersion === 0) applySession(data.session as { user?: { id?: string; email?: string | null } } | null);
      })
      .catch(() => {
        if (authEventVersion === 0) applySession(null);
      });

    const { data: listener } = client.auth.onAuthStateChange((_event, session) => {
      authEventVersion += 1;
      applySession(session as { user?: { id?: string; email?: string | null } } | null);
    });

    return () => {
      isMounted = false;
      listener.subscription.unsubscribe();
    };
  }, [setAuthIdentity, setEntryMode, setSessionId]);

  const handleToggleCommandPalette = useCallback(() => {
    setIsCommandPaletteOpen((prev) => !prev);
  }, []);

  const handleCloseCommandPalette = useCallback(() => {
    setIsCommandPaletteOpen(false);
  }, []);

  useEffect(() => {
    const handleOpenCommandPalette = () => setIsCommandPaletteOpen(true);
    window.addEventListener('finsight:open-command-palette', handleOpenCommandPalette);
    return () => {
      window.removeEventListener('finsight:open-command-palette', handleOpenCommandPalette);
    };
  }, []);

  useKeyboardShortcuts({
    onToggleCommandPalette: handleToggleCommandPalette,
    isCommandPaletteOpen,
    onCloseCommandPalette: handleCloseCommandPalette,
  });

  return (
    <ToastProvider>
      {/* P1-8: 全局 429 限流 toast 提示 */}
      <RateLimitToastListener />
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[9999] focus:px-4 focus:py-2 focus:bg-fin-primary focus:text-white focus:rounded-lg focus:outline-none focus:ring-2 focus:ring-white"
      >
        跳转到主要内容
      </a>

      <Routes>
        <Route path="/track-record" element={<TrackRecordPage />} />
        <Route path="/" element={<RootRedirect />} />
        <Route path="/welcome" element={<WelcomeRoute />} />
        <Route path="/share/r/:token" element={<SharedReportPage />} />
        <Route path="/today" element={<EntryGuard><TodayRoute /></EntryGuard>} />
        <Route path="/chat" element={<AuthenticatedGuard><ChatRoute /></AuthenticatedGuard>} />
        <Route path="/history" element={<AuthenticatedGuard><HistoryRoute /></AuthenticatedGuard>} />
        <Route path="/dashboard/:symbol?" element={<EntryGuard><DashboardRoute /></EntryGuard>} />
        <Route path="*" element={<UnknownRouteRedirect />} />
      </Routes>

      <CommandPalette isOpen={isCommandPaletteOpen} onClose={handleCloseCommandPalette} />
    </ToastProvider>
  );
}

export default App;
