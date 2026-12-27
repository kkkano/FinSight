import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Plus, X } from 'lucide-react';
import { searchTickers } from '../../api/marketDirectory';
import { useWatchlistPrices } from '../../hooks/useDailyHistory';
import { useSearchTerm } from '../../hooks/useResearchLibrary';
import { useWatchlist } from '../../hooks/useWatchlist';
import { useStore } from '../../store/useStore';
import { QuoteTrend } from './QuoteTrend';
import { sourceDisplayName } from '../../utils/sourceDisplayName';
import { TickerLogo } from '../common/TickerLogo';

export function DashboardWatchlistCard({ activeSymbol, onSelect }: { activeSymbol: string; onSelect: (symbol: string) => void }) {
  const owner = useStore((s) => s.authIdentity?.userId);
  const { watchlist, addWatchItemApi, removeWatchItemApi, query, mutation } = useWatchlist();
  const [adding, setAdding] = useState(false);
  const [symbol, setSymbol] = useState('');
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);
  const term = useSearchTerm(adding ? symbol : '');
  const suggestions = useQuery({
    queryKey: ['watchlist-card-search', term],
    enabled: adding && Boolean(term),
    retry: false,
    queryFn: ({ signal }) => searchTickers(term, 5, 0, signal),
  });
  const items = showAll ? watchlist : watchlist.slice(0, 8);
  const prices = useWatchlistPrices(items);
  const watchedSet = new Set(watchlist.map((item) => item.symbol));

  const add = async (raw = symbol) => {
    const clean = raw.trim().toUpperCase();
    if (!clean) return;
    try {
      await addWatchItemApi(clean);
      setAdding(false);
      setSymbol('');
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加失败，请重试');
    }
  };
  const remove = async (ticker: string) => {
    try {
      await removeWatchItemApi(ticker);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除失败，请稍后重试');
    }
  };

  return (
    <section className="design-card">
      <div className="dashboard-card-title">
        <h2>自选列表</h2>
        <div className="flex items-center gap-1">
          <Link to="/dashboard" className="rounded px-1.5 py-0.5 text-xs font-normal text-t-text3 hover:bg-t-hover hover:text-t-accent">
            管理
          </Link>
          {owner && (
            <button
              type="button"
              aria-label="添加自选"
              title="添加自选"
              className="inline-flex size-7 items-center justify-center rounded hover:bg-t-hover"
              onClick={() => setAdding(!adding)}
            >
              <Plus size={16} />
            </button>
          )}
        </div>
      </div>
      {adding && (
        <div className="mb-3">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <input
              className="min-w-0 flex-1 rounded border border-t-border bg-t-bg px-2 py-1 text-sm"
              aria-label="股票代码"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              placeholder="输入股票代码或公司名"
            />
            <button className="design-ghost" type="submit" disabled={mutation.isPending}>添加</button>
          </form>
          {term && (suggestions.data?.items?.length ?? 0) > 0 && (
            <div className="mt-1.5 divide-y divide-t-line overflow-hidden rounded-lg border border-t-border bg-t-bg">
              {(suggestions.data?.items ?? []).map((item) => {
                const already = watchedSet.has(item.symbol);
                return (
                  <button
                    key={item.symbol}
                    type="button"
                    disabled={already || mutation.isPending}
                    onClick={() => void add(item.symbol)}
                    className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-t-hover disabled:opacity-50"
                  >
                    <span className="min-w-0 truncate">
                      <span className="num font-medium text-t-text">{item.symbol}</span>
                      <span className="ml-1.5 text-t-text3">{item.name_zh || item.name}</span>
                    </span>
                    <span className="shrink-0 text-t-accent">{already ? '已自选' : '+ 添加'}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-xs text-t-down">{error}</p>}
      {!items.length ? (
        <p className="design-empty">
          {!owner ? '登录后可以保存自己的自选。' : query.isError ? '自选暂时无法读取，请稍后重试。' : '还没有自选，点击右上角 + 添加。'}
        </p>
      ) : items.map((item, index) => {
        const { envelope, history, value: quote, cached, loading } = prices[index];
        const source = envelope ?? history?.meta;
        const title = `${sourceDisplayName(source?.provider)} · ${source?.as_of || '时间未注明'}${envelope ? '' : ' · 收盘价'}${cached ? ' · 上次数据' : ''}`;
        const positive = (quote?.change_percent ?? 0) >= 0;
        return (
          <div key={item.symbol} className="group flex items-center gap-1">
            <button
              type="button"
              className={`dashboard-watch-row ${item.symbol === activeSymbol ? 'on' : ''}`}
              onClick={() => onSelect(item.symbol)}
              title={title}
            >
              <div className="flex min-w-0 items-center gap-2">
                <TickerLogo symbol={item.symbol} name={item.name} size={22} />
                <div className="min-w-0">
                  <div className="num text-[13px] font-medium">{item.symbol}</div>
                  <div className="truncate text-[11.5px] text-t-text3">{item.name || item.symbol}</div>
                </div>
              </div>
              <QuoteTrend symbol={item.symbol} history={history} change={quote?.change_percent} loading={loading} />
              <div className="text-right">
                <div className="num text-[12.5px]">{quote?.price != null ? quote.price.toFixed(2) : loading ? '…' : '暂无'}</div>
                <div className={`num text-[11.5px] ${quote?.change_percent == null ? 'text-t-text3' : positive ? 'text-t-up' : 'text-t-down'}`}>
                  {quote?.change_percent != null ? `${positive ? '+' : ''}${quote.change_percent.toFixed(2)}%` : '暂无涨跌'}
                </div>
              </div>
            </button>
            {owner && (
              <button
                type="button"
                aria-label={`从自选列表中删除 ${item.symbol}`}
                title={`移出自选 ${item.symbol}（移出后可撤销）`}
                disabled={mutation.isPending}
                onClick={() => void remove(item.symbol)}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded text-t-text3 opacity-0 transition-opacity hover:bg-t-hover hover:text-t-down group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 disabled:opacity-50 max-lg:opacity-100 [@media(pointer:coarse)]:opacity-100"
              >
                <X size={14} />
              </button>
            )}
          </div>
        );
      })}
      {watchlist.length > 8 && (
        <button type="button" className="mt-2 text-xs text-t-accent" onClick={() => setShowAll(!showAll)}>
          {showAll ? '收起部分自选' : `查看全部 ${watchlist.length} 只`}
        </button>
      )}
    </section>
  );
}
