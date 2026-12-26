// 确保 types/index.ts 文件定义了这些接口
// 如果没有，请将 type 导入行注释掉，使用 any 暂时代替
import type { RawSSEEvent, ReportIR, ThinkingStep } from '../types/index';
import type { RuntimeEvent, ChatImageInput, ReviewRevisionRequest } from '../types/runtime';
import type { SelectionItem } from '../types/dashboard';
import type { DashboardResearchContext } from '../types/chatHandoff';

/**
 * Chat Context - 临时上下文（不入库，仅本次请求生效）
 */
export interface ChatContext {
  active_symbol?: string;
  view?: string;
  source_view?: 'dashboard' | 'command_palette' | 'research';
  research_ref?: DashboardResearchContext['reference'];
  source_tab?: string;
  selection?: SelectionItem;
  selections?: SelectionItem[];
  selected_metric?: DashboardResearchContext['selectedMetric'];
  time_range?: DashboardResearchContext['timeRange'];
  data_refs?: string[];
  show_provider_reasoning?: boolean;
}

export interface ChatOptions {
  output_mode?: 'chat' | 'brief' | 'investment_report';
  strict_selection?: boolean;
  locale?: string;
  trace_raw_override?: 'on' | 'off' | 'inherit';
}

export interface SendMessageBody {
  review_revision?: ReviewRevisionRequest;
  skill_ids?: string[];
  images?: ChatImageInput[];
  show_provider_reasoning?: boolean;
  resume_from_run_id?: string;
  query: string;
  run_id?: string;
  client_user_message_id?: string;
  client_assistant_message_id?: string;
  history?: Array<{ role: string; content: string }>;
  context?: ChatContext;
  options?: ChatOptions;
  session_id?: string;
}

export interface ReportIndexItem {
  report_id: string;
  session_id: string;
  ticker?: string;
  analysis_depth?: 'quick' | 'report' | 'deep_research' | string;
  source_trigger?: string;
  title?: string;
  summary?: string;
  generated_at?: string;
  confidence_score?: number | null;
  tags?: string[];
  source_type?: string;
  quality_state?: 'pass' | 'warn' | 'block';
  publishable?: boolean;
  quality_reasons?: Array<{
    code: string;
    severity: 'warn' | 'block';
    metric: string;
    actual?: unknown;
    threshold?: unknown;
    message: string;
  }>;
  created_at?: string;
  updated_at?: string;
}

/**
 * Execute request — POST /api/execute
 */
export interface ExecuteRequest {
  skill_ids?: string[];
  images?: ChatImageInput[];
  show_provider_reasoning?: boolean;
  resume_from_run_id?: string;
  query: string;
  client_user_message_id?: string;
  client_assistant_message_id?: string;
  tickers?: string[];
  output_mode?: string;
  analysis_depth?: 'quick' | 'report' | 'deep_research';
  budget?: number;
  source?: string;
  session_id?: string;
  run_id?: string;
}

export interface ExecuteAgentOptions {
  traceRawEnabled?: boolean;
  signal?: AbortSignal;
  endpoint?: string;
}

export interface ExecutionRunRecord {
  run_id: string;
  session_id: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'persistence_failed';
  user_message_id: string;
  assistant_message_id: string;
  created_at?: number;
  updated_at?: number;
  completed_at?: number;
  result: Record<string, any> | null;
}

/**
 * SSE event callbacks shared between sendMessageStream & executeAgent.
 */
export interface SSECallbacks {
  onRuntimeEvent?: (event: RuntimeEvent) => void;
  onToken?: (token: string) => void;
  onToolStart?: (name: string) => void;
  onToolEnd?: () => void;
  onDone?: (report?: ReportIR, thinking?: ThinkingStep[], meta?: any) => void;
  onError?: (error: string, meta?: Record<string, unknown>) => void;
  onThinking?: (step: any) => void;
  onRawEvent?: (event: RawSSEEvent) => void;
}

export type {
  ChatResponse,
  KlineResponse,
  MarketDataResponse,
  QuoteData,
  RawSSEEvent,
  RawEventType,
  ReportIR,
  ThinkingStep,
} from '../types/index';
export type { SelectionItem } from '../types/dashboard';
