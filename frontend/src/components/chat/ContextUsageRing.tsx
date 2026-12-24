import { useEffect, useMemo, useRef, useState } from 'react';
import { Minimize2, Loader2 } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { useModelSelectionStore } from '../../store/modelSelection';
import { useContextUsageStore } from '../../store/contextUsage';
import { computeContextSummary, formatTokenCount } from './contextUsageUtils';

interface ContextUsageRingProps {
  draftText: string;
  selectedSkillCount: number;
  imageAttachmentCount: number;
  selectionSnippetChars: number;
  onCompact?: () => void;
  compacting?: boolean;
}

export function ContextUsageRing({
  draftText,
  selectedSkillCount,
  imageAttachmentCount,
  selectionSnippetChars,
  onCompact,
  compacting = false,
}: ContextUsageRingProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const sessionId = useStore((state) => state.sessionId);
  const messages = useStore((state) => state.messages);
  const isChatLoading = useStore((state) => state.isChatLoading);
  const catalog = useModelSelectionStore((state) => state.catalog);
  const defaultModelId = useModelSelectionStore((state) => state.defaultModelId);
  const selection = useModelSelectionStore((state) => state.selection);
  const metadata = useModelSelectionStore((state) => state.metadata);
  const serverUsage = useContextUsageStore((state) => state.bySession[sessionId]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const activeSystemModel = selection?.source === 'system'
    ? catalog.find((item) => item.id === selection.model_id)
    : !selection
      ? catalog.find((item) => item.id === defaultModelId) || catalog.find((item) => item.available) || catalog[0]
      : undefined;

  const activeModelName = selection?.source === 'custom'
    ? selection.model
    : activeSystemModel?.model || metadata?.label || null;
  const activeContextWindow = selection?.source === 'custom'
    ? metadata?.context_window
    : activeSystemModel?.context_window ?? metadata?.context_window;
  const activeMaxOutput = selection?.source === 'custom'
    ? metadata?.max_output
    : activeSystemModel?.max_output ?? metadata?.max_output;

  const summary = useMemo(() => computeContextSummary({
    serverUsage,
    activeModelName,
    modelContextWindow: activeContextWindow,
    modelMaxOutput: activeMaxOutput,
    messages,
    draftText,
    selectedSkillCount,
    imageAttachmentCount,
    selectionSnippetChars,
  }), [
    activeContextWindow,
    activeMaxOutput,
    activeModelName,
    draftText,
    imageAttachmentCount,
    messages,
    selectedSkillCount,
    selectionSnippetChars,
    serverUsage,
  ]);

  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const strokeColor = summary.budgetPercent >= 85
    ? 'var(--t-danger, #ef4444)'
    : summary.budgetPercent >= 65
      ? 'var(--t-amber, #f59e0b)'
      : 'rgb(var(--t-accent, 37 99 235))';
  const progressDash = Math.max(summary.usedTokens > 0 ? 1.5 : 0, summary.ratio * circumference);
  const hasCompactableMessages = messages.some((msg) => msg.id !== 'welcome' && (msg.role === 'user' || msg.role === 'assistant'));

  return (
    <div ref={rootRef} className="max-sm:static sm:relative inline-flex items-center">
      <button
        type="button"
        data-testid="context-usage-ring"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`上下文占用 ${summary.percent.toFixed(1)}%`}
        title={`上下文占用：${summary.percent.toFixed(1)}%（${formatTokenCount(summary.usedTokens)} / ${formatTokenCount(summary.contextWindow)}）`}
        className="inline-flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-t-text2 transition-colors hover:border-t-border hover:bg-t-hover hover:text-t-text"
      >
        <svg viewBox="0 0 20 20" width={18} height={18} className="-rotate-90" aria-hidden="true">
          <circle
            cx="10"
            cy="10"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            opacity="0.2"
          />
          <circle
            cx="10"
            cy="10"
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2.4"
            strokeDasharray={`${progressDash} ${circumference}`}
            strokeLinecap="round"
          />
        </svg>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="上下文占用详情"
          data-testid="context-usage-popover"
          className="absolute bottom-full z-50 mb-2 max-sm:left-2 max-sm:right-2 max-sm:w-auto sm:left-auto sm:right-0 sm:w-72 rounded-xl border border-t-border bg-t-surface p-3 shadow-lg"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-t-text">上下文窗口占用</span>
            <span className="num text-xs font-semibold text-t-text">
              {summary.percent.toFixed(1)}%
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-t-text3">
            <span className="num" data-testid="context-usage-window">
              {formatTokenCount(summary.usedTokens)} / {formatTokenCount(summary.contextWindow)} tokens
            </span>
            <span className="truncate" data-testid="context-usage-source">{summary.sourceLabel}</span>
          </div>
          <div className="mt-1 flex items-center justify-between text-[10.5px] text-t-text3">
            <span>本次研究可用输入预算</span>
            <span className="num" data-testid="context-usage-effective-budget">
              {formatTokenCount(summary.effectiveInputBudget)} tokens
            </span>
          </div>
          {summary.providerPromptTokens !== null && (
            <div className="mt-0.5 flex items-center justify-between text-[10.5px] text-t-text3">
              <span>上次模型实际输入</span>
              <span className="num" data-testid="context-usage-provider-prompt">
                {formatTokenCount(summary.providerPromptTokens)} tokens
              </span>
            </div>
          )}

          {/* 彩色分段条 */}
          <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-t-hover" aria-hidden="true">
            {summary.segments.map((seg) => {
              const widthPct = Math.min(100, (seg.tokens / Math.max(1, summary.contextWindow)) * 100);
              if (widthPct <= 0) return null;
              return (
                <div
                  key={seg.key}
                  style={{ width: `${Math.max(widthPct, 1)}%`, backgroundColor: seg.color }}
                  title={`${seg.label}: ${formatTokenCount(seg.tokens)}`}
                />
              );
            })}
          </div>

          {/* 各部分明细 */}
          <ul className="mt-2.5 space-y-1.5 text-[11.5px]">
            {summary.segments.map((seg) => {
              const segPct = (seg.tokens / Math.max(1, summary.contextWindow)) * 100;
              return (
                <li key={seg.key} className="flex items-center justify-between gap-2 text-t-text2">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: seg.color }} />
                    <span className="truncate">{seg.label}</span>
                  </span>
                  <span className="num shrink-0 text-t-text3">
                    {formatTokenCount(seg.tokens)} · {segPct.toFixed(1)}%
                  </span>
                </li>
              );
            })}
            <li className="flex items-center justify-between gap-2 border-t border-t-divider pt-1.5 text-t-text3">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 shrink-0 rounded-full bg-t-line2" />
                <span>剩余可用</span>
              </span>
              <span className="num shrink-0">
                {formatTokenCount(summary.remainingTokens)} · {Math.max(0, 100 - summary.percent).toFixed(1)}%
              </span>
            </li>
          </ul>

          {summary.budgetRatio >= summary.autoCompactRatio && (
            <p className="mt-2 rounded-lg bg-t-bg/70 px-2 py-1.5 text-[11px] text-fin-warning" data-testid="context-usage-threshold-notice">
              历史对话已达可用预算（{formatTokenCount(summary.historyBudget)}）的 {summary.budgetPercent.toFixed(1)}%（触发阈值 {formatTokenCount(summary.autoCompactThreshold)}），系统将自动压缩早期历史，也可手动压缩。
            </p>
          )}
          {summary.truncatedForWindow && (
            <p className="mt-2 rounded-lg border border-t-border bg-t-bg/70 px-2 py-1.5 text-[11px] text-fin-warning" data-testid="context-usage-truncated-notice">
              为保障本轮主研究与预算，模型视野已按上限裁剪{summary.omittedMessages > 0 ? `（省略 ${summary.omittedMessages} 条较早消息）` : ''}；原始对话仍完整保存。
            </p>
          )}

          {onCompact && (
            <div className="mt-2.5 border-t border-t-divider pt-2">
              <button
                type="button"
                data-testid="compact-context-btn"
                disabled={compacting || isChatLoading || !hasCompactableMessages}
                onClick={() => {
                  setOpen(false);
                  onCompact();
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-t-border bg-t-bg/60 px-2.5 py-1.5 text-xs font-medium text-t-text transition-colors hover:bg-t-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {compacting ? <Loader2 size={13} className="animate-spin" /> : <Minimize2 size={13} />}
                <span>{compacting ? '正在压缩上下文…' : '压缩上下文'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
