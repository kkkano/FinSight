import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Code2,
  FileText,
  Github,
  Mail,
  Moon,
  Search,
  Sparkles,
  Sun,
  Target,
  TrendingUp,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { buildApiUrl } from '../../config/runtime';
import { apiClient } from '../../api/client';
import type { PredictionTrackRecord } from '../../types/predictions';

import { getSupabaseClient, isSupabaseAuthConfigured } from '../../api/supabaseClient';
import { buildAnonymousSessionId, buildUserSessionId, useStore } from '../../store/useStore';
import { TickerLogo } from '../common/TickerLogo';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { useToast } from '../ui';
import { safeLoginDestination } from './authOptions';

const WELCOME_GATE_KEY = 'finsight-welcome-gate-passed';

type ShowcaseTab = 'research' | 'market' | 'track';

const SHOWCASE_MARKETS = [
  { symbol: 'NVDA', name: 'NVIDIA', exchange: 'NASDAQ', price: '138.60', change: '+3.42%', up: true, spark: '2,26 12,24 22,20 32,22 42,14 52,15 62,8 72,10 82,4' },
  { symbol: 'AAPL', name: 'Apple', exchange: 'NASDAQ', price: '247.15', change: '+1.18%', up: true, spark: '2,22 12,20 22,21 32,17 42,18 52,14 62,12 72,11 82,8' },
  { symbol: 'MSFT', name: 'Microsoft', exchange: 'NASDAQ', price: '448.90', change: '+0.86%', up: true, spark: '2,18 12,19 22,16 32,17 42,15 52,13 62,14 72,10 82,9' },
  { symbol: 'TSLA', name: 'Tesla', exchange: 'NASDAQ', price: '412.30', change: '-1.24%', up: false, spark: '2,8 12,11 22,10 32,15 42,14 52,19 62,17 72,21 82,23' },
  { symbol: 'SPY', name: 'S&P 500 ETF', exchange: 'NYSE', price: '604.80', change: '+0.64%', up: true, spark: '2,24 12,22 22,20 32,19 42,17 52,16 62,13 72,12 82,9' },
  { symbol: 'BABA', name: 'Alibaba', exchange: 'NYSE', price: '92.45', change: '+2.15%', up: true, spark: '2,26 12,23 22,24 32,18 42,19 52,15 62,13 72,11 82,7' },
] as const;

const TRACK_SNAPSHOT = [
  { symbol: 'NVDA', call: '看多', horizon: '5D', delta: '+4.8%', hit: true },
  { symbol: 'MSFT', call: '看多', horizon: '5D', delta: '+2.1%', hit: true },
  { symbol: 'AMD', call: '看空', horizon: '5D', delta: '-3.4%', hit: true },
  { symbol: 'TSLA', call: '看多', horizon: '5D', delta: '-1.6%', hit: false },
] as const;

const markWelcomeGatePassed = (): void => {
  window.sessionStorage.setItem(WELCOME_GATE_KEY, '1');
};

const isAuthenticatedDestination = (path: string): boolean =>
  path === '/chat' || path.startsWith('/chat?') || path === '/history' || path.startsWith('/history?');

export function WelcomePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const {
    authIdentity,
    theme,
    setTheme,
    setAuthIdentity,
    setEntryMode,
    setSessionId,
  } = useStore();
  const [email, setEmail] = useState(authIdentity?.email || '');
  const [otpCode, setOtpCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [githubPending, setGithubPending] = useState(false);
  const oauthErrorShown = useRef(false);
  const [providers, setProviders] = useState<{ github: boolean; email: boolean; status: string } | null>(null);
  const [predictionProtocol, setPredictionProtocol] = useState<PredictionTrackRecord | null>(null);
  const [activeTab, setActiveTab] = useState<ShowcaseTab>('research');

  useEffect(() => {
    const controller = new AbortController();
    fetch(buildApiUrl('/api/auth/providers'), { signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error('provider_unavailable')))
      .then((value) => { if (!controller.signal.aborted) setProviders(value); })
      .catch(() => { if (!controller.signal.aborted) setProviders({ github: false, email: false, status: 'unavailable' }); });
    apiClient.getPredictionTrackRecord(1, 0, controller.signal).then(setPredictionProtocol).catch(() => {});
    return () => controller.abort();
  }, []);

  const destination = useMemo(
    () => safeLoginDestination(new URLSearchParams(location.search).get('from')),
    [location.search],
  );
  const supabaseReady = useMemo(() => isSupabaseAuthConfigured(), []);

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

  const enterReadOnly = () => {
    markWelcomeGatePassed();
    setAuthIdentity(null);
    setEntryMode('anonymous');
    setSessionId(buildAnonymousSessionId());
    navigate(isAuthenticatedDestination(destination) ? '/dashboard/AAPL' : destination, { replace: true });
  };

  const openSymbolReadOnly = (symbol: string) => {
    markWelcomeGatePassed();
    setAuthIdentity(null);
    setEntryMode('anonymous');
    setSessionId(buildAnonymousSessionId());
    navigate(`/dashboard/${encodeURIComponent(symbol)}`, { replace: true });
  };

  const signInWithGithub = async () => {
    const client = getSupabaseClient();
    if (!client || !providers?.github || providers.status !== 'ok') return;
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

  const universeCount = predictionProtocol?.universe.tickers.length || 20;

  return (
    <main className="welcome-page">
      <div className="welcome-backdrop" aria-hidden="true" />
      <header className="welcome-header">
        <div className="welcome-brand">
          <img src="/logo.svg?v=8672cb27dc15" alt="" aria-hidden="true" />
          <span>FinSight</span>
        </div>
        <nav className="welcome-nav" aria-label="公开页面">
          <Link to="/track-record" className="welcome-nav-link">公开战绩</Link>
          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="inline-flex size-8 items-center justify-center rounded-lg border border-transparent hover:border-t-line2 hover:bg-t-hover transition-colors"
            aria-label="切换主题"
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </nav>
      </header>

      <div className="welcome-stage">
        <div className="welcome-columns">
          <section className="welcome-intro" aria-label="FinSight 产品画布">
            <div className="welcome-headline-block">
              <h1 className="welcome-title">
                有据可查的
                <br />
                <span>AI 投研终端</span>
              </h1>
              <div className="welcome-scene-tabs" role="tablist" aria-label="产品画面切换">
                {[
                  { id: 'research' as const, label: '深度研报', Icon: Sparkles },
                  { id: 'market' as const, label: '全球行情', Icon: TrendingUp },
                  { id: 'track' as const, label: '公开战绩', Icon: Target },
                ].map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === id}
                    onClick={() => setActiveTab(id)}
                    className={`welcome-scene-tab ${activeTab === id ? 'is-active' : ''}`}
                  >
                    <Icon size={13} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="welcome-terminal" aria-label="产品工作台实时画面">
              <div className="welcome-terminal-chrome">
                <div className="welcome-terminal-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <div className="welcome-terminal-addr">
                  {activeTab === 'research' && 'finsight://research/NVDA-valuation'}
                  {activeTab === 'market' && 'finsight://market/global-10k'}
                  {activeTab === 'track' && 'finsight://track-record/live'}
                </div>
                <span className="welcome-live-pill">
                  <span className="welcome-live-dot" />
                  示例
                </span>
              </div>

              {activeTab === 'research' && (
                <div className="welcome-canvas">
                  <div className="welcome-prompt-bar">
                    <TickerLogo symbol="NVDA" name="NVIDIA" size={24} />
                    <div className="welcome-prompt-text">NVDA 财报前估值处于近 5 年什么分位？</div>
                    <span className="welcome-metric-badge">PE 38.4x · P62</span>
                  </div>

                  <div className="welcome-pipeline" aria-label="研究执行链路">
                    <span className="welcome-step-chip">
                      <FileText size={11} style={{ color: 'var(--t-amber)' }} />
                      SEC 10-Q
                      <Check size={11} className="text-t-text3" />
                    </span>
                    <span className="welcome-step-arrow" aria-hidden="true">→</span>
                    <span className="welcome-step-chip">
                      <Code2 size={11} style={{ color: 'var(--t-violet)' }} />
                      Python 分位计算
                      <Check size={11} className="text-t-text3" />
                    </span>
                    <span className="welcome-step-arrow" aria-hidden="true">→</span>
                    <span className="welcome-step-chip">
                      <TrendingUp size={11} style={{ color: 'var(--t-teal)' }} />
                      估值带成图
                      <Check size={11} className="text-t-text3" />
                    </span>
                  </div>

                  <div className="welcome-chart-frame">
                    <div className="welcome-chart-meta">
                      <span>NVDA · Forward P/E (5Y)</span>
                      <div className="welcome-chart-legend">
                        <span><i style={{ background: 'rgb(var(--t-accent))' }} />估值曲线</span>
                        <span><i style={{ background: 'var(--t-amber)' }} />P50 中枢 34.1x</span>
                      </div>
                    </div>
                    <svg viewBox="0 0 560 148" width="100%" aria-hidden="true" className="welcome-chart-svg">
                      <defs>
                        <linearGradient id="welcomeAreaGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="rgb(var(--t-accent))" stopOpacity="0.22" />
                          <stop offset="100%" stopColor="rgb(var(--t-accent))" stopOpacity="0.0" />
                        </linearGradient>
                      </defs>
                      <rect x="0" y="34" width="560" height="54" fill="rgb(var(--t-accent))" fillOpacity="0.05" />
                      <line x1="0" y1="34" x2="560" y2="34" stroke="var(--t-line-2)" strokeDasharray="3 4" />
                      <line x1="0" y1="62" x2="560" y2="62" stroke="var(--t-amber)" strokeOpacity="0.55" strokeDasharray="4 4" />
                      <line x1="0" y1="88" x2="560" y2="88" stroke="var(--t-line-2)" strokeDasharray="3 4" />
                      <line x1="0" y1="122" x2="560" y2="122" stroke="var(--t-line)" />
                      <text x="6" y="30" fill="var(--t-text-3)" fontSize="9.5">P75 · 46.2x</text>
                      <text x="6" y="58" fill="var(--t-amber)" fontSize="9.5">P50 · 34.1x</text>
                      <text x="6" y="84" fill="var(--t-text-3)" fontSize="9.5">P25 · 26.8x</text>
                      <path
                        d="M 12 96 L 52 88 L 92 74 L 132 104 L 172 112 L 212 92 L 252 68 L 292 48 L 332 58 L 372 36 L 412 44 L 452 54 L 492 46 L 532 50 L 532 122 L 12 122 Z"
                        fill="url(#welcomeAreaGrad)"
                      />
                      <polyline
                        points="12,96 52,88 92,74 132,104 172,112 212,92 252,68 292,48 332,58 372,36 412,44 452,54 492,46 532,50"
                        fill="none"
                        stroke="rgb(var(--t-accent))"
                        strokeWidth="2.2"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                      <circle cx="532" cy="50" r="8" fill="rgb(var(--t-accent))" fillOpacity="0.18" />
                      <circle cx="532" cy="50" r="3.5" fill="rgb(var(--t-accent))" />
                      <text x="12" y="138" fill="var(--t-text-3)" fontSize="9.5">2022</text>
                      <text x="148" y="138" fill="var(--t-text-3)" fontSize="9.5">2023</text>
                      <text x="284" y="138" fill="var(--t-text-3)" fontSize="9.5">2024</text>
                      <text x="418" y="138" fill="var(--t-text-3)" fontSize="9.5">2025</text>
                      <text x="518" y="138" fill="var(--t-text-2)" fontSize="9.5" fontWeight="600">NOW</text>
                    </svg>
                  </div>

                  <div className="welcome-provenance">
                    <span>SEC EDGAR · 10-Q</span>
                    <span>YFinance · 实时行情</span>
                    <span>Python 沙箱 · 0.4s</span>
                  </div>
                </div>
              )}

              {activeTab === 'market' && (
                <div className="welcome-canvas">
                  <div className="welcome-search-preview">
                    <Search size={13} className="text-t-text3" />
                    <span>10,360+ 官方标的 · 模糊搜索 / 热门排行</span>
                    <kbd>⌘K</kbd>
                  </div>
                  <div className="welcome-ticker-grid">
                    {SHOWCASE_MARKETS.map((item) => (
                      <button
                        key={item.symbol}
                        type="button"
                        className="welcome-ticker-tile"
                        onClick={() => openSymbolReadOnly(item.symbol)}
                      >
                        <div className="welcome-ticker-top">
                          <TickerLogo symbol={item.symbol} name={item.name} size={26} />
                          <div className="min-w-0 flex-1 text-left">
                            <div className="welcome-ticker-sym">{item.symbol}</div>
                            <div className="welcome-ticker-name">{item.name}</div>
                          </div>
                          <ArrowUpRight size={13} className="welcome-ticker-arrow" />
                        </div>
                        <div className="welcome-ticker-bottom">
                          <svg viewBox="0 0 84 28" width="68" height="22" aria-hidden="true">
                            <polyline
                              points={item.spark}
                              fill="none"
                              stroke={item.up ? 'var(--t-up)' : 'var(--t-down)'}
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                          <div className="text-right">
                            <div className="welcome-ticker-price">{item.price}</div>
                            <div className={`welcome-ticker-chg ${item.up ? 'is-up' : 'is-down'}`}>
                              {item.change}
                            </div>
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {activeTab === 'track' && (
                <div className="welcome-canvas">
                  <div className="welcome-track-kpis">
                    <div className="welcome-kpi-box">
                      <span className="welcome-kpi-label">覆盖标的</span>
                      <strong>{universeCount}</strong>
                    </div>
                    <div className="welcome-kpi-box">
                      <span className="welcome-kpi-label">验证机制</span>
                      <strong>到期自动对账</strong>
                    </div>
                    <div className="welcome-kpi-box">
                      <span className="welcome-kpi-label">公开审计</span>
                      <strong>零删改</strong>
                    </div>
                  </div>
                  <div className="welcome-track-list">
                    {TRACK_SNAPSHOT.map((row) => (
                      <div className="welcome-track-row" key={row.symbol}>
                        <TickerLogo symbol={row.symbol} size={22} />
                        <span className="welcome-track-sym">{row.symbol}</span>
                        <span className="welcome-track-pill">{row.call} · {row.horizon}</span>
                        <span className={`welcome-track-delta ${row.hit ? 'is-up' : 'is-down'}`}>
                          {row.delta}
                        </span>
                        <span className={`welcome-track-status ${row.hit ? 'is-hit' : 'is-miss'}`}>
                          {row.hit ? '命中' : '偏差'}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="welcome-track-footer">
                    <Link to="/track-record" className="welcome-track-link">
                      查看完整公开战绩
                      <ArrowUpRight size={13} />
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </section>

          <section className="welcome-login" aria-label="登录">
            <div className="welcome-login-head">
              <h2>进入工作台</h2>
              <p>同步对话、自选与研究记录</p>
            </div>
            {authIdentity?.userId ? (
              <>
                <p className="truncate text-t-text2">{authIdentity.email || '已登录'}</p>
                <Button className="welcome-button" onClick={() => enterAuthenticated(authIdentity.userId, authIdentity.email)}>
                  继续使用 <ArrowRight size={15} />
                </Button>
              </>
            ) : (
              <>
                {providers?.status === 'ok' && providers.github && supabaseReady && (
                  <>
                    <button
                      type="button"
                      className="welcome-button github-button"
                      onClick={() => void signInWithGithub()}
                      disabled={githubPending}
                    >
                      <Github size={18} />
                      {githubPending ? '正在前往 GitHub…' : '使用 GitHub 登录'}
                    </button>
                    {providers.email && <div className="email-divider">或用邮箱</div>}
                  </>
                )}
                {providers?.status === 'ok' && providers.email && supabaseReady ? (
                  <form
                    className="flex flex-col gap-2.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void (codeSent ? verifyCode() : sendCode());
                    }}
                  >
                    <Input
                      label="邮箱"
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="name@example.com"
                      autoComplete="email"
                    />
                    {!codeSent ? (
                      <Button type="submit" variant="secondary" className="welcome-button" disabled={sending}>
                        <Mail size={14} />
                        {sending ? '发送中' : '发送验证码'}
                      </Button>
                    ) : (
                      <>
                        <Input
                          label="验证码"
                          value={otpCode}
                          onChange={(event) => setOtpCode(event.target.value)}
                          autoComplete="one-time-code"
                        />
                        <Button type="submit" className="welcome-button" disabled={verifying || !otpCode.trim()}>
                          {verifying ? '验证中' : '验证并登录'}
                        </Button>
                        <button
                          type="button"
                          className="text-xs text-t-text3 hover:text-t-text2"
                          disabled={sending}
                          onClick={() => void sendCode()}
                        >
                          重新发送验证码
                        </button>
                      </>
                    )}
                  </form>
                ) : !providers ? (
                  <p role="status">正在加载登录方式…</p>
                ) : !providers.github ? (
                  <p role="status">登录暂时出了点问题，行情和战绩可以先看。</p>
                ) : null}
              </>
            )}
            <button
              type="button"
              className="welcome-readonly-btn"
              onClick={enterReadOnly}
            >
              先逛逛，行情和战绩不用登录也能看
              <ArrowRight size={14} />
            </button>
          </section>
        </div>
      </div>
    </main>
  );
}
