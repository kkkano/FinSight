import type { ServerContextUsage } from '../../store/contextUsage';

const BASELINE_SYSTEM_TOKENS = 2200;
const SKILL_TOKENS_ESTIMATE = 380;
const IMAGE_TOKENS_ESTIMATE = 1200;
const DEFAULT_CONTEXT_WINDOW = 32768;
const DEFAULT_RUN_BUDGET_LIMIT = 160_000;

export function estimateTextTokens(text: string | undefined | null): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x2e7f) cjk += 1;
  }
  const ascii = text.length - cjk;
  return Math.ceil(cjk * 1.5 + ascii * 0.28);
}

export function formatTokenCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(count));
}

export interface ContextSegment {
  key: 'system' | 'history' | 'tools' | 'draft';
  label: string;
  tokens: number;
  color: string;
}

export interface ContextSummaryInput {
  serverUsage?: ServerContextUsage;
  activeModelName?: string | null;
  modelContextWindow?: number | null;
  modelMaxOutput?: number | null;
  messages: Array<{ id?: string; content?: string; thinking?: Array<{ message?: string }>; evidence_pool?: unknown[] }>;
  draftText: string;
  selectedSkillCount: number;
  imageAttachmentCount: number;
  selectionSnippetChars: number;
}

export function computeContextSummary({
  serverUsage,
  activeModelName,
  modelContextWindow,
  modelMaxOutput,
  messages,
  draftText,
  selectedSkillCount,
  imageAttachmentCount,
  selectionSnippetChars,
}: ContextSummaryInput) {
  const normalizedActiveModel = activeModelName?.trim() || '';
  const normalizedUsageModel = serverUsage?.model?.trim() || '';
  const modelSwitched = Boolean(
    serverUsage
    && ((normalizedActiveModel && normalizedUsageModel && normalizedActiveModel !== normalizedUsageModel)
      || (modelContextWindow && serverUsage.context_window && modelContextWindow !== serverUsage.context_window)),
  );
  // 切模型后立即以当前选中模型的窗口为准，绝不沿用上一模型的旧窗口。
  const contextWindow = modelContextWindow || serverUsage?.context_window || DEFAULT_CONTEXT_WINDOW;
  const maxOutput = modelMaxOutput ?? serverUsage?.max_output ?? null;
  const draftTokens = estimateTextTokens(draftText)
    + selectedSkillCount * SKILL_TOKENS_ESTIMATE
    + imageAttachmentCount * IMAGE_TOKENS_ESTIMATE
    + Math.ceil(selectionSnippetChars * 0.6);

  let systemTokens = BASELINE_SYSTEM_TOKENS;
  let historyTokens = 0;
  let toolTokens = 0;
  let currentInputDisplayTokens = draftTokens;
  let measured = false;
  let measurementSource: 'provider_usage' | 'estimated_input' | 'model_switched' | 'live_estimate' = 'live_estimate';
  let providerPromptTokens: number | null = null;
  let providerCompletionTokens: number | null = null;

  const conversationMessages = messages.filter((msg) => msg.id !== 'welcome');
  if (serverUsage && conversationMessages.length > 0) {
    systemTokens = serverUsage.system_tokens;
    const priorInputTokens = serverUsage.current_input_tokens ?? 0;
    if (draftTokens > 0) {
      historyTokens = serverUsage.history_tokens + serverUsage.assistant_tokens + priorInputTokens;
      currentInputDisplayTokens = draftTokens;
    } else {
      historyTokens = serverUsage.history_tokens + serverUsage.assistant_tokens;
      currentInputDisplayTokens = priorInputTokens;
    }
    toolTokens = serverUsage.tool_tokens;
    if (!modelSwitched) {
      measured = serverUsage.measurement_source === 'provider_usage' && Boolean(serverUsage.provider_prompt_tokens);
      measurementSource = measured ? 'provider_usage' : 'estimated_input';
      providerPromptTokens = serverUsage.provider_prompt_tokens ?? null;
      providerCompletionTokens = serverUsage.provider_completion_tokens ?? null;
    } else {
      measurementSource = 'model_switched';
    }
  } else {
    for (const msg of conversationMessages) {
      historyTokens += estimateTextTokens(msg.content);
      if (Array.isArray(msg.thinking)) {
        for (const step of msg.thinking) {
          toolTokens += estimateTextTokens(step.message) + 40;
        }
      }
      if (Array.isArray(msg.evidence_pool)) {
        toolTokens += msg.evidence_pool.length * 140;
      }
    }
  }

  const fallbackMaxOut = maxOutput ?? Math.min(16_384, Math.floor(contextWindow * 0.25));
  const windowAvailable = Math.max(2048, contextWindow - fallbackMaxOut - systemTokens - currentInputDisplayTokens);
  const budgetCap = Math.max(2048, Math.floor(DEFAULT_RUN_BUDGET_LIMIT * 0.45));
  const computedBudget = Math.min(windowAvailable, budgetCap);
  const serverBudget = serverUsage?.history_budget ?? serverUsage?.effective_input_budget;
  const effectiveInputBudget = !modelSwitched && typeof serverBudget === 'number' && serverBudget > 0
    ? serverBudget
    : computedBudget;
  const historyBudget = effectiveInputBudget;
  const autoCompactRatio = !modelSwitched && typeof serverUsage?.auto_compact_ratio === 'number' && serverUsage.auto_compact_ratio > 0
    ? serverUsage.auto_compact_ratio
    : 0.75;
  const autoCompactThreshold = !modelSwitched && typeof serverUsage?.auto_compact_threshold === 'number' && serverUsage.auto_compact_threshold > 0
    ? serverUsage.auto_compact_threshold
    : Math.floor(historyBudget * autoCompactRatio);

  const segments: ContextSegment[] = [
    { key: 'system', label: '系统指令与工具定义', tokens: systemTokens, color: '#6366f1' },
    { key: 'history', label: '历史对话', tokens: historyTokens, color: '#10b981' },
    { key: 'tools', label: '工具资料与研究过程', tokens: toolTokens, color: '#f59e0b' },
    { key: 'draft', label: '当前输入与附件', tokens: currentInputDisplayTokens, color: '#3b82f6' },
  ];
  const usedTokens = segments.reduce((sum, item) => sum + item.tokens, 0);
  const ratio = Math.min(1, usedTokens / Math.max(1, contextWindow));
  const percent = Math.min(100, ratio * 100);
  // 与后端自动压缩统一按「历史对话占可用历史预算比例」衡量，避免总输入与历史占用的百分比分裂。
  const serverHistoryRatio = !modelSwitched && draftTokens === 0 && typeof serverUsage?.history_budget_ratio === 'number'
    ? serverUsage.history_budget_ratio
    : null;
  const budgetRatio = serverHistoryRatio !== null
    ? Math.min(1, Math.max(0, serverHistoryRatio))
    : Math.min(1, historyTokens / Math.max(1, historyBudget));
  const budgetPercent = Math.min(100, budgetRatio * 100);
  const remainingTokens = Math.max(0, contextWindow - usedTokens);
  const truncatedForWindow = !modelSwitched && serverUsage?.truncated_for_window === true;
  const fallbackReason = truncatedForWindow ? (serverUsage?.fallback_reason ?? null) : null;
  const omittedMessages = truncatedForWindow ? (serverUsage?.omitted_messages ?? 0) : 0;

  const sourceLabel = measurementSource === 'model_switched'
    ? '已切模型 · 实时估算'
    : serverUsage && conversationMessages.length > 0
      ? '当前预计占用'
      : '实时估算';

  return {
    contextWindow,
    maxOutput,
    effectiveInputBudget,
    historyBudget,
    autoCompactRatio,
    autoCompactThreshold,
    budgetRatio,
    budgetPercent,
    usedTokens,
    remainingTokens,
    ratio,
    percent,
    segments,
    measured,
    modelSwitched,
    measurementSource,
    sourceLabel,
    providerPromptTokens,
    providerCompletionTokens,
    truncatedForWindow,
    fallbackReason,
    omittedMessages,
  };
}

export function computeArcSegments(
  segments: ContextSegment[],
  contextWindow: number,
  circumference: number,
): Array<ContextSegment & { dashLength: number; offset: number }> {
  const safeWindow = Math.max(1, contextWindow);
  return segments
    .filter((seg) => seg.tokens > 0)
    .reduce<{ cumulative: number; items: Array<ContextSegment & { dashLength: number; offset: number }> }>(
      (acc, seg) => {
        const fraction = Math.min(1 - acc.cumulative, seg.tokens / safeWindow);
        const dashLength = Math.max(0, fraction * circumference);
        const offset = -acc.cumulative * circumference;
        return {
          cumulative: acc.cumulative + fraction,
          items: [...acc.items, { ...seg, dashLength, offset }],
        };
      },
      { cumulative: 0, items: [] },
    ).items;
}
