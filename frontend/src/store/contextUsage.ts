import { create } from 'zustand';

export interface ServerContextUsage {
  context_window: number;
  used_tokens: number;
  system_tokens: number;
  history_tokens: number;
  tool_tokens: number;
  assistant_tokens: number;
  current_input_tokens?: number;
  estimated_input_tokens?: number;
  provider_prompt_tokens?: number | null;
  provider_completion_tokens?: number | null;
  max_output?: number | null;
  effective_input_budget?: number | null;
  history_budget?: number | null;
  auto_compact_ratio?: number | null;
  auto_compact_threshold?: number | null;
  history_budget_ratio?: number | null;
  truncated_for_window?: boolean;
  fallback_reason?: string | null;
  omitted_messages?: number;
  model?: string | null;
  effort?: string | null;
  run_id?: string | null;
  session_id?: string | null;
  measurement_source?: 'provider_usage' | 'estimated_input' | string;
  compacted_in_run?: boolean;
}

interface ContextUsageState {
  bySession: Record<string, ServerContextUsage>;
  setSessionUsage: (sessionId: string, usage: ServerContextUsage) => void;
  clearSessionUsage: (sessionId: string) => void;
}

export function parseServerContextUsage(raw: unknown): ServerContextUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const num = (key: string) => (
    typeof record[key] === 'number' && Number.isFinite(record[key]) && record[key] >= 0
      ? record[key]
      : null
  );
  const str = (key: string) => (
    typeof record[key] === 'string' && record[key].trim() ? record[key].trim() : null
  );
  const context_window = num('context_window');
  const system_tokens = num('system_tokens');
  const history_tokens = num('history_tokens');
  const tool_tokens = num('tool_tokens');
  const assistant_tokens = num('assistant_tokens') ?? 0;
  const current_input_tokens = num('current_input_tokens');
  const estimated_input_tokens = num('estimated_input_tokens');
  const used_tokens = num('used_tokens') ?? estimated_input_tokens;
  if (
    context_window === null || context_window <= 0
    || used_tokens === null || system_tokens === null
    || history_tokens === null || tool_tokens === null
  ) {
    return null;
  }
  const provider_prompt_tokens = num('provider_prompt_tokens');
  const provider_completion_tokens = num('provider_completion_tokens');
  const max_output = num('max_output');
  const effective_input_budget = num('effective_input_budget');
  const history_budget = num('history_budget');
  const auto_compact_ratio = num('auto_compact_ratio');
  const auto_compact_threshold = num('auto_compact_threshold');
  const history_budget_ratio = num('history_budget_ratio');
  const omitted_messages = num('omitted_messages');
  return {
    context_window,
    used_tokens,
    system_tokens,
    history_tokens,
    tool_tokens,
    assistant_tokens,
    ...(current_input_tokens !== null ? { current_input_tokens } : {}),
    ...(estimated_input_tokens !== null ? { estimated_input_tokens } : {}),
    ...(provider_prompt_tokens !== null ? { provider_prompt_tokens } : {}),
    ...(provider_completion_tokens !== null ? { provider_completion_tokens } : {}),
    ...(max_output !== null ? { max_output } : {}),
    ...(effective_input_budget !== null ? { effective_input_budget } : {}),
    ...(history_budget !== null ? { history_budget } : {}),
    ...(auto_compact_ratio !== null ? { auto_compact_ratio } : {}),
    ...(auto_compact_threshold !== null ? { auto_compact_threshold } : {}),
    ...(history_budget_ratio !== null ? { history_budget_ratio } : {}),
    ...(typeof record.truncated_for_window === 'boolean' ? { truncated_for_window: record.truncated_for_window } : {}),
    ...(str('fallback_reason') ? { fallback_reason: str('fallback_reason') } : {}),
    ...(omitted_messages !== null ? { omitted_messages } : {}),
    ...(str('model') ? { model: str('model') } : {}),
    ...(str('effort') ? { effort: str('effort') } : {}),
    ...(str('run_id') ? { run_id: str('run_id') } : {}),
    ...(str('session_id') ? { session_id: str('session_id') } : {}),
    ...(str('measurement_source') ? { measurement_source: str('measurement_source')! } : {}),
    ...(typeof record.compacted_in_run === 'boolean' ? { compacted_in_run: record.compacted_in_run } : {}),
  };
}

export const useContextUsageStore = create<ContextUsageState>((set) => ({
  bySession: {},
  setSessionUsage: (sessionId, usage) => set((state) => ({
    bySession: { ...state.bySession, [sessionId]: usage },
  })),
  clearSessionUsage: (sessionId) => set((state) => {
    const next = { ...state.bySession };
    delete next[sessionId];
    return { bySession: next };
  }),
}));
