import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, GitCompare, MessageSquare, Moon, RefreshCw, Search, Star, Sun, X } from 'lucide-react';
import { searchTickers } from '../api/marketDirectory';
import { TickerLogo } from '../components/common/TickerLogo';
import { QuoteTrend } from '../components/dashboard/QuoteTrend';
import { useChatHandoff } from '../hooks/useChatHandoff';
import { useWatchlistPrices } from '../hooks/useDailyHistory';
import { useListPosition, useSearchTerm } from '../hooks/useResearchLibrary';
import { useWatchlist } from '../hooks/useWatchlist';
import { useStore } from '../store/useStore';
import { sourceDisplayName } from '../utils/sourceDisplayName';
import { formatChartTimestamp } from '../utils/chartSources';
import styles from './MarketsPage.module.css';

const examples = ['AAPL', 'MSFT', 'NVDA', 'GOOGL'].map((symbol) => ({ symbol, name: symbol }));

export function MarketsPage() {
  const owner = useStore((s) => s.authIdentity?.userId);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const { watchlist, query, mutation } = useWatchlist();
  const handoff = useChatHandoff();
  const [params, setParams] = useSearchParams();
  const search = params.get('q') || '';
  const searching = Boolean(search.trim());
  const term = useSearchTerm(search);
  const directory = useQuery({
    queryKey: ['market-directory', term], enabled: !!term, retry: false,
    queryFn: ({ signal }) => searchTickers(term, 12, 0, signal),
  });
  const items = searching ? directory.data?.items ?? [] : watchlist.length ? watchlist : examples;
  const prices = useWatchlistPrices(items, true);
  const [compare, setCompare] = useState<string[]>([]);
  const refreshing = query.isFetching || prices.some((row) => row.loading);
  const listRef = useListPosition(term === search.trim() && !(term ? directory.isLoading : query.isLoading));

  return <main ref={listRef} className="h-full overflow-y-auto bg-t-bg px-7 py-8 max-sm:px-3 max-sm:py-4">
    <div className="mx-auto max-w-[var(--t-shell-max)]">
      <div className="mb-7 flex flex-wrap items-center justify-between gap-3 max-lg:mb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-t-text max-lg:sr-only">自选与行情</h1>
        <label className="inline-flex w-80 min-w-0 items-center gap-2 rounded-xl border border-t-border bg-t-surface px-3 text-t-text3 focus-within:border-t-accent max-lg:w-full">
          <Search size={16} /><input type="search" maxLength={64} className="min-w-0 flex-1 bg-transparent py-2.5 text-sm text-t-text outline-none" value={search}
            onChange={(e) => setParams(e.target.value ? { q: e.target.value } : {}, { replace: true })} placeholder="搜索股票代码或公司名" aria-label="搜索行情" />
        </label>
      </div>
      {query.isError && <button className="design-ghost" onClick={() => void query.refetch()}>自选加载失败，重试</button>}
      {mutation.isError && <p role="alert" className="text-sm text-fin-danger">自选保存失败，请重试。</p>}
      {!watchlist.length && !searching && !query.isLoading && <p className="mb-4 text-sm text-t-text2">{owner ? '将关注的股票加入自选，方便回来查看。' : <Link className="text-t-accent" to="/welcome?from=%2Fdashboard">登录后保存自选</Link>}</p>}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-semibold text-t-text">{searching ? '搜索结果' : watchlist.length ? '我的自选' : '热门股票'}</h2>
        {!!compare.length && <div className="flex flex-wrap items-center gap-2 max-sm:order-last max-sm:w-full">
          {compare.map((symbol) => <button key={symbol} className="num inline-flex items-center gap-1 rounded-lg border border-t-accent/25 bg-t-accent/10 px-2 py-1.5 text-xs text-t-accent"
            aria-label={`取消对比 ${symbol}`} onClick={() => setCompare(compare.filter((item) => item !== symbol))}>{symbol}<X size={13} /></button>)}
        </div>}
        <button type="button" className={`design-ghost ${compare.length === 2 ? 'design-primary' : ''}`} disabled={compare.length !== 2} onClick={() => handoff({
          draft: '请分析所选股票的收入增长、利润率与估值，按相同财期和币种对比，标出差异与数据缺口。',
          sourceView: 'dashboard', sourceTab: 'compare', selections: compare.map((symbol) => ({ id: symbol, title: symbol, type: 'doc' })),
        })}><GitCompare size={14} />对比 {compare.length}/2</button>
        <button aria-label="刷新报价" className="design-ghost !px-2.5 [@media(pointer:coarse)]:min-h-11" disabled={refreshing} onClick={() => prices.forEach((row) => row.refresh())}><RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} /></button>
        <button type="button" className="design-ghost !px-2.5 [@media(pointer:coarse)]:min-h-11" aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button>
      </div>
      {searching && (!term || directory.isLoading) && <p role="status" className="py-8 text-sm text-t-text3">正在查找股票…</p>}
      {directory.isError && <button className="design-ghost" onClick={() => void directory.refetch()}>股票目录读取失败，重试</button>}
      {term && directory.data && !items.length && <p className="py-8 text-sm text-t-text2">没有匹配的股票</p>}
      {!!items.length && <div className={`${styles.quotes} divide-y divide-t-line overflow-hidden rounded-xl border border-t-border bg-t-surface`}>
        <div className={`${styles.row} ${styles.columns} bg-t-bg2/80 text-xs text-t-text3`} aria-hidden="true">
          <span className="text-center">对比</span><span>标的</span><span className="text-right">价格</span>
          <span className="text-right">涨跌幅</span><span className="text-center">近一月走势</span><span>来源及时间</span>
        </div>
        {prices.map(({ symbol, value, envelope, history, cached, loading, refresh }, index) => {
          const source = envelope ?? history?.meta;
          const time = value?.source_timestamp || source?.as_of;
          const currency = value?.currency || source?.currency;
          const change = value?.change_percent;
          const watched = watchlist.some((item) => item.symbol === symbol);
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
            </div> : <button className={`${styles.retry} design-ghost`} disabled={loading} onClick={refresh}>{loading ? '读取中…' : '报价不可用 · 重试'}</button>}
            <div className={`${styles.trend} flex min-w-0 justify-center`}><QuoteTrend symbol={symbol} history={history} change={change} loading={loading} wide /></div>
            {value && <>
              <div className={`${styles.source} text-xs leading-5 text-t-text3`}>
                <span className="text-t-text2">{cached ? '缓存 · ' : ''}{kind} · {sourceDisplayName(source?.provider)}</span>
                <span className="block tabular-nums">{formatChartTimestamp(time) || time || '时点未知'}</span>
              </div>
              <button type="button" className={`${styles.ask} inline-flex min-h-9 items-center justify-center gap-1.5 justify-self-end whitespace-nowrap rounded-lg border border-t-accent/20 bg-t-accent/10 px-2.5 text-[13px] font-medium text-t-accent hover:bg-t-accent/20 [@media(pointer:coarse)]:min-h-11`} onClick={() => handoff({ draft: `请解释 ${symbol} 这次价格变化，区分市场因素和公司因素。`,
                activeSymbol: symbol, sourceView: 'dashboard', selectedMetric: { id: value.data_kind || 'price', label: kind, value: value.price, unit: currency },
                timeRange: { end: time }, sourceTab: 'quotes' })}><MessageSquare size={14} />问 AI</button>
            </>}
            {owner && <button type="button" className={`${styles.save} flex h-11 items-center justify-center rounded-lg text-t-text3 hover:bg-t-bg2 hover:text-t-accent`} aria-label={`${watched ? '移出' : '加入'}自选 ${symbol}`} disabled={mutation.isPending} onClick={() => mutation.mutate({ ticker: symbol, remove: watched })}>
              <Star size={17} fill={watched ? 'currentColor' : 'none'} className={watched ? 'text-t-accent' : ''} />
            </button>}
          </article>;
        })}
      </div>}
    </div>
  </main>;
}
