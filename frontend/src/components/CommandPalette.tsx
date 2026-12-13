import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { FC, KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowUpDown,
  FileText,
  Gauge,
  GitCompare,
  History,
  MessageSquarePlus,
  MessageCircleQuestion,
  Moon,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  Target,
  TrendingUp,
} from 'lucide-react';
import { useStore } from '../store/useStore';
import { useDashboardStore } from '../store/dashboardStore';
import { useWatchlist } from '../hooks/useWatchlist';
import { buildDashboardAskAiDraft } from '../utils/dashboardAskAi';
import { getDashboardRouteSymbol } from '../utils/dashboardRouteContext';
import { useChatHandoff } from '../hooks/useChatHandoff';
import { Dialog } from './ui/Dialog';

interface CommandAction {
  id: string;
  label: string;
  hint?: string;
  group: '标的速达' | '快速研究' | '工作区' | '偏好设置';
  icon: FC<{ size?: number; className?: string }>;
  shortcut?: string;
  keywords?: string[];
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
    setDraft,
    currentTicker,
    startNewChat,
  } = useStore();
  const handoffToChat = useChatHandoff();
  const activeAsset = useDashboardStore((state) => state.activeAsset);
  const { watchlist } = useWatchlist();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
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
            activeAsset?.symbol || currentTicker,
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
          const seed = (activeAsset?.symbol || currentTicker || 'AAPL').trim().toUpperCase();
          setDraft(`请深入分析 ${seed} 的最新财报增长质量、估值水平与核心风险`);
          navigate('/chat');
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
          const seed = (activeAsset?.symbol || currentTicker || '').trim().toUpperCase();
          setDraft(seed && seed !== 'MSFT' ? `横向对比 ${seed} 与 MSFT 的营收增长、盈利能力、估值水平与核心风险` : '横向对比 AAPL 与 MSFT 的营收增长、盈利能力、估值水平与核心风险');
          navigate('/chat');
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
          const seed = (activeAsset?.symbol || currentTicker || 'NVDA').trim().toUpperCase();
          setDraft(`请写一份 ${seed} 深度投资研究报告，结合最新季报、竞争格局、估值区间给出核心结论与风险提示`);
          navigate('/chat');
          onClose();
        },
      },
      {
        id: 'open-today',
        label: '打开今日摘要',
        group: '工作区',
        icon: Sun,
        keywords: ['today', '今日', '自选'],
        execute: () => {
          navigate('/today');
          onClose();
        },
      },
      {
        id: 'open-dashboard',
        label: '打开个股看板',
        group: '工作区',
        icon: Gauge,
        keywords: ['dashboard', '看板', '行情'],
        execute: () => {
          const seed = (activeAsset?.symbol || currentTicker || watchlist[0]?.symbol || '').trim().toUpperCase();
          navigate(seed ? `/dashboard/${encodeURIComponent(seed)}` : '/dashboard');
          onClose();
        },
      },
      {
        id: 'open-history',
        label: '打开历史与报告库',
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
        label: '打开预测战绩',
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
      activeAsset?.symbol,
      colorConvention,
      currentTicker,
      location.pathname,
      location.search,
      navigate,
      onClose,
      setDraft,
      startNewChat,
      setColorConvention,
      handoffToChat,
      setTheme,
      theme,
      watchlist,
    ],
  );

  const filteredActions = useMemo(() => {
    const raw = query.trim();
    const upper = raw.toUpperCase();
    const normalized = raw.toLowerCase();
    const dynamic: CommandAction[] = [];

    if (upper && TICKER_QUERY_RE.test(upper)) {
      dynamic.push(
        {
          id: `ticker-dashboard-${upper}`,
          label: `查看 ${upper} 个股看板`,
          hint: '行情走势、财报指标、技术面与新闻',
          group: '标的速达',
          icon: TrendingUp,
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

    const watchlistActions: CommandAction[] = watchlist
      .filter((item) => !normalized || item.symbol.toLowerCase().includes(normalized) || (item.name || '').toLowerCase().includes(normalized))
      .slice(0, normalized ? 4 : 3)
      .map((item) => ({
        id: `watch-${item.symbol}`,
        label: `${item.symbol}${item.name && item.name !== item.symbol ? ` · ${item.name}` : ''}`,
        hint: '打开自选看板',
        group: '标的速达' as const,
        icon: Star,
        execute: () => {
          navigate(`/dashboard/${encodeURIComponent(item.symbol)}`);
          onClose();
        },
      }));

    const matchedBase = !normalized ? actions : actions.filter((action) => {
      const inLabel = action.label.toLowerCase().includes(normalized);
      const inHint = action.hint?.toLowerCase().includes(normalized);
      const inKeywords = action.keywords?.some((keyword) =>
        keyword.toLowerCase().includes(normalized),
      );
      return inLabel || Boolean(inHint) || Boolean(inKeywords);
    });

    return [...dynamic, ...watchlistActions, ...matchedBase];
  }, [actions, handoffToChat, navigate, onClose, query, watchlist]);

  useEffect(() => {
    setActiveIndex(0);
  }, [filteredActions.length]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [isOpen]);

  const executeAction = useCallback((action: CommandAction) => {
    action.execute();
  }, []);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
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
    },
    [filteredActions, activeIndex, executeAction],
  );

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
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="输入股票代码（如 AAPL / 0700.HK）或搜索命令…"
          aria-label="搜索标的或命令"
          className="flex-1 bg-transparent text-fin-text text-sm placeholder:text-fin-muted outline-none border-none"
        />
        <kbd className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-fin-border text-[10px] text-fin-muted font-mono">
          ESC
        </kbd>
      </div>

      <div ref={listRef} className="max-h-80 overflow-y-auto p-2" role="listbox">
        {filteredActions.length === 0 ? (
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
                <button
                  data-command-index={index}
                  role="option"
                  aria-selected={isActive}
                  onClick={() => executeAction(action)}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={`w-full flex items-center gap-3 px-3 py-2 text-sm transition-colors rounded-lg cursor-pointer ${
                    isActive ? 'bg-fin-primary/12 text-fin-primary' : 'text-fin-text hover:bg-fin-hover'
                  }`}
                >
                  <Icon size={15} className="shrink-0" />
                  <span className="min-w-0 flex-1 text-left">
                    <span className="block truncate font-medium">{action.label}</span>
                    {action.hint && <span className="block truncate text-[11px] text-fin-muted">{action.hint}</span>}
                  </span>
                  {action.shortcut && (
                    <kbd className="text-[10px] text-fin-muted font-mono border border-fin-border px-1.5 py-0.5 rounded">
                      {action.shortcut}
                    </kbd>
                  )}
                </button>
              </div>
            );
          })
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
