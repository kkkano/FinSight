import { ArrowRight, Mail, Moon, Sun } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { buildApiUrl } from '../../config/runtime';
import { getSupabaseClient, isSupabaseAuthConfigured } from '../../api/supabaseClient';
import { buildAnonymousSessionId, buildUserSessionId, useStore } from '../../store/useStore';
import { applyThemeClass } from '../../store/theme';
import type { Theme } from '../../store/stateTypes';
import { Button, Input, useToast } from '../ui';
import { safeLoginDestination } from './authOptions';
import { BRAND_LOGO_URL } from '../../constants/brand';

const WELCOME_GATE_KEY = 'finsight-welcome-gate-passed';

const defaultDashboard = '/dashboard/GOOGL';
const welcomeThemeKey = 'finsight-welcome-theme';

function ProductCapabilityGraphic() {
  return (
    <figure className="welcome-diagram" aria-label="FinSight 核心研究能力示意图">
      <svg
        className="welcome-diagram-svg"
        viewBox="0 0 1040 340"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="提问规划、金融图表与原理图解混排、引用原文核验与实时行情看板"
      >
        <defs>
          <linearGradient id="welcome-area-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--w-line-primary)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--w-line-primary)" stopOpacity="0" />
          </linearGradient>
          <marker id="welcome-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
            <path d="M1 1.5L8.5 5L1 8.5" stroke="var(--w-accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </marker>
        </defs>

        {/* Left module: Autonomous Research Planning & Multi-Source Retrieval */}
        <g>
          <rect x="16" y="20" width="268" height="300" rx="16" fill="var(--w-card)" stroke="var(--w-border)" />
          <text x="38" y="50" fill="var(--w-fg)" fontSize="13.5" fontWeight="600">自主规划与取数</text>

          {/* Question pill */}
          <rect x="38" y="68" width="224" height="36" rx="10" fill="var(--w-elevated)" stroke="var(--w-border)" />
          <text x="52" y="90" fill="var(--w-fg)" fontSize="12">QQQ 走势与利率传导？</text>

          {/* Folded F badge + TODO checklist */}
          <g transform="translate(38 122)">
            <path fill="#FF8C00" d="M0.7 15.4 3.6 4.5Q4.5 1.4 7.6 1.4H16.1L13.9 4.9H7.6L7 7H12.5L10.2 10.5H6.05Z" />
            <path fill="#2979FF" d="M2.8 15.4 6.65 11.9H11.1L15.8 4.5 13.65 12.3Q12.9 15.4 9.9 15.4Z" />
            <text x="24" y="13" fill="var(--w-muted)" fontSize="11.5" fontWeight="500">Thinking · 3 步任务</text>
          </g>

          <g transform="translate(38 152)">
            <circle cx="8" cy="8" r="6" fill="var(--w-up-soft)" stroke="var(--w-up)" strokeWidth="1.2" />
            <path d="M5.4 8.2L7.2 10L10.8 6.3" stroke="var(--w-up)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            <text x="22" y="12" fill="var(--w-fg)" fontSize="12">拉取日线与预热均线</text>
          </g>

          <g transform="translate(38 184)">
            <circle cx="8" cy="8" r="6" fill="var(--w-up-soft)" stroke="var(--w-up)" strokeWidth="1.2" />
            <path d="M5.4 8.2L7.2 10L10.8 6.3" stroke="var(--w-up)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            <text x="22" y="12" fill="var(--w-fg)" fontSize="12">核对 SEC 财报与日程</text>
          </g>

          <g transform="translate(38 216)">
            <circle cx="8" cy="8" r="6" fill="var(--w-up-soft)" stroke="var(--w-up)" strokeWidth="1.2" />
            <path d="M5.4 8.2L7.2 10L10.8 6.3" stroke="var(--w-up)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            <text x="22" y="12" fill="var(--w-fg)" fontSize="12">生成图表与原理图解</text>
          </g>

          {/* Source pills */}
          <line x1="38" y1="252" x2="262" y2="252" stroke="var(--w-border)" />
          <g transform="translate(38 268)">
            <rect x="0" y="0" width="52" height="24" rx="12" fill="var(--w-elevated)" stroke="var(--w-border)" />
            <text x="26" y="15.5" textAnchor="middle" fill="var(--w-muted)" fontSize="10.5">SEC</text>
            <rect x="58" y="0" width="52" height="24" rx="12" fill="var(--w-elevated)" stroke="var(--w-border)" />
            <text x="84" y="15.5" textAnchor="middle" fill="var(--w-muted)" fontSize="10.5">行情</text>
            <rect x="116" y="0" width="52" height="24" rx="12" fill="var(--w-elevated)" stroke="var(--w-border)" />
            <text x="142" y="15.5" textAnchor="middle" fill="var(--w-muted)" fontSize="10.5">宏观</text>
            <rect x="174" y="0" width="50" height="24" rx="12" fill="var(--w-elevated)" stroke="var(--w-border)" />
            <text x="199" y="15.5" textAnchor="middle" fill="var(--w-muted)" fontSize="10.5">新闻</text>
          </g>
        </g>

        {/* Flow arrow 1 -> 2 */}
        <line x1="288" y1="170" x2="318" y2="170" stroke="var(--w-accent)" strokeWidth="1.5" strokeDasharray="3 3" markerEnd="url(#welcome-arrow)" />

        {/* Center module: Financial Chart + Freeform SVG Mechanism Diagram */}
        <g>
          <rect x="324" y="20" width="404" height="300" rx="16" fill="var(--w-card)" stroke="var(--w-border)" />
          <text x="348" y="50" fill="var(--w-fg)" fontSize="13.5" fontWeight="600">金融图表与原理图解混排</text>

          {/* Period tabs */}
          <g transform="translate(576 35)">
            <rect x="0" y="0" width="128" height="22" rx="11" fill="var(--w-elevated)" />
            <text x="21" y="14.5" textAnchor="middle" fill="var(--w-muted)" fontSize="10">1M</text>
            <rect x="42" y="2" width="40" height="18" rx="9" fill="var(--w-fg)" />
            <text x="62" y="14.5" textAnchor="middle" fill="var(--w-bg)" fontSize="10" fontWeight="600">3M</text>
            <text x="104" y="14.5" textAnchor="middle" fill="var(--w-muted)" fontSize="10">1Y</text>
          </g>

          {/* Financial chart area */}
          <g transform="translate(348 70)">
            <line x1="0" y1="22" x2="356" y2="22" stroke="var(--w-grid)" strokeDasharray="3 4" />
            <line x1="0" y1="62" x2="356" y2="62" stroke="var(--w-grid)" strokeDasharray="3 4" />
            <line x1="0" y1="102" x2="356" y2="102" stroke="var(--w-grid)" strokeDasharray="3 4" />

            {/* Price area gradient + curve */}
            <path
              d="M0 78 L28 70 L56 64 L84 68 L112 52 L140 58 L168 74 L196 92 L224 84 L252 62 L280 50 L308 42 L332 34 L350 28 V116 H0 Z"
              fill="url(#welcome-area-fill)"
            />
            {/* MA20 amber curve */}
            <path
              d="M0 82 Q60 72 120 66 T230 74 T350 42"
              stroke="var(--w-amber)"
              strokeWidth="1.6"
              strokeLinecap="round"
              fill="none"
            />
            {/* Primary close line */}
            <path
              d="M0 78 L28 70 L56 64 L84 68 L112 52 L140 58 L168 74 L196 92 L224 84 L252 62 L280 50 L308 42 L332 34 L350 28"
              stroke="var(--w-line-primary)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
            <circle cx="350" cy="28" r="3.8" fill="var(--w-line-primary)" stroke="var(--w-card)" strokeWidth="2" />

            {/* Legend */}
            <line x1="0" y1="8" x2="12" y2="8" stroke="var(--w-line-primary)" strokeWidth="2" />
            <text x="18" y="11" fill="var(--w-muted)" fontSize="10.5">收盘价</text>
            <line x1="62" y1="8" x2="74" y2="8" stroke="var(--w-amber)" strokeWidth="1.6" />
            <text x="80" y="11" fill="var(--w-muted)" fontSize="10.5">MA20</text>
          </g>

          {/* Divider between chart and freeform SVG diagram */}
          <line x1="348" y1="204" x2="704" y2="204" stroke="var(--w-border)" />

          {/* Freeform SVG causal mechanism chain */}
          <g transform="translate(348 224)">
            <rect x="0" y="10" width="98" height="58" rx="11" fill="var(--w-elevated)" stroke="var(--w-border)" />
            <text x="49" y="36" textAnchor="middle" fill="var(--w-fg)" fontSize="11.5" fontWeight="600">利率下行</text>
            <text x="49" y="54" textAnchor="middle" fill="var(--w-muted)" fontSize="10">美债收益率回落</text>

            <line x1="100" y1="39" x2="124" y2="39" stroke="var(--w-accent)" strokeWidth="1.5" markerEnd="url(#welcome-arrow)" />

            <rect x="129" y="10" width="98" height="58" rx="11" fill="var(--w-elevated)" stroke="var(--w-amber)" />
            <text x="178" y="36" textAnchor="middle" fill="var(--w-amber)" fontSize="11.5" fontWeight="600">贴现率下降</text>
            <text x="178" y="54" textAnchor="middle" fill="var(--w-muted)" fontSize="10">现金流现值抬升</text>

            <line x1="229" y1="39" x2="253" y2="39" stroke="var(--w-accent)" strokeWidth="1.5" markerEnd="url(#welcome-arrow)" />

            <rect x="258" y="10" width="98" height="58" rx="11" fill="var(--w-elevated)" stroke="var(--w-up)" />
            <text x="307" y="36" textAnchor="middle" fill="var(--w-up)" fontSize="11.5" fontWeight="600">估值扩张</text>
            <text x="307" y="54" textAnchor="middle" fill="var(--w-muted)" fontSize="10">成长倍数支撑</text>
          </g>
        </g>

        {/* Flow arrow 2 -> 3 */}
        <line x1="732" y1="170" x2="762" y2="170" stroke="var(--w-accent)" strokeWidth="1.5" strokeDasharray="3 3" markerEnd="url(#welcome-arrow)" />

        {/* Right module: Citation Verification & Candlestick Dashboard */}
        <g>
          <rect x="768" y="20" width="256" height="300" rx="16" fill="var(--w-card)" stroke="var(--w-border)" />
          <text x="790" y="50" fill="var(--w-fg)" fontSize="13.5" fontWeight="600">原文核查与实时看板</text>

          {/* Citation card */}
          <rect x="790" y="68" width="212" height="86" rx="12" fill="var(--w-elevated)" stroke="var(--w-border)" />
          <rect x="804" y="84" width="122" height="7" rx="3.5" fill="var(--w-fg)" fillOpacity="0.22" />
          <rect x="932" y="81" width="22" height="14" rx="7" fill="var(--w-accent-soft)" />
          <text x="943" y="91" textAnchor="middle" fill="var(--w-accent)" fontSize="9.5" fontWeight="600">[1]</text>
          <rect x="804" y="104" width="150" height="7" rx="3.5" fill="var(--w-fg)" fillOpacity="0.14" />
          <rect x="804" y="124" width="84" height="18" rx="9" fill="var(--w-up-soft)" />
          <text x="846" y="136.5" textAnchor="middle" fill="var(--w-up)" fontSize="10" fontWeight="600">引用可核对</text>

          {/* Real candlestick mini chart */}
          <g transform="translate(790 176)">
            <rect x="0" y="0" width="212" height="122" rx="12" fill="var(--w-elevated)" stroke="var(--w-border)" />
            <text x="14" y="22" fill="var(--w-muted)" fontSize="10.5">K 线 · 财报 · 估值</text>

            {/* Candlesticks */}
            <g transform="translate(18 36)">
              <line x1="10" y1="30" x2="10" y2="66" stroke="var(--w-up)" strokeWidth="1.4" />
              <rect x="6" y="38" width="8" height="20" rx="1.5" fill="var(--w-up)" />

              <line x1="34" y1="22" x2="34" y2="54" stroke="var(--w-up)" strokeWidth="1.4" />
              <rect x="30" y="28" width="8" height="18" rx="1.5" fill="var(--w-up)" />

              <line x1="58" y1="26" x2="58" y2="62" stroke="var(--w-down)" strokeWidth="1.4" />
              <rect x="54" y="32" width="8" height="22" rx="1.5" fill="var(--w-down)" />

              <line x1="82" y1="36" x2="82" y2="70" stroke="var(--w-down)" strokeWidth="1.4" />
              <rect x="78" y="44" width="8" height="18" rx="1.5" fill="var(--w-down)" />

              <line x1="106" y1="24" x2="106" y2="58" stroke="var(--w-up)" strokeWidth="1.4" />
              <rect x="102" y="32" width="8" height="18" rx="1.5" fill="var(--w-up)" />

              <line x1="130" y1="14" x2="130" y2="48" stroke="var(--w-up)" strokeWidth="1.4" />
              <rect x="126" y="20" width="8" height="20" rx="1.5" fill="var(--w-up)" />

              <line x1="154" y1="8" x2="154" y2="38" stroke="var(--w-up)" strokeWidth="1.4" />
              <rect x="150" y="14" width="8" height="18" rx="1.5" fill="var(--w-up)" />

              <line x1="176" y1="12" x2="176" y2="40" stroke="var(--w-up)" strokeWidth="1.4" />
              <rect x="172" y="16" width="8" height="14" rx="1.5" fill="var(--w-up)" />
            </g>
          </g>
        </g>
      </svg>
    </figure>
  );
}

const markWelcomeGatePassed = (): void => {
  try {
    window.sessionStorage.setItem(WELCOME_GATE_KEY, '1');
  } catch { /* ignore restricted storage */ }
};

const readWelcomeTheme = (): Theme => {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(welcomeThemeKey) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
};

const writeWelcomeTheme = (value: Theme): void => {
  try {
    window.localStorage.setItem(welcomeThemeKey, value);
  } catch { /* ignore restricted storage */ }
};

const isAuthenticatedDestination = (path: string): boolean =>
  path === '/chat' || path.startsWith('/chat?') || path === '/history' || path.startsWith('/history?');

export function WelcomePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const {
    authIdentity,
    theme: workspaceTheme,
    setAuthIdentity,
    setEntryMode,
    setSessionId,
  } = useStore();
  const [theme, setTheme] = useState<Theme>(readWelcomeTheme);
  const [emailOpen, setEmailOpen] = useState(false);
  const [email, setEmail] = useState(authIdentity?.email || '');
  const [otpCode, setOtpCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [githubPending, setGithubPending] = useState(false);
  const oauthErrorShown = useRef(false);
  const [providers, setProviders] = useState<{ github: boolean; email: boolean; status: string } | null>(null);

  // 欢迎页默认深色，离开时恢复工作区选定的主题。
  useLayoutEffect(() => {
    applyThemeClass(theme);
    return () => applyThemeClass(workspaceTheme);
  }, [theme, workspaceTheme]);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    writeWelcomeTheme(next);
  };

  useEffect(() => {
    const controller = new AbortController();
    fetch(buildApiUrl('/api/auth/providers'), { signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error('provider_unavailable')))
      .then((value) => { if (!controller.signal.aborted) setProviders(value); })
      .catch(() => { if (!controller.signal.aborted) setProviders({ github: false, email: false, status: 'unavailable' }); });
    return () => controller.abort();
  }, []);

  const destination = useMemo(
    () => safeLoginDestination(new URLSearchParams(location.search).get('from')),
    [location.search],
  );
  const supabaseReady = useMemo(() => isSupabaseAuthConfigured(), []);
  const canSignIn = (provider: 'github' | 'email') => {
    if (supabaseReady && providers?.status === 'ok' && providers[provider]) return true;
    if (supabaseReady && !providers) {
      toast({ type: 'info', title: '正在加载登录方式，请稍后重试' });
    } else {
      toast({ type: 'error', title: '登录暂时不可用', message: '可以先查看行情和公开战绩。' });
    }
    return false;
  };

  const enterAuthenticated = (userId: string, userEmail: string | null) => {
    markWelcomeGatePassed();
    setAuthIdentity({ userId, email: userEmail });
    setEntryMode('authenticated');
    setSessionId(buildUserSessionId(userId));
    navigate(destination, { replace: true });
  };

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('auth_callback') !== 'github') return;
    if (params.has('error') || new URLSearchParams(location.hash.slice(1)).has('error')) {
      if (!oauthErrorShown.current) toast({ type: 'error', title: 'GitHub 登录未完成', message: '授权被取消，或者链接过期了，再试一次就好。' });
      oauthErrorShown.current = true;
      return;
    }
    if (!authIdentity?.userId) return;
    markWelcomeGatePassed();
    setEntryMode('authenticated');
    setSessionId(buildUserSessionId(authIdentity.userId));
    navigate(destination, { replace: true });
  }, [authIdentity?.userId, destination, location.search, location.hash, navigate, setEntryMode, setSessionId, toast]);

  const openDashboard = () => {
    markWelcomeGatePassed();
    if (authIdentity?.userId) {
      navigate(defaultDashboard);
      return;
    }
    setAuthIdentity(null);
    setEntryMode('anonymous');
    setSessionId(buildAnonymousSessionId());
    const hasDestination = new URLSearchParams(location.search).has('from');
    navigate(hasDestination && !isAuthenticatedDestination(destination) ? destination : defaultDashboard, { replace: true });
  };

  const signInWithGithub = async () => {
    if (!canSignIn('github')) return;
    const client = getSupabaseClient();
    if (!client) return;
    setEmailOpen(false);
    setGithubPending(true);
    try {
      const callback = new URL('/welcome', window.location.origin);
      callback.searchParams.set('from', destination);
      callback.searchParams.set('auth_callback', 'github');
      const { error } = await client.auth.signInWithOAuth({ provider: 'github', options: {
        redirectTo: callback.toString(), scopes: 'read:user user:email',
      } });
      if (error) throw error;
    } catch (error) {
      toast({ type: 'error', title: 'GitHub 登录未完成', message: error instanceof Error ? error.message : '登录没成功，稍后再试一次。' });
      setGithubPending(false);
    }
  };

  const sendCode = async () => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) {
      toast({ type: 'error', title: '请输入有效邮箱' });
      return;
    }
    const client = getSupabaseClient();
    if (!client) {
      toast({ type: 'error', title: '登录暂时不可用', message: '行情和战绩可以先看，稍后再试登录。' });
      return;
    }
    setSending(true);
    try {
      const { error } = await client.auth.signInWithOtp({
        email: normalizedEmail,
        options: { shouldCreateUser: true },
      });
      if (error) throw error;
      setCodeSent(true);
      toast({ type: 'success', title: '验证码已发送' });
    } catch (error) {
      toast({
        type: 'error',
        title: '发送失败',
        message: error instanceof Error ? error.message : '验证码没发出去，稍后再试一次。',
      });
    } finally {
      setSending(false);
    }
  };

  const verifyCode = async () => {
    const client = getSupabaseClient();
    const normalizedEmail = email.trim().toLowerCase();
    const token = otpCode.trim();
    if (!client || !normalizedEmail || !token) return;
    setVerifying(true);
    try {
      const { data, error } = await client.auth.verifyOtp({
        email: normalizedEmail,
        token,
        type: 'email',
      });
      if (error) throw error;
      const userId = String(data.user?.id || data.session?.user?.id || '').trim();
      if (!userId) throw new Error('没有收到完整的登录信息，请重新登录。');
      enterAuthenticated(userId, data.user?.email || data.session?.user?.email || normalizedEmail);
    } catch (error) {
      toast({
        type: 'error',
        title: '验证码无效',
        message: error instanceof Error ? error.message : '请核对邮箱里的验证码，再试一次。',
      });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <main className="welcome-page" id="main-content">
      <div className="welcome-layout">
        <header className="welcome-header">
          <div className="welcome-brand">
            <img src={BRAND_LOGO_URL} alt="" />
            <span>FinSight</span>
          </div>
          <nav className="welcome-nav" aria-label="公开页面">
            <Link to="/track-record">公开战绩</Link>
            <button type="button" onClick={toggleTheme} aria-label="切换主题">
              {theme === 'dark' ? <Sun size={18} strokeWidth={1.8} /> : <Moon size={18} strokeWidth={1.8} />}
            </button>
          </nav>
        </header>

        <div className="welcome-stage">
          <section className="welcome-intro" aria-labelledby="welcome-title">
            <h1 className="welcome-title" id="welcome-title">用 AI 读懂一家公司</h1>
            <p className="welcome-subtitle">对比历季财报，跟踪公司动态，点开引用核对原文。</p>

            <div className="welcome-actions">
              {authIdentity?.userId ? (
                <button
                  type="button"
                  className="welcome-primary"
                  onClick={() => enterAuthenticated(authIdentity.userId, authIdentity.email)}
                >
                  继续使用 <ArrowRight size={17} strokeWidth={2} />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="welcome-primary"
                    onClick={() => void signInWithGithub()}
                    disabled={githubPending || sending || verifying}
                  >
                    <svg className="welcome-github-icon" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 .3C5.37.3 0 5.67 0 12.3c0 5.3 3.44 9.8 8.2 11.38.6.1.82-.26.82-.58 0-.28-.01-1.03-.02-2.03-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.75.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.31-.54-1.53.12-3.18 0 0 1.01-.32 3.3 1.23a11.6 11.6 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.65.24 2.87.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.82 1.1.82 2.22 0 1.61-.02 2.9-.02 3.29 0 .32.22.69.83.57C20.57 22.1 24 17.6 24 12.3 24 5.67 18.63.3 12 .3Z" />
                    </svg>
                    {githubPending ? '正在前往 GitHub…' : '使用 GitHub 登录'}
                  </button>
                  <button
                    type="button"
                    className="welcome-email"
                    aria-expanded={emailOpen}
                    disabled={githubPending}
                    onClick={() => {
                      if (canSignIn('email')) setEmailOpen(!emailOpen);
                    }}
                  >
                    邮箱验证码登录
                  </button>
                </>
              )}
              <button type="button" className="welcome-visitor" onClick={openDashboard}>
                直接看行情 <ArrowRight size={16} strokeWidth={1.9} />
              </button>
            </div>

            {emailOpen && !authIdentity?.userId && (
              <form
                className="welcome-email-form"
                aria-label="邮箱验证码登录"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!sending && !verifying) void (codeSent ? verifyCode() : sendCode());
                }}
              >
                <Input
                  label="邮箱"
                  type="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setCodeSent(false);
                    setOtpCode('');
                  }}
                  placeholder="name@example.com"
                  autoComplete="email"
                  disabled={sending || verifying}
                  required
                  autoFocus={!codeSent}
                />
                {codeSent && (
                  <Input
                    label="验证码"
                    value={otpCode}
                    onChange={(event) => setOtpCode(event.target.value)}
                    autoComplete="one-time-code"
                    disabled={sending || verifying}
                    required
                    autoFocus
                  />
                )}
                <Button type="submit" variant="primary" disabled={sending || verifying || (codeSent && !otpCode.trim())}>
                  {codeSent ? (
                    verifying ? '验证中' : '验证并登录'
                  ) : (
                    <><Mail size={14} />{sending ? '发送中' : '发送验证码'}</>
                  )}
                </Button>
                {codeSent && (
                  <Button type="button" variant="ghost" disabled={sending || verifying} onClick={() => void sendCode()}>
                    {sending ? '发送中' : '重新发送验证码'}
                  </Button>
                )}
              </form>
            )}
          </section>

          <ProductCapabilityGraphic />
        </div>
      </div>
    </main>
  );
}
