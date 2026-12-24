import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModelIcon } from './ModelIcon';
import { resolveModelIconUrl } from './modelIconUtils';
import { ContextUsageRing } from '../chat/ContextUsageRing';
import { computeContextSummary, estimateTextTokens, formatTokenCount } from '../chat/contextUsageUtils';
import { parseServerContextUsage } from '../../store/contextUsage';

describe('ModelIcon and ContextUsageRing', () => {
  it('resolves real provider brand icons instead of generic cpu placeholders', () => {
    expect(resolveModelIconUrl(null, 'gpt-6.1-terra', 'system')).toBe('/model-icons/openai.svg');
    expect(resolveModelIconUrl(null, 'qwen3.8-flash', 'system')).toBe('/model-icons/qwen.svg');
    expect(resolveModelIconUrl(null, 'deepseek-v4.1-flash', 'system')).toBe('/model-icons/deepseek.svg');
    expect(resolveModelIconUrl(null, 'claude-sonnet-4', 'anthropic')).toBe('/model-icons/anthropic.svg');
    expect(resolveModelIconUrl(null, 'gemini-2.5-pro', 'google')).toBe('/model-icons/gemini.svg');
    expect(resolveModelIconUrl('/model-icons/stepfun.png', 'step-5-preview', 'stepfun')).toBe('/model-icons/stepfun.png');

    const html = renderToStaticMarkup(<ModelIcon iconUrl={null} model="gpt-6.1-terra" provider="system" />);
    expect(html).toContain('src="/model-icons/openai.svg"');
  });

  it('estimates tokens, formats counts, and parses server context breakdown safely', () => {
    expect(estimateTextTokens('英伟达最新财报分析')).toBeGreaterThan(10);
    expect(formatTokenCount(128000)).toBe('128k');
    expect(formatTokenCount(1048576)).toBe('1.0M');
    expect(parseServerContextUsage({
      context_window: 128000,
      used_tokens: 12000,
      system_tokens: 2000,
      history_tokens: 3000,
      tool_tokens: 5000,
      assistant_tokens: 2000,
      model: 'gpt-6.1-terra',
      provider_prompt_tokens: 11800,
      measurement_source: 'provider_usage',
    })).toEqual({
      context_window: 128000,
      used_tokens: 12000,
      system_tokens: 2000,
      history_tokens: 3000,
      tool_tokens: 5000,
      assistant_tokens: 2000,
      model: 'gpt-6.1-terra',
      provider_prompt_tokens: 11800,
      measurement_source: 'provider_usage',
    });
    expect(parseServerContextUsage({ context_window: 0 })).toBeNull();
  });

  it('computes per-segment context usage, distinguishes provider vs estimated usage, and updates window immediately on model switch', () => {
    const measured = computeContextSummary({
      serverUsage: {
        context_window: 1_000_000,
        used_tokens: 20000,
        system_tokens: 4000,
        history_tokens: 3000,
        tool_tokens: 10000,
        assistant_tokens: 3000,
        model: 'qwen3.8-flash',
        provider_prompt_tokens: 19200,
        measurement_source: 'provider_usage',
      },
      activeModelName: 'qwen3.8-flash',
      modelContextWindow: 1_000_000,
      messages: [{ id: 'm1', content: '分析 NVDA' }],
      draftText: '继续分析估值',
      selectedSkillCount: 1,
      imageAttachmentCount: 1,
      selectionSnippetChars: 200,
    });
    expect(measured.measured).toBe(true);
    expect(measured.sourceLabel).toBe('当前预计占用');
    expect(measured.contextWindow).toBe(1_000_000);
    expect(measured.segments.find((s) => s.key === 'system')?.tokens).toBe(4000);
    expect(measured.segments.find((s) => s.key === 'history')?.tokens).toBe(6000);
    expect(measured.segments.find((s) => s.key === 'tools')?.tokens).toBe(10000);
    expect(measured.segments.find((s) => s.key === 'draft')?.tokens).toBeGreaterThan(1500);
    expect(measured.usedTokens + measured.remainingTokens).toBe(1_000_000);

    // P1-1：空草稿时必须计入 current_input_tokens（2000 + 1000 + 0 + 9000 = 12000），
    // 且历史占用率统一按「历史对话 / historyBudget」计算（1000 / 72000），与后端自动压缩触发阈值一致。
    const withCurrentInput = computeContextSummary({
      serverUsage: {
        context_window: 1_000_000,
        used_tokens: 12000,
        system_tokens: 2000,
        history_tokens: 1000,
        tool_tokens: 0,
        assistant_tokens: 0,
        current_input_tokens: 9000,
        provider_prompt_tokens: 12000,
        history_budget: 72000,
        auto_compact_ratio: 0.75,
        auto_compact_threshold: 54000,
        history_budget_ratio: 1000 / 72000,
        truncated_for_window: true,
        fallback_reason: 'auto_compaction_budget_insufficient',
        omitted_messages: 18,
        measurement_source: 'provider_usage',
      },
      activeModelName: 'qwen3.8-flash',
      modelContextWindow: 1_000_000,
      messages: [{ id: 'm1', content: '分析 AAPL' }],
      draftText: '',
      selectedSkillCount: 0,
      imageAttachmentCount: 0,
      selectionSnippetChars: 0,
    });
    expect(withCurrentInput.usedTokens).toBe(12000);
    expect(withCurrentInput.providerPromptTokens).toBe(12000);
    expect(withCurrentInput.sourceLabel).toBe('当前预计占用');
    expect(withCurrentInput.effectiveInputBudget).toBe(72000);
    expect(withCurrentInput.historyBudget).toBe(72000);
    expect(withCurrentInput.autoCompactRatio).toBe(0.75);
    expect(withCurrentInput.autoCompactThreshold).toBe(54000);
    expect(withCurrentInput.budgetPercent).toBeCloseTo((1000 / 72000) * 100, 2);
    expect(withCurrentInput.truncatedForWindow).toBe(true);
    expect(withCurrentInput.omittedMessages).toBe(18);

    // 切换至 32K 模型后，分母立即改为 32768 且不标为“供应商实测”
    const switched = computeContextSummary({
      serverUsage: {
        context_window: 1_000_000,
        used_tokens: 20000,
        system_tokens: 4000,
        history_tokens: 3000,
        tool_tokens: 10000,
        assistant_tokens: 3000,
        model: 'qwen3.8-flash',
        provider_prompt_tokens: 19200,
        measurement_source: 'provider_usage',
      },
      activeModelName: 'custom-32k-model',
      modelContextWindow: 32768,
      messages: [{ id: 'm1', content: '分析 NVDA' }],
      draftText: '',
      selectedSkillCount: 0,
      imageAttachmentCount: 0,
      selectionSnippetChars: 0,
    });
    expect(switched.modelSwitched).toBe(true);
    expect(switched.measured).toBe(false);
    expect(switched.contextWindow).toBe(32768);
    expect(switched.sourceLabel).toBe('已切模型 · 实时估算');

    // 未获得供应商真实 usage 时，不误标为“供应商实测”
    const estimated = computeContextSummary({
      serverUsage: {
        context_window: 128000,
        used_tokens: 9221,
        system_tokens: 2000,
        history_tokens: 2221,
        tool_tokens: 5000,
        assistant_tokens: 0,
        measurement_source: 'estimated_input',
      },
      activeModelName: 'gpt-6.1-terra',
      modelContextWindow: 128000,
      messages: [{ id: 'm1', content: '分析 NVDA' }],
      draftText: '',
      selectedSkillCount: 0,
      imageAttachmentCount: 0,
      selectionSnippetChars: 0,
    });
    expect(estimated.measured).toBe(false);
    expect(estimated.sourceLabel).toBe('当前预计占用');

    const html = renderToStaticMarkup(
      <ContextUsageRing draftText="继续分析估值" selectedSkillCount={1} imageAttachmentCount={0} selectionSnippetChars={0} />,
    );
    expect(html).toContain('data-testid="context-usage-ring"');
    expect(html).toContain('上下文占用');
    expect(html).toContain('<svg');
  });
});
