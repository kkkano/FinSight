import { Eraser, Menu, Moon, PanelRightClose, PanelRightOpen, Sun } from 'lucide-react';
import { useEffect } from 'react';
import type { MouseEvent } from 'react';
import { AgentLogPanel } from '../agent-log';
import { ChatInput } from '../ChatInput';
import { ChatList } from '../ChatList';
import { useDeveloperMode } from '../../hooks/useDeveloperMode';
import { ResearchLocation } from '../chat/ResearchLocation';
import { ResearchHome } from '../research/ResearchHome';
import researchMark from '../../assets/finsight-research.svg';
import { useStore } from '../../store/useStore';
import { observedMessageTickers } from "../RightPanel.utils";

type ChatWorkspaceProps = {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onDashboardRequest: (symbol: string) => void;
  onOpenSidebar?: () => void;
  contextPanel: {
    panelWidth: number;
    isExpanded: boolean;
    onExpand: () => void;
    onCollapse: () => void;
    onResizeStart: (event: MouseEvent) => void;
  };
  initialReportId?: string | null;
};

export function ChatWorkspace({
  theme,
  onToggleTheme,
  onDashboardRequest,
  onOpenSidebar,
  contextPanel,
  initialReportId,
}: ChatWorkspaceProps) {
  const [developerMode] = useDeveloperMode();
  const sessionId = useStore((state) => state.sessionId);
  const conversationSummaries = useStore((state) => state.conversationSummaries);
  const hasMessages = useStore((state) => state.messages.some((message) => message.id !== 'welcome'));
  const returning = conversationSummaries.some((item) => item.messageCount > 0);
  const hasSelection = useStore((state) => Boolean(state.pendingChatHandoffContextBySession[state.sessionId]));
  const turnCount = useStore((state) => state.messages.filter((message) => message.role === 'user').length);
  const updatedAt = useStore((state) => state.messages.at(-1)?.timestamp);
  const latestResearch = useStore((state) => [...state.messages].reverse().find((message) => message.role === 'assistant' && message.runId));
  const observedTickers = observedMessageTickers(latestResearch);
  const clearConversationContext = useStore((state) => state.clearConversationContext);
  const clearSessionUnread = useStore((state) => state.clearSessionUnread);
  const isCurrentSessionUnread = useStore((state) => Boolean(state.unreadBySession[state.sessionId]));
  useEffect(() => {
    if (isCurrentSessionUnread) clearSessionUnread(sessionId);
  }, [isCurrentSessionUnread, sessionId, clearSessionUnread]);

  return (
    <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden relative">
      <header className="h-[60px] bg-t-bg border-b border-t-border flex items-center justify-between px-6 shrink-0 max-lg:px-3">
        <div className="flex items-center gap-2 min-w-0 flex-1 pr-3">
          {onOpenSidebar && (
            <button
              type="button"
              data-testid="mobile-sidebar-toggle"
              onClick={onOpenSidebar}
              aria-label="打开导航菜单"
              className="hidden h-11 w-11 shrink-0 items-center justify-center rounded-lg text-t-text2 hover:bg-t-hover hover:text-t-text max-lg:inline-flex"
            >
              <Menu size={20} />
            </button>
          )}
          <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="truncate text-[14.5px] font-semibold tracking-tight text-t-text">
              {hasMessages ? conversationSummaries.find((item) => item.sessionId === sessionId)?.title || '新对话' : '新对话'}
            </h1>
            {observedTickers.slice(0, 3).map((ticker) => (
              <button
                key={ticker}
                type="button"
                onClick={() => onDashboardRequest(ticker)}
                title={`查看 ${ticker} 个股看板`}
                className="num hidden sm:inline-flex shrink-0 items-center rounded-md border border-t-border bg-t-bg-2 px-1.5 py-0.5 text-[11px] font-medium text-t-text2 transition-colors hover:border-t-accent/50 hover:text-t-accent"
              >
                {ticker}
              </button>
            ))}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-t-text3 max-sm:hidden">
            <span className="truncate">
              {turnCount && updatedAt
                ? `${turnCount} 轮 · 更新于 ${new Date(updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`
                : ''}
            </span>
          </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 max-lg:justify-end max-lg:overflow-x-auto scrollbar-hide">
          <button
            type="button"
            onClick={clearConversationContext}
            className="design-ghost [@media(pointer:coarse)]:min-h-11"
            title="清空上下文"
            aria-label="清空上下文"
          >
            <Eraser size={14} />
            <span className="hidden sm:inline">清空</span>
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="design-ghost [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
            title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            type="button"
            data-testid={!contextPanel.isExpanded ? 'context-panel-expand' : undefined}
            onClick={contextPanel.isExpanded ? contextPanel.onCollapse : contextPanel.onExpand}
            className={`design-ghost relative [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 ${contextPanel.isExpanded ? '!border-t-accent/40 !bg-t-accent/10 !text-t-accent' : ''}`}
            title={contextPanel.isExpanded ? '收起标的面板' : '展开标的与研究详情'}
            aria-label={contextPanel.isExpanded ? '收起标的面板' : '展开标的与研究详情'}
          >
            {contextPanel.isExpanded ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
        </div>
      </header>

      <ResearchLocation reportId={initialReportId} />
      <div className="flex-1 min-h-0 flex overflow-hidden">

        <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 overflow-hidden">
          <div className={`flex-1 bg-t-bg flex flex-col min-h-0 ${hasMessages ? 'overflow-hidden' : 'overflow-y-auto'}`}>
            {hasMessages ? <ChatList /> : <div className={`mx-auto flex shrink-0 items-center gap-3 pb-6 max-sm:gap-2 max-sm:pb-5 ${returning && !hasSelection ? 'pt-[clamp(32px,6vh,84px)] max-sm:pt-8' : 'pt-[clamp(48px,18vh,240px)]'}`} aria-label="研究助手欢迎页">
              <img src={researchMark} alt="" className="h-10 w-10 max-sm:h-8 max-sm:w-8" />
              <h2 className="text-[29px] font-semibold tracking-tight text-t-text max-sm:text-[23px]">今天想研究什么？</h2>
            </div>}
            <ChatInput onDashboardRequest={onDashboardRequest} />
            {!hasMessages && !hasSelection && <div className="shrink-0 px-6 pb-8 max-sm:px-3"><ResearchHome /></div>}
          </div>
          {developerMode && <div className="shrink-0"><AgentLogPanel /></div>}
        </div>

      </div>
    </div>
  );
}
