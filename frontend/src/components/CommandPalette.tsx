import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { FC, KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowUpDown,
  FileText,
  Flame,
  Gauge,
  GitCompare,
  Globe,
  History,
  Loader2,
  MessageSquarePlus,
  MessageCircleQuestion,
  Moon,
  Search,
  Settings,
  Sparkles,
  Sun,
  Target,
  TrendingUp,
} from 'lucide-react';
import { useStore } from '../store/useStore';
import { useResearchResults } from '../hooks/useResearchLibrary';
import { hitLink, plainPreview, hitReference, researchLink } from '../utils/researchLinks';
import { useWatchlist } from '../hooks/useWatchlist';
import {
  getTrendingTickers,
  searchTickers,
  type TickerDirectoryItem,
} from '../api/marketDirectory';
import { buildDashboardAskAiDraft } from '../utils/dashboardAskAi';
import { getDashboardRouteSymbol } from '../utils/dashboardRouteContext';
import { useChatHandoff } from '../hooks/useChatHandoff';
import { TickerLogo } from './common/TickerLogo';
import { Dialog } from './ui/Dialog';

type PaletteGroup =
  | '我的研究'
  | '搜索结果'
  | '标的速达'
  | '最近热门标的'
  | '全部标的'
  | '快速研究'
  | '工作区'
  | '偏好设置';

type PaletteView = 'recommended' | 'trending' | 'all';

interface CommandAction {
  id: string;
  label: string;
  hint?: string;
  group: PaletteGroup;
  icon?: FC<{ size?: number; className?: string }>;
  tickerSymbol?: string;
  tickerName?: string | null;
  badge?: string;
  shortcut?: string;
  keywords?: string[];
  onAskAi?: () => void;
  execute: () => void;
}

const TICKER_QUERY_RE = /^(?:[A-Z]{1,5}(?:\.[A-Z]{1,2})?|\d{4,5}\.HK|\d{6}(?:\.(?:SS|SZ|BJ))?)$/;

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

export const CommandPalette: FC<CommandPaletteProps> = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    theme,
    setTheme,
    colorConvention,
    setColorConvention,
    currentTicker,
    authIdentity,
    conversationSummaries,
    startNewChat,
  } = useStore();
  const handoffToChat = useChatHandoff();
  const pageSymbol = getDashboardRouteSymbol(location.pathname) || (location.pathname === '/chat' ? currentTicker : null);
  const { watchlist } = useWatchlist();

  const [query, setQuery] = useState('');
  const library = useResearchResults(query, undefined, 5, isOpen);
  const [activeIndex, setActiveIndex] = useState(0);
  const [view, setView] = useState<PaletteView>('recommended');
  const [trendingItems, setTrendingItems] = useState<TickerDirectoryItem[]>([]);
  const [catalogItems, setCatalogItems] = useState<TickerDirectoryItem[]>([]);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [searchResults, setSearchResults] = useState<TickerDirectoryItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const actions: CommandAction[] = useMemo(
    () => [
      {
        id: 'new-chat',
        label: '新建对话',
        hint: '清空当前上下文开始新研究',
        group: '快速研究',
        icon: MessageSquarePlus,
        keywords: ['chat', 'new', '新对话'],
        execute: () => {
          startNewChat();
          navigate('/chat');
          onClose();
        },
      },
      {
        id: 'ask-ai-with-context',
        label: '问 AI（带当前页面上下文）',
        hint: '携带当前标的与看板状态进入对话',
        group: '快速研究',
        icon: MessageCircleQuestion,
        keywords: ['ask', 'ai', 'context', '提问', '上下文'],
        execute: () => {
          const symbol = getDashboardRouteSymbol(
            location.pathname,
            pageSymbol,
          );
          const tab = new URLSearchParams(location.search).get('tab');
          handoffToChat({
            draft: symbol ? buildDashboardAskAiDraft(symbol, tab) : '请分析我当前关注的问题',
            activeSymbol: symbol ?? undefined,
            sourceView: 'command_palette',
            sourceTab: tab ?? undefined,
          });
          onClose();
        },
      },
      {
        id: 'quick-valuation',
        label: '发起估值与财报深挖',
        hint: '预填结构化研究问题，支持直接发送',
        group: '快速研究',
        icon: Sparkles,
        keywords: ['valuation', 'analyze', 'analysis', '估值', '分析', '财报'],
        execute: () => {
          const seed = (pageSymbol || 'AAPL').trim().toUpperCase();
          handoffToChat({ sourceView: 'command_palette', activeSymbol: seed, draft: `请深入分析 ${seed} 的最新财报增长质量、估值水平与核心风险` });
          onClose();
        },
      },
      {
        id: 'quick-compare',
        label: '发起双标的横向对比',
        hint: '营收增速、估值与技术面对比',
        group: '快速研究',
        icon: GitCompare,
        keywords: ['compare', '对比', '竞品'],
        execute: () => {
          const seed = (pageSymbol || '').trim().toUpperCase();
          handoffToChat({ sourceView: 'command_palette', draft: seed && seed !== 'MSFT' ? `横向对比 ${seed} 与 MSFT 的营收增长、盈利能力、估值水平与核心风险` : '横向对比 AAPL 与 MSFT 的营收增长、盈利能力、估值水平与核心风险' });
          onClose();
        },
      },
      {
        id: 'quick-deep-report',
        label: '撰写深度投资研究报告',
        hint: '综合 SEC 财报、电话会与权威来源',
        group: '快速研究',
        icon: FileText,
        keywords: ['report', '研报', '深度报告'],
        execute: () => {
          const seed = (pageSymbol || 'NVDA').trim().toUpperCase();
          handoffToChat({ sourceView: 'command_palette', activeSymbol: seed, draft: `请写一份 ${seed} 深度投资研究报告，结合最新季报、竞争格局、估值区间给出核心结论与风险提示` });
          onClose();
        },
      },
      {
        id: 'open-dashboard',
        label: '自选与行情',
        group: '工作区',
        icon: Gauge,
        keywords: ['dashboard', '看板', '行情'],
        execute: () => {
          navigate('/dashboard');
          onClose();
        },
      },
      {
        id: 'open-history',
        label: '全部研究',
        group: '工作区',
        icon: History,
        keywords: ['history', 'prediction', 'report', '历史', '预测', '报告'],
        execute: () => {
          navigate('/history');
          onClose();
        },
      },
      {
        id: 'open-track-record',
        label: '公开 US20 基准',
        group: '工作区',
        icon: Target,
        keywords: ['track', 'record', '战绩', '胜率'],
        execute: () => {
          navigate('/track-record');
          onClose();
        },
      },
      {
        id: 'toggle-dark-mode',
        label: '切换明暗主题',
        hint: theme === 'dark' ? '当前：深色' : '当前：浅色',
        group: '偏好设置',
        icon: theme === 'dark' ? Sun : Moon,
        keywords: ['theme', 'dark', 'light', '深色', '浅色', '主题'],
        execute: () => {
          setTheme(theme === 'dark' ? 'light' : 'dark');
          onClose();
        },
      },
      {
        id: 'toggle-color-convention',
        label: `切换涨跌色（当前：${colorConvention === 'cn' ? 'A股' : '国际'}）`,
        hint: colorConvention === 'cn' ? '红涨绿跌' : '绿涨红跌',
        group: '偏好设置',
        icon: ArrowUpDown,
        keywords: ['color', 'red', 'green', '涨跌色', '红绿'],
        execute: () => {
          setColorConvention(colorConvention === 'cn' ? 'intl' : 'cn');
          onClose();
        },
      },
      {
        id: 'open-settings',
        label: '打开设置与模型配置',
        group: '偏好设置',
        icon: Settings,
        keywords: ['settings', 'model', 'api', '设置', '模型'],
        execute: () => {
          onClose();
          window.dispatchEvent(new CustomEvent('finsight:open-settings'));
        },
      },
    ],
    [
      pageSymbol,
      colorConvention,
      location.pathname,
      location.search,
      navigate,
      onClose,
      startNewChat,
      setColorConvention,
      handoffToChat,
      setTheme,
      theme,
    ],
  );

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    if (trendingItems.length === 0) {
      getTrendingTickers(15, controller.signal)
        .then((res) => setTrendingItems(res.items || []))
        .catch(() => {});
    }
    if (catalogItems.length === 0) {
      searchTickers('', 30, 0, controller.signal)
        .then((res) => {
          setCatalogItems(res.items || []);
          setCatalogTotal(res.total || 0);
        })
        .catch(() => {});
    }
    return () => controller.abort();
  }, [isOpen, trendingItems.length, catalogItems.length]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (!TICKER_QUERY_RE.test(trimmed.toUpperCase())) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      searchTickers(trimmed, 20, 0, controller.signal)
        .then((res) => {
          setSearchResults(res.items || []);
          setSearchLoading(false);
        })
        .catch((err) => {
          if (err?.name !== 'CanceledError' && err?.name !== 'AbortError') {
            setSearchLoading(false);
          }
        });
    }, 160);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, query]);

  const handleLoadMoreCatalog = useCallback(async () => {
    if (loadingMore || catalogItems.length >= catalogTotal) return;
    setLoadingMore(true);
    try {
      const res = await searchTickers('', 40, catalogItems.length);
      setCatalogItems((prev) => {
        const seen = new Set(prev.map((item) => item.symbol));
        const next = (res.items || []).filter((item) => !seen.has(item.symbol));
        return [...prev, ...next];
      });
      setCatalogTotal(res.total || catalogTotal);
    } catch {
      // ignore transient error
    } finally {
      setLoadingMore(false);
    }
  }, [catalogItems.length, catalogTotal, loadingMore]);

  const buildTickerAction = useCallback(
    (item: TickerDirectoryItem, group: PaletteGroup, idPrefix: string): CommandAction => {
      const displayTitle = item.name_zh ? `${item.symbol} · ${item.name_zh}` : item.symbol;
      const hintParts = [item.name !== item.symbol ? item.name : null, item.exchange].filter(Boolean);
      return {
        id: `${idPrefix}-${item.symbol}`,
        label: displayTitle,
        hint: hintParts.join(' · '),
        group,
        tickerSymbol: item.symbol,
        tickerName: item.name_zh || item.name,
        badge: item.hot_rank ? `#${item.hot_rank}` : item.market,
        onAskAi: () => {
          handoffToChat({
            draft: `分析一下 ${item.symbol} 的最新基本面、技术面、核心催化剂与主要风险`,
            activeSymbol: item.symbol,
            sourceView: 'command_palette',
          });
          onClose();
        },
        execute: () => {
          navigate(`/dashboard/${encodeURIComponent(item.symbol)}`);
          onClose();
        },
      };
    },
    [handoffToChat, navigate, onClose],
  );

  const baseActions = useMemo(() => {
    const raw = query.trim();
    const upper = raw.toUpperCase();
    const normalized = raw.toLowerCase();

    if (!normalized) {
      if (view === 'trending') {
        return trendingItems.map((item) => buildTickerAction(item, '最近热门标的', 'hot-tab'));
      }
      if (view === 'all') {
        return catalogItems.map((item) => buildTickerAction(item, '全部标的', 'all-tab'));
      }
      const watchlistActions: CommandAction[] = watchlist.slice(0, 4).map((item) => ({
        id: `watch-${item.symbol}`,
        label: `${item.symbol}${item.name && item.name !== item.symbol ? ` · ${item.name}` : ''}`,
        hint: '打开自选看板',
        group: '标的速达',
        tickerSymbol: item.symbol,
        tickerName: item.name,
        badge: '自选',
        execute: () => {
          navigate(`/dashboard/${encodeURIComponent(item.symbol)}`);
          onClose();
        },
      }));
      const hotPreview = trendingItems
        .slice(0, 6)
        .map((item) => buildTickerAction(item, '最近热门标的', 'hot-rec'));
      return [...actions.filter((action) => action.id === 'open-history'), ...watchlistActions, ...actions.filter((action) => action.id !== 'open-history'), ...hotPreview];
    }

    const dynamic: CommandAction[] = [];
    const seenSymbols = new Set<string>();

    if (upper && TICKER_QUERY_RE.test(upper)) {
      seenSymbols.add(upper);
      dynamic.push(
        {
          id: `ticker-dashboard-${upper}`,
          label: `查看 ${upper} 个股看板`,
          hint: '行情走势、财报指标、技术面与新闻',
          group: '标的速达',
          tickerSymbol: upper,
          tickerName: upper,
          execute: () => {
            navigate(`/dashboard/${encodeURIComponent(upper)}`);
            onClose();
          },
        },
        {
          id: `ticker-research-${upper}`,
          label: `研究 ${upper}（基本面 + 技术面 + 风险）`,
          hint: '直达对话工作台',
          group: '标的速达',
          icon: Sparkles,
          execute: () => {
            handoffToChat({
              draft: `分析一下 ${upper} 的最新基本面、技术面、核心催化剂与主要风险`,
              activeSymbol: upper,
              sourceView: 'command_palette',
            });
            onClose();
          },
        },
      );
    }

    const remoteTickerActions = searchResults
      .filter((item) => !seenSymbols.has(item.symbol))
      .map((item) => {
        seenSymbols.add(item.symbol);
        return buildTickerAction(item, '搜索结果', 'search');
      });

    const watchlistActions: CommandAction[] = watchlist
      .filter(
        (item) =>
          !seenSymbols.has(item.symbol.toUpperCase()) &&
          (item.symbol.toLowerCase().includes(normalized) ||
            (item.name || '').toLowerCase().includes(normalized)),
      )
      .slice(0, 4)
      .map((item) => ({
        id: `watch-${item.symbol}`,
        label: `${item.symbol}${item.name && item.name !== item.symbol ? ` · ${item.name}` : ''}`,
        hint: '打开自选看板',
        group: '标的速达' as const,
        tickerSymbol: item.symbol,
        tickerName: item.name,
        badge: '自选',
        execute: () => {
          navigate(`/dashboard/${encodeURIComponent(item.symbol)}`);
          onClose();
        },
      }));

    const matchedBase = actions.filter((action) => {
      const inLabel = action.label.toLowerCase().includes(normalized);
      const inHint = action.hint?.toLowerCase().includes(normalized);
      const inKeywords = action.keywords?.some((keyword) =>
        keyword.toLowerCase().includes(normalized),
      );
      return inLabel || Boolean(inHint) || Boolean(inKeywords);
    });

    return [...dynamic, ...remoteTickerActions, ...watchlistActions, ...matchedBase];
  }, [
    actions,
    buildTickerAction,
    catalogItems,
    handoffToChat,
    navigate,
    onClose,
    query,
    searchResults,
    trendingItems,
    view,
    watchlist,
  ]);

  const results: CommandAction[] = [];
  const open = (path: string) => { navigate(path); onClose(); };
  if (authIdentity && !query.trim() && view === 'recommended') {
    for (const item of conversationSummaries.filter((row) => row.messageCount > 0).slice(0, 3)) {
      const path = `/chat?session=${encodeURIComponent(item.sessionId)}`;
      results.push({ id: path, label: item.title, hint: plainPreview(item.lastMessagePreview || ''),
        badge: '最近', group: '我的研究', icon: MessageCircleQuestion, execute: () => open(path) });
    }
  }
  for (const hit of library.messages) {
    results.push({ id: hitLink(hit), label: hit.question || hit.title, hint: [hit.symbols.join(' / '), new Date(hit.timestamp).toLocaleDateString('zh-CN'), plainPreview(hit.snippet)].filter(Boolean).join(' · '),
      badge: hit.role === 'user' ? '提问' : '回答', group: '我的研究', icon: MessageCircleQuestion,
      execute: () => open(hitLink(hit)),
      onAskAi: hit.message_id && hit.role === 'assistant' ? () => {
        const state = useStore.getState();
        handoffToChat({ sourceView: 'research', targetSession: state.sessionId, draft: state.draft || '结合这份研究，请进一步分析',
          activeSymbol: hit.symbols.length === 1 ? hit.symbols[0] : undefined, reference: hitReference(hit), referenceLabel: hit.question || hit.title });
        onClose();
      } : undefined });
  }
  for (const item of library.reports) {
    const path = researchLink({ kind: 'report', report_id: item.report_id });
    results.push({ id: path, label: item.title || item.ticker || '研究报告', hint: item.summary, badge: '报告',
      group: '我的研究', icon: FileText, execute: () => open(path) });
  }
  for (const { prediction } of library.predictions) {
    const path = researchLink({ kind: 'prediction', prediction_id: prediction.prediction_id });
    results.push({ id: path, label: `${prediction.symbol} · ${prediction.created_at.slice(0, 10)}`, hint: prediction.thesis,
      badge: '预测', group: '我的研究', icon: Target, execute: () => open(path) });
  }
  const filteredActions = [...results, ...baseActions];
  if (authIdentity && query.trim()) {
    filteredActions.push({ id: 'all-matches', label: '查看全部对话匹配', hint: query.trim(),
      group: '我的研究', icon: History, execute: () => open(`/history?q=${encodeURIComponent(query.trim())}`) });
  }

  useEffect(() => {
    setActiveIndex(0);
  }, [filteredActions.length]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setView('recommended');
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [isOpen]);

  const executeAction = useCallback((action: CommandAction) => {
    action.execute();
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault();
          setActiveIndex((prev) => (prev < filteredActions.length - 1 ? prev + 1 : 0));
          return;
        case 'ArrowUp':
          event.preventDefault();
          setActiveIndex((prev) => (prev > 0 ? prev - 1 : filteredActions.length - 1));
          return;
        case 'Enter': {
          event.preventDefault();
          const target = filteredActions[activeIndex];
          if (target) executeAction(target);
          return;
        }
        default:
          return;
      }
  };

  useEffect(() => {
    if (!listRef.current) return;
    const activeElement = listRef.current.querySelector<HTMLElement>(`[data-command-index="${activeIndex}"]`);
    activeElement?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const modKey =
    typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.userAgent)
      ? '⌘'
      : 'Ctrl';

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      labelledBy="command-palette-title"
      ariaLabel="命令面板"
      overlayClassName="items-start pt-[20vh]"
      panelClassName="bg-fin-card border border-fin-border rounded-xl w-full max-w-lg shadow-2xl overflow-hidden"
    >
      <h2 id="command-palette-title" className="sr-only">
        命令面板
      </h2>

      <div className="flex items-center gap-3 px-4 py-3 border-b border-fin-border">
        <Search size={18} className="text-fin-muted shrink-0" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          maxLength={256}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="搜索对话正文、报告、个人预测、股票代码或命令…"
          aria-label="搜索标的或命令"
          className="flex-1 bg-transparent text-fin-text text-sm placeholder:text-fin-muted outline-none border-none"
        />
        {searchLoading && <Loader2 size={14} className="animate-spin text-fin-muted shrink-0" />}
        <kbd className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-fin-border text-[10px] text-fin-muted font-mono">
          ESC
        </kbd>
      </div>

      {!query.trim() && (
        <div className="flex items-center gap-1.5 px-3 py-2 border-b border-fin-border/70 bg-fin-bg-secondary/35 text-xs">
          <button
            type="button"
            onClick={() => setView('recommended')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
              view === 'recommended'
                ? 'bg-fin-primary/14 text-fin-primary'
                : 'text-fin-muted hover:text-fin-text hover:bg-fin-hover'
            }`}
          >
            <TrendingUp size={13} />
            推荐
          </button>
          <button
            type="button"
            onClick={() => setView('trending')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
              view === 'trending'
                ? 'bg-fin-primary/14 text-fin-primary'
                : 'text-fin-muted hover:text-fin-text hover:bg-fin-hover'
            }`}
          >
            <Flame size={13} />
            最近热门
          </button>
          <button
            type="button"
            onClick={() => setView('all')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
              view === 'all'
                ? 'bg-fin-primary/14 text-fin-primary'
                : 'text-fin-muted hover:text-fin-text hover:bg-fin-hover'
            }`}
          >
            <Globe size={13} />
            全部标的
            {catalogTotal > 0 && (
              <span className="text-[10px] opacity-75 font-mono">
                {catalogTotal.toLocaleString()}
              </span>
            )}
          </button>
        </div>
      )}

      <div ref={listRef} className="max-h-96 overflow-y-auto p-2" role="listbox">
        {library.error && <button type="button" className="p-3 text-sm text-t-accent" onClick={library.retry}>部分研究记录读取失败，重试</button>}
        {library.loading && <p role="status" className="p-3 text-sm text-t-text3">正在检索我的研究…</p>}
        {filteredActions.length === 0 && !library.loading ? (
          <div className="px-4 py-6 text-center text-sm text-fin-muted">没有匹配的标的或命令</div>
        ) : (
          filteredActions.map((action, index) => {
            const isActive = index === activeIndex;
            const Icon = action.icon;
            const showGroup = index === 0 || filteredActions[index - 1].group !== action.group;
            return (
              <div key={action.id}>
                {showGroup && (
                  <div className="px-3 pb-1 pt-2 text-[11px] font-medium text-fin-muted first:pt-0.5">
                    {action.group}
                  </div>
                )}
                <div
                  className={`w-full flex items-center gap-2 px-2 py-1 rounded-lg transition-colors ${
                    isActive ? 'bg-fin-primary/12 text-fin-primary' : 'text-fin-text hover:bg-fin-hover'
                  }`}
                  onMouseEnter={() => setActiveIndex(index)}
                >
                  <button
                    type="button"
                    data-command-index={index}
                    role="option"
                    aria-label={action.label}
                    aria-selected={isActive}
                    onClick={() => executeAction(action)}
                    className="flex min-w-0 flex-1 items-center gap-3 px-1 py-1 text-sm text-left cursor-pointer"
                  >
                    {action.tickerSymbol ? (
                      <TickerLogo symbol={action.tickerSymbol} name={action.tickerName} size={24} />
                    ) : Icon ? (
                      <Icon size={15} className="shrink-0" />
                    ) : null}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{action.label}</span>
                      {action.hint && <span className="block truncate text-[11px] text-fin-muted">{action.hint}</span>}
                    </span>
                    {action.badge && (
                      <span className="shrink-0 rounded border border-fin-border/80 px-1.5 py-0.5 text-[10px] font-mono text-fin-muted">
                        {action.badge}
                      </span>
                    )}
                    {action.shortcut && (
                      <kbd className="text-[10px] text-fin-muted font-mono border border-fin-border px-1.5 py-0.5 rounded">
                        {action.shortcut}
                      </kbd>
                    )}
                  </button>
                  {action.onAskAi && (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        action.onAskAi?.();
                      }}
                      className="shrink-0 rounded-md border border-fin-border px-2 py-1 text-[11px] text-fin-muted hover:border-fin-primary hover:text-fin-primary transition-colors cursor-pointer"
                    >
                      {action.group === '我的研究' ? '引用到对话' : '问 AI'}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
        {!query.trim() && view === 'all' && catalogItems.length < catalogTotal && (
          <div className="pt-2 pb-1 text-center">
            <button
              type="button"
              onClick={handleLoadMoreCatalog}
              disabled={loadingMore}
              className="inline-flex items-center gap-1.5 rounded-lg border border-fin-border px-3 py-1.5 text-xs text-fin-muted hover:text-fin-text hover:bg-fin-hover transition-colors cursor-pointer disabled:opacity-60"
            >
              {loadingMore && <Loader2 size={12} className="animate-spin" />}
              加载更多（已显示 {catalogItems.length} / {catalogTotal.toLocaleString()}）
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-4 px-4 py-2 border-t border-fin-border text-[10px] text-fin-muted">
        <span className="flex items-center gap-1">
          <kbd className="px-1 py-0.5 rounded border border-fin-border font-mono">&uarr;&darr;</kbd>
          导航
        </span>
        <span className="flex items-center gap-1">
          <kbd className="px-1 py-0.5 rounded border border-fin-border font-mono">Enter</kbd>
          选择
        </span>
        <span className="flex items-center gap-1">
          <kbd className="px-1 py-0.5 rounded border border-fin-border font-mono">{modKey}+K</kbd>
          切换
        </span>
      </div>
    </Dialog>
  );
};
