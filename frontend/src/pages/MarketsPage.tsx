import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, GitCompare, MessageSquare, Moon, RefreshCw, Star, Sun, X } from 'lucide-react';
import { getTrendingTickers } from '../api/marketDirectory';
import { TickerLogo } from '../components/common/TickerLogo';
import { MarketSearchPicker } from '../components/dashboard/MarketSearchPicker';
import { QuoteTrend } from '../components/dashboard/QuoteTrend';
import { useChatHandoff } from '../hooks/useChatHandoff';
import { useWatchlistPrices } from '../hooks/useDailyHistory';
import { useListPosition } from '../hooks/useResearchLibrary';
import { useWatchlist } from '../hooks/useWatchlist';
import { useStore } from '../store/useStore';
import { sourceDisplayName } from '../utils/sourceDisplayName';
import { formatChartTimestamp } from '../utils/chartSources';
import styles from './MarketsPage.module.css';

type MarketsTab = 'watchlist' | 'hot';

const FALLBACK_HOT = [
  { symbol: 'AAPL', name: '苹果 · Apple Inc.' },
  { symbol: 'MSFT', name: '微软 · Microsoft' },
  { symbol: 'NVDA', name: '英伟达 · NVIDIA' },
  { symbol: 'GOOGL', name: '谷歌 · Alphabet' },
];

export function MarketsPage() {
  const owner = useStore((s) => s.authIdentity?.userId);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const { watchlist, query, mutation } = useWatchlist();
  const handoff = useChatHandoff();
  const [params, setParams] = useSearchParams();
  const search = params.get('q') || '';

  // 仅在首次拿到自选状态后自动决定默认标签，之后停留本页期间不因增删突然跳变。
  const [selectedTab, setSelectedTab] = useState<MarketsTab | null>(null);
  const [seenWatchlistOnPage, setSeenWatchlistOnPage] = useState(false);
  if (watchlist.length > 0 && !seenWatchlistOnPage) {
    setSeenWatchlistOnPage(true);
  }
  const activeTab: MarketsTab = selectedTab ?? (watchlist.length > 0 || seenWatchlistOnPage ? 'watchlist' : 'hot');

  const trending = useQuery({
    queryKey: ['market-trending'],
    queryFn: ({ signal }) => getTrendingTickers(8, signal),
    staleTime: 10 * 60_000,
    retry: false,
  });

  const hotItems = useMemo(() => {
    const remote = (trending.data?.items ?? []).map((item) => ({
      symbol: item.symbol,
      name: item.name_zh && item.name_zh !== item.name ? `${item.name_zh} · ${item.name}` : item.name,
    }));
    return remote.length ? remote : FALLBACK_HOT;
  }, [trending.data]);

  const items = activeTab === 'watchlist' ? watchlist : hotItems;
  const prices = useWatchlistPrices(items, true);
  const [compare, setCompare] = useState<string[]>([]);
  const refreshing = query.isFetching || prices.some((row) => row.loading);
  const listRef = useListPosition(!query.isLoading);

  const watchedSet = useMemo(() => new Set(watchlist.map((item) => item.symbol)), [watchlist]);

  const toggleWatch = (symbol: string, watched: boolean) => {
    // 锁定当前标签页，避免“热门股票里点加自选突然跳走”或“自选删光突然变成热门股”。
    if (selectedTab === null) {
      setSelectedTab(activeTab);
    }
    if (watched) {
      setCompare((prev) => prev.filter((item) => item !== symbol));
    }
    mutation.mutate({ ticker: symbol, remove: watched });
  };

  const sectionHeading = activeTab === 'watchlist' ? '我的自选' : '热门股票';

  return <main ref={listRef} className="h-full overflow-y-auto bg-t-bg px-7 py-8 max-sm:px-3 max-sm:py-4">
    <div className="mx-auto max-w-[var(--t-shell-max)]">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 max-lg:mb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-t-text max-lg:sr-only">自选与行情</h1>
        <div className="flex items-center gap-2 max-lg:w-full">
          <MarketSearchPicker
            value={search}
            onChange={(next) => setParams(next ? { q: next } : {}, { replace: true })}
            watchedSet={watchedSet}
            canWatch={Boolean(owner)}
            mutating={mutation.isPending}
            onToggleWatch={toggleWatch}
          />
          <button
            type="button"
            className="design-ghost !px-2.5 [@media(pointer:coarse)]:min-h-11"
            aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </div>

      {query.isError && <button type="button" className="design-ghost mb-4" onClick={() => void query.refetch()}>自选加载失败，重试</button>}
      {mutation.isError && <p role="alert" className="mb-3 text-sm text-fin-danger">自选保存失败，请重试。</p>}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="sr-only">{sectionHeading}</h2>
        <div role="tablist" aria-label="行情视图" className="mr-auto inline-flex items-center rounded-xl border border-t-border bg-t-bg2 p-1">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'watchlist'}
            onClick={() => setSelectedTab('watchlist')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              activeTab === 'watchlist'
                ? 'bg-t-surface text-t-text shadow-sm'
                : 'text-t-text3 hover:text-t-text'
            }`}
          >
            <span>我的自选</span>
            {owner && (
              <span className={`num rounded-full px-1.5 py-0.5 text-[11px] leading-none ${
                activeTab === 'watchlist' ? 'bg-t-accent/12 text-t-accent' : 'bg-t-bg text-t-text3'
              }`}>
                {watchlist.length}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'hot'}
            onClick={() => setSelectedTab('hot')}
            className={`inline-flex items-center rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              activeTab === 'hot'
                ? 'bg-t-surface text-t-text shadow-sm'
                : 'text-t-text3 hover:text-t-text'
            }`}
          >
            热门股票
          </button>
        </div>

        {!!compare.length && <div className="flex flex-wrap items-center gap-2 max-sm:order-last max-sm:w-full">
          {compare.map((symbol) => <button type="button" key={symbol} className="num inline-flex items-center gap-1 rounded-lg border border-t-accent/25 bg-t-accent/10 px-2 py-1.5 text-xs text-t-accent"
            aria-label={`取消对比 ${symbol}`} onClick={() => setCompare(compare.filter((item) => item !== symbol))}>{symbol}<X size={13} /></button>)}
        </div>}
        <button type="button" className={`design-ghost ${compare.length === 2 ? 'design-primary' : ''}`} disabled={compare.length !== 2} onClick={() => handoff({
          draft: '请分析所选股票的收入增长、利润率与估值，按相同财期和币种对比，标出差异与数据缺口。',
          sourceView: 'dashboard', sourceTab: 'compare', selections: compare.map((symbol) => ({ id: symbol, title: symbol, type: 'doc' })),
        })}><GitCompare size={14} />对比 {compare.length}/2</button>
        <button type="button" aria-label="刷新报价" className="design-ghost !px-2.5 [@media(pointer:coarse)]:min-h-11" disabled={refreshing || !items.length} onClick={() => prices.forEach((row) => row.refresh())}><RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} /></button>
      </div>

      {activeTab === 'watchlist' && !watchlist.length && !query.isLoading && (
        <section className="flex flex-col items-center justify-center rounded-xl border border-t-border bg-t-surface px-6 py-14 text-center">
          <p className="text-sm font-medium text-t-text">
            {owner ? '还没有自选标的' : '登录后保存自己的自选列表'}
          </p>
          <p className="mt-1.5 text-xs text-t-text3">
            {owner
              ? '点击右上角搜索框可浏览全部标的或搜索代码，也可以在热门股票中挑选加入。'
              : '登录账号后，自选会在侧栏、行情页与研究对话间同步。'}
          </p>
          <div className="mt-4">
            {owner ? (
              <button type="button" className="design-ghost design-primary" onClick={() => setSelectedTab('hot')}>
                浏览热门股票
              </button>
            ) : (
              <Link className="design-ghost design-primary" to="/welcome?from=%2Fdashboard">
                登录后保存自选
              </Link>
            )}
          </div>
        </section>
      )}

      {!!items.length && <div className={`${styles.quotes} divide-y divide-t-line overflow-hidden rounded-xl border border-t-border bg-t-surface`}>
        <div className={`${styles.row} ${styles.columns} bg-t-bg2/80 text-xs text-t-text3`} aria-hidden="true">
          <span className="text-center">对比</span><span>标的</span><span className="text-right">价格</span>
          <span className="text-right">涨跌幅</span><span className="text-center">近一月走势</span><span>来源及时间</span>
          <span className="text-right">研究</span>{owner && <span className="text-right">自选</span>}
        </div>
        {prices.map(({ symbol, value, envelope, history, cached, loading, refresh }, index) => {
          const source = envelope ?? history?.meta;
          const time = value?.source_timestamp || source?.as_of;
          const currency = value?.currency || source?.currency;
          const change = value?.change_percent;
          const watched = watchedSet.has(symbol);
          const checked = compare.includes(symbol);
          const kind = value?.data_kind === 'daily_close' ? '日线收盘' : '最新报价';
          const name = items[index]?.name;
          return <article key={symbol} data-selected={checked} className={`${styles.row} py-5 transition-colors hover:bg-t-hover data-[selected=true]:bg-t-accent/[0.06]`}>
            <label className="relative flex h-11 items-center justify-center">
              <input type="checkbox" aria-label={`选择 ${symbol} 对比`} className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default" disabled={!checked && compare.length >= 2} checked={checked}
                onChange={() => setCompare(checked ? compare.filter((item) => item !== symbol) : [...compare, symbol])} />
              <span className="pointer-events-none flex size-[17px] items-center justify-center rounded-[5px] border border-t-text3 bg-t-bg text-t-bg peer-checked:border-t-accent peer-checked:bg-t-accent peer-focus-visible:ring-2 peer-focus-visible:ring-t-accent/50 peer-disabled:opacity-30">
                {checked && <Check size={13} strokeWidth={3} />}
              </span>
            </label>
            <Link className={`${styles.company} flex min-w-0 items-center gap-3 text-t-text hover:text-t-accent max-sm:gap-1.5`} to={`/dashboard/${encodeURIComponent(symbol)}`} title={name}>
              <span className="flex" aria-hidden="true"><TickerLogo symbol={symbol} size={34} /></span>
              <div className="min-w-0"><h3 className="truncate text-base font-semibold max-sm:text-sm">{symbol}</h3>
                {name && name !== symbol && <p className="mt-0.5 truncate text-xs text-t-text2">{name}</p>}</div>
            </Link>
            {value ? <div className={`${styles.price} num text-right`}>
              <span className="text-base font-medium text-t-text max-sm:text-sm">{value.price.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} <small className="font-sans text-[11px] font-normal text-t-text3">{currency}</small></span>
              <span className={`rounded-md px-2 py-1.5 text-center text-sm font-medium max-sm:px-1.5 max-sm:py-0.5 max-sm:text-xs ${change ? change > 0 ? 'bg-t-up/10 text-t-up' : 'bg-t-down/10 text-t-down' : 'text-t-text2'}`}>{change == null ? '—' : `${change > 0 ? '+' : ''}${change.toFixed(2)}%`}</span>
            </div> : <button type="button" className={`${styles.retry} design-ghost`} disabled={loading} onClick={refresh}>{loading ? '读取中…' : '报价不可用 · 重试'}</button>}
            <div className={`${styles.trend} flex min-w-0 justify-center`}><QuoteTrend symbol={symbol} history={history} change={change} loading={loading} wide /></div>
            <div className={`${styles.source} text-xs leading-5 text-t-text3`}>
              {value ? <>
                <span className="text-t-text2">{cached ? '缓存 · ' : ''}{kind} · {sourceDisplayName(source?.provider)}</span>
                <span className="block tabular-nums">{formatChartTimestamp(time) || time || '时点未知'}</span>
              </> : <span>{loading ? '正在获取报价…' : '暂无可用报价'}</span>}
            </div>
            <button
              type="button"
              className={`${styles.ask} inline-flex min-h-9 items-center justify-center gap-1.5 justify-self-end whitespace-nowrap rounded-lg border border-t-accent/20 bg-t-accent/10 px-2.5 text-[13px] font-medium text-t-accent hover:bg-t-accent/20 [@media(pointer:coarse)]:min-h-11`}
              onClick={() => handoff(value ? {
                draft: `请解释 ${symbol} 这次价格变化，区分市场因素和公司因素。`,
                activeSymbol: symbol, sourceView: 'dashboard', selectedMetric: { id: value.data_kind || 'price', label: kind, value: value.price, unit: currency },
                timeRange: { end: time }, sourceTab: 'quotes',
              } : {
                draft: `请分析 ${symbol} 的最新财报、基本面变化与核心风险。`,
                activeSymbol: symbol, sourceView: 'dashboard', sourceTab: 'quotes',
              })}
            >
              <MessageSquare size={14} />问 AI
            </button>
            {owner && (
              <button
                type="button"
                className={`${styles.save} inline-flex min-h-9 items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors [@media(pointer:coarse)]:min-h-11 ${
                  watched
                    ? 'border-t-accent/30 bg-t-accent/10 text-t-accent hover:border-fin-danger/40 hover:bg-fin-danger/10 hover:text-fin-danger'
                    : 'border-t-border bg-t-bg text-t-text2 hover:border-t-accent/50 hover:text-t-accent'
                }`}
                aria-label={`${watched ? '移出' : '加入'}自选 ${symbol}`}
                title={watched ? `移出自选 ${symbol}（移出后可撤销）` : `加入自选 ${symbol}`}
                disabled={mutation.isPending}
                onClick={() => toggleWatch(symbol, watched)}
              >
                <Star size={14} fill={watched ? 'currentColor' : 'none'} />
                <span className={styles.saveText}>{watched ? '已自选' : '加自选'}</span>
              </button>
            )}
          </article>;
        })}
      </div>}
    </div>
  </main>;
}
