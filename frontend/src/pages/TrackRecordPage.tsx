import { useState } from 'react';
import { Menu } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { PersonalTrackRecordView } from '../components/right-panel/RightPanelTrackRecordTab';
import { useStore } from '../store/useStore';
import { BenchmarkTrackRecordView } from '../components/track-record/BenchmarkTrackRecord';
import Sidebar from '../components/Sidebar';

export { TrackRecordContent } from '../components/track-record/BenchmarkTrackRecord';

export function TrackRecordPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const owner = useStore((state) => state.authIdentity?.userId);
  const personal = params.get('scope') === 'personal';
  const ticker = params.get('ticker') || undefined;
  const [mobileOpen, setMobileOpen] = useState(false);

  const switchScope = (nextPersonal: boolean) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (nextPersonal) {
        next.set('scope', 'personal');
      } else {
        next.delete('scope');
        next.delete('ticker');
      }
      return next;
    }, { replace: true });
  };

  return (
    <div className="flex h-dvh min-h-0 bg-t-bg">
      <Sidebar
        onChatClick={() => { navigate('/chat'); setMobileOpen(false); }}
        onHistoryClick={() => { navigate('/history'); setMobileOpen(false); }}
        onDashboardClick={(symbol) => { navigate(`/dashboard/${encodeURIComponent(symbol)}`); setMobileOpen(false); }}
        onTodayClick={() => { navigate('/today'); setMobileOpen(false); }}
        onTrackRecordClick={() => { navigate('/track-record'); setMobileOpen(false); }}
        isMobileOpen={mobileOpen}
        onMobileOpen={() => setMobileOpen(true)}
        onMobileClose={() => setMobileOpen(false)}
      />
      <main id="main-content" className="track-record-page flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-20 flex h-12 shrink-0 items-center border-b border-t-border bg-t-bg px-2 lg:hidden">
          <button
            type="button"
            data-testid="mobile-sidebar-toggle"
            onClick={() => setMobileOpen(true)}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-t-text2 transition-colors hover:bg-t-hover hover:text-t-text"
            aria-label="打开导航"
          >
            <Menu size={18} />
          </button>
        </div>
        <div className="track-record-shell">
          <div className="track-record-scope-bar">
            <div className="design-segments" role="tablist" aria-label="战绩范围">
              <button
                type="button"
                role="tab"
                aria-selected={!personal}
                className={`design-segment ${!personal ? 'on' : ''}`}
                onClick={() => switchScope(false)}
              >
                公开基准
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={personal}
                className={`design-segment ${personal ? 'on' : ''}`}
                onClick={() => switchScope(true)}
              >
                我的预测
              </button>
            </div>
          </div>

          {personal ? (
            <>
              <header className="track-record-header">
                <div>
                  <h1>{ticker || '我的'}预测记录</h1>
                  <p>按你在看板或对话中对任意标的发起的个人预测独立统计，和公开基准分开。</p>
                </div>
                <Link className="design-ghost" to="/track-record">查看公开战绩</Link>
              </header>
              {owner ? (
                <PersonalTrackRecordView symbol={ticker} />
              ) : (
                <p className="design-card">
                  登录后查看自己的任意标的预测记录。
                  <Link className="ml-2 text-t-accent" to="/welcome?from=%2Ftrack-record%3Fscope%3Dpersonal">去登录</Link>
                </p>
              )}
            </>
          ) : (
            <BenchmarkTrackRecordView />
          )}
        </div>
      </main>
    </div>
  );
}
