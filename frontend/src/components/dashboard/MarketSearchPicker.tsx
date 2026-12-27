import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Flame, Globe, Loader2, Search, Star, X } from 'lucide-react';
import { getTrendingTickers, searchTickers, type TickerDirectoryItem } from '../../api/marketDirectory';
import { useSearchTerm } from '../../hooks/useResearchLibrary';
import { TickerLogo } from '../common/TickerLogo';

type PickerTab = 'trending' | 'all';

const DIRECT_TICKER_RE = /^(?:[A-Z]{1,5}(?:\.[A-Z]{1,2})?|\d{4,5}\.HK|\d{6}(?:\.(?:SS|SZ|BJ))?)$/;

interface MarketSearchPickerProps {
  value: string;
  onChange: (next: string) => void;
  watchedSet: Set<string>;
  canWatch: boolean;
  mutating: boolean;
  onToggleWatch: (symbol: string, watched: boolean) => void;
}

export function MarketSearchPicker({
  value,
  onChange,
  watchedSet,
  canWatch,
  mutating,
  onToggleWatch,
}: MarketSearchPickerProps) {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PickerTab>('trending');
  const [activeIndex, setActiveIndex] = useState(0);
  const [extraCatalog, setExtraCatalog] = useState<TickerDirectoryItem[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);

  const trimmed = value.trim();
  const searching = Boolean(trimmed);
  const term = useSearchTerm(value);

  const trendingQuery = useQuery({
    queryKey: ['market-trending', 15],
    enabled: open,
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: ({ signal }) => getTrendingTickers(15, signal),
  });

  const catalogQuery = useQuery({
    queryKey: ['market-catalog-page', 0],
    enabled: open,
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: ({ signal }) => searchTickers('', 30, 0, signal),
  });

  const searchQuery = useQuery({
    queryKey: ['market-picker-search', term],
    enabled: open && Boolean(term),
    retry: false,
    queryFn: ({ signal }) => searchTickers(term, 20, 0, signal),
  });

  const catalogItems = useMemo(() => {
    const base = catalogQuery.data?.items ?? [];
    if (!extraCatalog.length) return base;
    const seen = new Set(base.map((item) => item.symbol));
    return [...base, ...extraCatalog.filter((item) => !seen.has(item.symbol))];
  }, [catalogQuery.data, extraCatalog]);

  const catalogTotal = catalogQuery.data?.total ?? 0;

  const displayedItems = useMemo<TickerDirectoryItem[]>(() => {
    if (searching) return searchQuery.data?.items ?? [];
    return tab === 'trending' ? (trendingQuery.data?.items ?? []) : catalogItems;
  }, [searching, searchQuery.data, tab, trendingQuery.data, catalogItems]);

  const normalizedUpper = trimmed.toUpperCase();
  const directTicker = useMemo(() => {
    if (!searching || !DIRECT_TICKER_RE.test(normalizedUpper)) return null;
    if (displayedItems.some((item) => item.symbol === normalizedUpper)) return null;
    return normalizedUpper;
  }, [searching, normalizedUpper, displayedItems]);

  const totalOptions = displayedItems.length + (directTicker ? 1 : 0);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [tab, term, displayedItems.length]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(`[data-picker-index="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const openTicker = useCallback((symbol: string) => {
    setOpen(false);
    navigate(`/dashboard/${encodeURIComponent(symbol)}`);
  }, [navigate]);

  const handleLoadMore = useCallback(async () => {
    if (loadingMore || catalogItems.length >= catalogTotal) return;
    setLoadingMore(true);
    try {
      const res = await searchTickers('', 40, catalogItems.length);
      setExtraCatalog((prev) => {
        const seen = new Set(prev.map((item) => item.symbol));
        return [...prev, ...(res.items ?? []).filter((item) => !seen.has(item.symbol))];
      });
    } catch {
      // 忽略偶发加载失败，用户可再次点击加载更多
    } finally {
      setLoadingMore(false);
    }
  }, [catalogItems.length, catalogTotal, loadingMore]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (!open) {
      if (event.key === 'ArrowDown') {
        setOpen(true);
      }
      return;
    }
    if (event.key === 'ArrowDown' && totalOptions > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev < totalOptions - 1 ? prev + 1 : 0));
    } else if (event.key === 'ArrowUp' && totalOptions > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev > 0 ? prev - 1 : totalOptions - 1));
    } else if (event.key === 'Enter' && totalOptions > 0) {
      event.preventDefault();
      const targetSymbol = activeIndex < displayedItems.length
        ? displayedItems[activeIndex]?.symbol
        : directTicker;
      if (targetSymbol) openTicker(targetSymbol);
    }
  };

  const isLoading = searching
    ? !term || searchQuery.isLoading
    : tab === 'trending'
      ? trendingQuery.isLoading && !displayedItems.length
      : catalogQuery.isLoading && !displayedItems.length;

  const isError = searching
    ? searchQuery.isError
    : tab === 'trending'
      ? trendingQuery.isError
      : catalogQuery.isError;

  return (
    <div ref={containerRef} className="relative w-80 min-w-0 max-lg:flex-1">
      <label className="flex w-full items-center gap-2 rounded-xl border border-t-border bg-t-surface px-3 text-t-text3 transition-colors focus-within:border-t-accent">
        <Search size={16} className="shrink-0" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls="market-search-picker-list"
          aria-autocomplete="list"
          maxLength={64}
          className="min-w-0 flex-1 bg-transparent py-2.5 text-sm text-t-text outline-none"
          value={value}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          onChange={(e) => {
            onChange(e.target.value);
            if (!open) setOpen(true);
          }}
          placeholder="搜索代码或公司名（如 AAPL / 英伟达）"
          aria-label="搜索行情"
        />
        {isLoading && open && <Loader2 size={14} className="shrink-0 animate-spin text-t-text3" />}
        {value && (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
            className="grid size-5 shrink-0 place-items-center rounded text-t-text3 hover:bg-t-hover hover:text-t-text"
          >
            <X size={13} />
          </button>
        )}
      </label>

      {open && (
        <div
          id="market-search-picker-list"
          role="region"
          aria-label="标的快速选择"
          className="absolute right-0 top-[calc(100%+6px)] z-30 w-[440px] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-t-border bg-t-surface shadow-xl"
        >
          {!searching && (
            <div className="flex items-center gap-1.5 border-b border-t-line bg-t-bg2/60 px-3 py-2 text-xs">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'trending'}
                onClick={() => setTab('trending')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                  tab === 'trending'
                    ? 'bg-t-accent/12 text-t-accent'
                    : 'text-t-text3 hover:bg-t-hover hover:text-t-text'
                }`}
              >
                <Flame size={13} />
                <span>最近热门</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'all'}
                onClick={() => setTab('all')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                  tab === 'all'
                    ? 'bg-t-accent/12 text-t-accent'
                    : 'text-t-text3 hover:bg-t-hover hover:text-t-text'
                }`}
              >
                <Globe size={13} />
                <span>全部标的</span>
                {catalogTotal > 0 && (
                  <span className="num text-[11px] opacity-75">{catalogTotal.toLocaleString()}</span>
                )}
              </button>
              <span className="ml-auto text-[11px] text-t-text3 max-sm:hidden">点标的可看看板</span>
            </div>
          )}

          <div ref={listRef} role="listbox" className="max-h-80 overflow-y-auto p-1.5">
            {isLoading && (
              <p role="status" className="px-3 py-6 text-center text-xs text-t-text3">
                正在读取标的目录…
              </p>
            )}
            {!isLoading && isError && (
              <div className="px-3 py-5 text-center text-xs text-t-text3">
                <p>标的目录暂时不可用</p>
                <button
                  type="button"
                  className="design-ghost mt-2 text-xs"
                  onClick={() => {
                    if (searching) void searchQuery.refetch();
                    else if (tab === 'trending') void trendingQuery.refetch();
                    else void catalogQuery.refetch();
                  }}
                >
                  重试
                </button>
              </div>
            )}
            {!isLoading && !isError && !displayedItems.length && !directTicker && (
              <p className="px-3 py-6 text-center text-xs text-t-text3">
                没有匹配的标的，请尝试输入代码（如 AAPL）或中文名（如 英伟达）。
              </p>
            )}

            {!isLoading && displayedItems.map((item, index) => {
              const watched = watchedSet.has(item.symbol);
              const isActive = index === activeIndex;
              const title = item.name_zh && item.name_zh !== item.symbol
                ? `${item.symbol} · ${item.name_zh}`
                : item.symbol;
              const subtitle = [item.name !== item.symbol ? item.name : null, item.exchange]
                .filter(Boolean)
                .join(' · ');
              return (
                <div
                  key={item.symbol}
                  data-picker-index={index}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={`flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors ${
                    isActive ? 'bg-t-accent/10' : 'hover:bg-t-hover'
                  }`}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onClick={() => openTicker(item.symbol)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    <TickerLogo symbol={item.symbol} name={item.name_zh || item.name} size={24} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-t-text">{title}</span>
                      {subtitle && <span className="block truncate text-[11px] text-t-text3">{subtitle}</span>}
                    </span>
                    <span className="num shrink-0 rounded border border-t-border px-1.5 py-0.5 text-[10px] text-t-text3">
                      {item.hot_rank ? `#${item.hot_rank}` : item.market}
                    </span>
                  </button>
                  {canWatch && (
                    <button
                      type="button"
                      disabled={mutating}
                      aria-label={`${watched ? '移出' : '加入'}自选 ${item.symbol}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleWatch(item.symbol, watched);
                      }}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                        watched
                          ? 'border-t-accent/30 bg-t-accent/10 text-t-accent hover:border-fin-danger/40 hover:bg-fin-danger/10 hover:text-fin-danger'
                          : 'border-t-border bg-t-bg text-t-text2 hover:border-t-accent/50 hover:text-t-accent'
                      }`}
                    >
                      <Star size={12} fill={watched ? 'currentColor' : 'none'} />
                      <span>{watched ? '已自选' : '加自选'}</span>
                    </button>
                  )}
                </div>
              );
            })}

            {!isLoading && directTicker && (
              <div
                data-picker-index={displayedItems.length}
                onMouseEnter={() => setActiveIndex(displayedItems.length)}
                className={`mt-1 flex items-center gap-2 rounded-lg border border-dashed border-t-border px-2.5 py-2 ${
                  activeIndex === displayedItems.length ? 'bg-t-accent/10' : 'hover:bg-t-hover'
                }`}
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={activeIndex === displayedItems.length}
                  onClick={() => openTicker(directTicker)}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="num text-[13px] font-semibold text-t-text">{directTicker}</span>
                  <span className="block text-[11px] text-t-text3">直接查看该代码个股看板或加入自选</span>
                </button>
                {canWatch && (
                  <button
                    type="button"
                    disabled={mutating}
                    aria-label={`${watchedSet.has(directTicker) ? '移出' : '加入'}自选 ${directTicker}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleWatch(directTicker, watchedSet.has(directTicker));
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-t-accent/30 bg-t-accent/10 px-2 py-1 text-[11.5px] font-medium text-t-accent hover:bg-t-accent/20 disabled:opacity-50"
                  >
                    <Star size={12} fill={watchedSet.has(directTicker) ? 'currentColor' : 'none'} />
                    <span>{watchedSet.has(directTicker) ? '已自选' : '加自选'}</span>
                  </button>
                )}
              </div>
            )}

            {!searching && tab === 'all' && catalogItems.length > 0 && catalogItems.length < catalogTotal && (
              <div className="pt-2 pb-1 text-center">
                <button
                  type="button"
                  onClick={() => void handleLoadMore()}
                  disabled={loadingMore}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-t-border px-3 py-1.5 text-xs text-t-text2 transition-colors hover:bg-t-hover hover:text-t-text disabled:opacity-60"
                >
                  {loadingMore && <Loader2 size={12} className="animate-spin" />}
                  加载更多（已显示 {catalogItems.length} / {catalogTotal.toLocaleString()}）
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
