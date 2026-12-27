import { ArrowRight, ArrowUpRight, Mail, Moon, Sun } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { buildApiUrl } from '../../config/runtime';
import { getSupabaseClient, isSupabaseAuthConfigured } from '../../api/supabaseClient';
import { buildAnonymousSessionId, useStore } from '../../store/useStore';
import { applyThemeClass } from '../../store/theme';
import type { Theme } from '../../store/stateTypes';
import { Button, Input, useToast } from '../ui';
import { safeLoginDestination } from './authOptions';
import { BRAND_LOGO_URL } from '../../constants/brand';

const WELCOME_GATE_KEY = 'finsight-welcome-gate-passed';

const defaultDashboard = '/dashboard/GOOGL';
const welcomeThemeKey = 'finsight-welcome-theme';

const sampleCurve = `
  M0 183 C34 174 49 167 77 169 S129 155 156 158 S202 139 249 141 S278 121 346 134 S425 141 461 128
  S516 114 546 123 S588 119 614 122 S671 102 704 99 S739 108 773 97 S809 95 835 89 S873 103 909 94
  C940 88 962 71 987 70 S1017 64 1033 58 S1055 46 1082 51 S1128 56 1156 43 S1196 17 1221 19 S1249 16
  1268 9 S1293 3 1306 4
`;

const AAPL_Q2_SEC_URL = 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000067/a8-kex991q2202403302024.htm';
const AAPL_Q3_SEC_URL = 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000080/a8-kex991q3202406292024.htm';

function MarketPreview() {
  const [tab, setTab] = useState<'market' | 'review'>('market');
  const [stage, setStage] = useState<'q2' | 'q3'>('q3');

  return (
    <figure
      className="welcome-preview"
      aria-label={tab === 'market' ? '英伟达行情和财报核验示例' : '苹果真实历史财报跨季复核案例'}
    >
      <figcaption className="welcome-window-bar">
        <i /><i /><i />
        <div className="welcome-preview-tabs" role="tablist" aria-label="示例视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'market'}
            className={tab === 'market' ? 'is-active' : undefined}
            onClick={() => setTab('market')}
          >
            行情示例
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'review'}
            className={tab === 'review' ? 'is-active' : undefined}
            onClick={() => setTab('review')}
          >
            真实财报复核 · AAPL
          </button>
        </div>
        <span>{tab === 'market' ? '示例数据' : 'SEC 真实披露'}</span>
      </figcaption>
      {tab === 'market' ? (
        <div className="welcome-chart">
          <div className="welcome-preview-head">
            <h2>NVDA · NVIDIA</h2>
            <span>[Q3 10-Q 已核验]</span>
          </div>
          <p className="welcome-quote">$142.80 <span>+3.45%</span></p>
          <svg className="welcome-plot" viewBox="0 0 1306 192" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="welcome-shade" x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="currentColor" stopOpacity=".23" />
                <stop offset="1" stopColor="currentColor" stopOpacity=".018" />
              </linearGradient>
            </defs>
            <path d={`${sampleCurve} V192 H0 Z`} fill="url(#welcome-shade)" />
            <path d={sampleCurve} fill="none" stroke="currentColor" strokeWidth="4" />
          </svg>
        </div>
      ) : (
        <div className="welcome-review-case" role="tabpanel" aria-label="苹果真实历史财报复核">
          <div className="welcome-review-top">
            <div>
              <h2>AAPL · 服务收入能否抵消硬件下滑？</h2>
              <p className="welcome-review-meta">免登录只读复核案例 · 单位：亿美元（单季度同比，取自苹果官方 SEC Exhibit 99.1）</p>
            </div>
            <div className="welcome-review-steps" role="group" aria-label="复核时间点">
              <button
                type="button"
                className={stage === 'q2' ? 'is-active' : undefined}
                aria-pressed={stage === 'q2'}
                onClick={() => setStage('q2')}
              >
                2024-05 · Q2 原判断
              </button>
              <button
                type="button"
                className={stage === 'q3' ? 'is-active' : undefined}
                aria-pressed={stage === 'q3'}
                onClick={() => setStage('q3')}
              >
                2024-08 · Q3 新财报复核
              </button>
            </div>
          </div>

          {stage === 'q2' ? (
            <div className="welcome-review-body">
              <p className="welcome-review-verdict">
                <strong>上次判断（FY2024 Q2）：不能完全抵消。</strong>
                产品收入同比 <strong>−70.43 亿</strong>，服务收入同比 <strong>+29.60 亿</strong>，仅填补缺口的 <strong>42.0%</strong>，总营收仍同比 <strong>−40.83 亿（−4.3%）</strong>。
              </p>
              <div className="welcome-review-metrics">
                <div><span>产品同比</span><strong>−70.43 亿</strong></div>
                <div><span>服务同比</span><strong className="is-up">+29.60 亿</strong></div>
                <div><span>服务填补比例</span><strong>42.0%</strong></div>
                <div><span>总营收同比</span><strong>−40.83 亿</strong></div>
              </div>
              <p className="welcome-review-next">
                <strong>待验证条件：</strong>下季核对产品收入能否转正，以及增长是否来自单一品类反弹。
              </p>
            </div>
          ) : (
            <div className="welcome-review-body">
              <p className="welcome-review-verdict">
                <strong>新财报修正（FY2024 Q3）：产品表面转正，但高度依赖 iPad。</strong>
                总营收同比转增 <strong>+39.80 亿</strong>（服务占 <strong>75.4%</strong>），产品合计 <strong>+9.80 亿</strong>；但拆到子品类，iPad 单项贡献 <strong>+13.71 亿</strong>，<strong>剔除 iPad 后其余产品合计仍同比 −3.91 亿</strong>。
              </p>
              <div className="welcome-review-metrics">
                <div><span>Q3 产品同比</span><strong className="is-up">+9.80 亿</strong></div>
                <div><span>iPad 单项增量</span><strong className="is-up">+13.71 亿</strong></div>
                <div><span>剔除 iPad 其余产品</span><strong>−3.91 亿</strong></div>
                <div><span>Q2→Q3 改善最大</span><strong>iPhone (+49.98 亿)</strong></div>
              </div>
              <p className="welcome-review-next">
                <strong>下次验证：</strong>iPad 增长能否延续，以及 iPhone（当季 −3.73 亿）能否真正转正。
              </p>
            </div>
          )}

          <div className="welcome-review-sources">
            <span>原始披露核对：</span>
            <a href={AAPL_Q2_SEC_URL} target="_blank" rel="noreferrer">
              FY2024 Q2 8-K 附件 99.1 <ArrowUpRight size={13} />
            </a>
            <a href={AAPL_Q3_SEC_URL} target="_blank" rel="noreferrer">
              FY2024 Q3 8-K 附件 99.1 <ArrowUpRight size={13} />
            </a>
          </div>
        </div>
      )}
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
    navigate(destination.startsWith('/dashboard/') ? destination : defaultDashboard, { replace: true });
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
    <main className="welcome-page h-dvh" id="main-content">
      <div className="welcome-layout">
        <header className="welcome-header">
          <div className="welcome-brand">
            <img src={BRAND_LOGO_URL} alt="" />
            <span>FinSight</span>
          </div>
          <nav className="welcome-nav" aria-label="公开页面">
            <Link to="/track-record">公开战绩</Link>
            <button type="button" onClick={toggleTheme} aria-label="切换主题">
              {theme === 'dark' ? <Sun /> : <Moon />}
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
                  继续使用 <ArrowRight size={18} />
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
                直接看行情 <ArrowRight />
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

          <MarketPreview />
        </div>
      </div>
    </main>
  );
}
