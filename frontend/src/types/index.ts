export type Role = 'user' | 'assistant' | 'system';

import type { ChatContext } from '../api/contracts';
import type { ResearchBlock, ResearchPriceLevel } from './runtime';
import type { ServerContextUsage } from '../store/contextUsage';

export type Intent = 'chat' | 'report' | 'alert' | 'followup' | 'clarify' | 'any';
export type TraceViewMode = 'user' | 'expert' | 'dev';

// 图表类型
export type ChartType = 'line' | 'candlestick' | 'pie' | 'bar' | 'tree' | 'area' | 'scatter' | 'heatmap';

export interface ThinkingStep {
  stage: string;
  message?: string;
  result?: any;
  timestamp: string;
  eventType?: RawEventType;
  runId?: string;
  sessionId?: string;
}

// Evidence item for citations/sources
export interface EvidenceItem {
  source_id?: string;
  as_of?: string;
  published_date?: string;
  title?: string;
  source?: string;
  source_name?: string;
  url?: string;
  snippet?: string;
  confidence?: number;
  kind?: string;
  currency?: string;
  unit?: string;
  period?: string;
  price_basis?: string;
  dividends_included?: boolean;
  limitations?: string[];
  metadata?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

export type ResearchStance = 'bull' | 'bear' | 'neutral' | 'risk' | 'unknown';

export interface SourceRef {
  source_id: string;
  title?: string;
  url?: string | null;
  source?: string;
  published_date?: string | null;
  as_of?: string | null;
  reliability?: number;
  confidence?: number;
  freshness_hours?: number | null;
  layer?: 'memory' | 'ws' | 'kb' | string | null;
  collection?: string | null;
  [key: string]: unknown;
}

export interface ResearchClaim {
  claim_id: string;
  claim: string;
  stance?: ResearchStance;
  evidence_ids?: string[];
  confidence?: number;
  agent_name?: string | null;
  task_ids?: string[];
  limitations?: string[];
  [key: string]: unknown;
}

export interface EvidenceLedger {
  ledger_id: string;
  query?: string;
  subject?: string | Record<string, unknown>;
  claims?: ResearchClaim[];
  sources?: SourceRef[];
  uncertainties?: string[];
  contradictions?: Array<Record<string, unknown>>;
  coverage_targets?: Array<string | Record<string, unknown>>;
  created_at?: string;
  [key: string]: unknown;
}

export interface InstitutionalHoldingRow {
  issuer_name?: string;
  ticker?: string;
  cusip?: string;
  value_usd_thousands?: number | null;
  shares?: number | null;
  share_type?: string | null;
  investment_discretion?: string | null;
  voting_authority?: {
    sole?: number | null;
    shared?: number | null;
    none?: number | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface Form4TransactionRow {
  owner_name?: string;
  reporting_owner_name?: string;
  security_title?: string;
  security_type?: string;
  transaction_date?: string;
  filing_date?: string;
  transaction_code?: string;
  acquired_disposed?: string;
  shares?: number | null;
  price_per_share?: number | null;
  direct_or_indirect_ownership?: string;
  post_transaction_shares?: number | null;
  interpretation_note?: string;
  [key: string]: unknown;
}

export interface HoldingsInsight {
  source?: string;
  ticker?: string;
  holder_name?: string;
  holder_cik?: string;
  cik?: string;
  quarter?: string;
  supported_market?: string;
  market?: string;
  regulatory_notes?: {
    form_13f_due?: string;
    form_4_due?: string;
    [key: string]: unknown;
  };
  holdings?: InstitutionalHoldingRow[];
  transactions?: Form4TransactionRow[];
  portfolio_tickers?: string[];
  overlap_tickers?: string[];
  portfolio_only_tickers?: string[];
  institution_only_tickers?: string[];
  overlap_count?: number;
  error?: string | null;
  [key: string]: unknown;
}

export interface QueryCoverage {
  coverage_rate?: number;
  answered_targets?: Array<string | Record<string, unknown>>;
  unanswered_targets?: Array<string | Record<string, unknown>>;
  targets?: Array<string | Record<string, unknown>>;
  notes?: string[];
  [key: string]: unknown;
}

export interface ChatRequestSnapshot {
  reviewRevision?: import('./runtime').ReviewRevisionRequest;
  query: string;
  outputMode: 'chat' | 'investment_report';
  resumeFromRunId?: string;
  hasTransientImages?: boolean;
  skillIds?: string[];
  context?: ChatContext;
  history: Array<{ role: string; content: string }>;
}

export interface CompactionFactRef {
  run_id?: string;
  source_id?: string;
  data_ref?: string;
}

export interface CompactionConfirmedFact {
  fact_id?: string;
  fact: string;
  subject?: string;
  ticker?: string;
  metric?: string;
  value?: number;
  period?: string;
  period_end?: string;
  currency?: string;
  unit?: string;
  as_of?: string;
  reporting_basis?: string;
  data_ref?: string;
  source_refs?: CompactionFactRef[];
}

export interface CompactionSummaryPayload {
  user_constraints: string[];
  confirmed_facts: CompactionConfirmedFact[];
  open_questions: string[];
}

export interface CompactionCheckpoint {
  version: number;
  covered_through_message_id: string;
  covered_message_count: number;
  tokens_before: number;
  tokens_after: number;
  saved_tokens?: number;
  trigger?: 'auto' | 'manual';
  focus?: string;
  created_at?: string;
  summary: CompactionSummaryPayload;
}

export interface Message {
  tickers?: string[];
  followups?: string[];
  researchRef?: import('./chatHandoff').ResearchReference;
  reviewRevision?: import('./runtime').ReviewRevisionRequest;
  priceLevels?: ResearchPriceLevel[];
  blocks?: ResearchBlock[];
  runStatus?: string;
  answerStatus?: string;
  missingSources?: boolean;
  hasTransientImages?: boolean;
  contextUsage?: ServerContextUsage;
  compactionCheckpoint?: CompactionCheckpoint;
  runId?: string;
  replyTo?: string;
  requestSnapshot?: ChatRequestSnapshot;
  id: string;
  role: Role;
  content: string;
  timestamp: number;
  intent?: Intent;
  relatedTicker?: string;
  isLoading?: boolean;
  thinking?: ThinkingStep[];  // 思考过程
  responseTime?: number;  // 响应时间（秒）
  error?: string;  // 错误信息
  canRetry?: boolean;  // 是否可以重试
  data_origin?: string;
  as_of?: string | null;
  fallback_used?: boolean;
  tried_sources?: string[];
  report?: ReportIR;  // Phase 2: 深度研报数据
  evidence_pool?: EvidenceItem[];  // Evidence/citations pool
  serverPayloadPending?: boolean;  // 本地仅存轻量正文，刷新后从服务端回填图表/SVG/研报等重字段
}

export interface KlineData {
  time: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume?: number;
}

export interface ChatResponse {
  success: boolean;
  response: string;
  intent: Intent;
  current_focus?: string | null;
  response_time_ms: number;
  thinking_elapsed_seconds?: number;
  session_id: string;
  thinking?: ThinkingStep[];  // 思考过程
  data?: any;
  report?: ReportIR; // Phase 2: 深度研报数据
}

// Phase 2: Report IR Types - Updated
export type Sentiment = 'bullish' | 'bearish' | 'neutral' | 'unknown';

export interface ReportContent {
  type: 'text' | 'chart' | 'table' | 'image';
  content: any; // string for text, object for chart/table
  citation_refs?: string[];
  metadata?: Record<string, any>;
}

export interface ReportSection {
  title: string;
  order: number;
  contents: ReportContent[];
  confidence?: number | null;
  agent_name?: string;
  data_sources?: string[];
  subsections?: ReportSection[];
  is_collapsible?: boolean;
  default_collapsed?: boolean;
}

export interface Citation {
  source_id: string;
  title: string;
  url: string;
  snippet: string;
  published_date?: string;
  confidence?: number | null; // 内部来源评分，不能解释为已校准概率
  freshness_hours?: number;   // 新鲜度（小时）
}

export interface CoreViewpoint {
  agent_name: string;
  title: string;
  headline: string;
  detail: string;
  confidence: number | null;
  data_sources: string[];
  evidence_count: number;
  status: string;
}

export interface ReportQualityReason {
  code: string;
  severity: 'warn' | 'block';
  metric: string;
  actual?: unknown;
  threshold?: unknown;
  message: string;
}

export interface ReportQuality {
  schema_version?: string;
  state: 'pass' | 'warn' | 'block';
  reasons: ReportQualityReason[];
  metrics?: Record<string, unknown>;
  thresholds?: Record<string, unknown>;
  details?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
  evaluated_at?: string;
  answer_status?: 'answered' | 'partial' | 'unavailable' | 'blocked' | 'clarification_required';
  content_status?: 'answered' | 'partial' | 'unavailable' | 'blocked' | 'clarification_required';
  content_contract_version?: string;
  has_supported_content?: boolean;
  publishable?: boolean;
  conclusion_status?: 'supported' | 'unavailable';
  confidence_status?: 'uncalibrated';
  missing_requirements?: Array<string | Record<string, unknown>>;
}

export interface ReportIR {
  report_id: string;
  ticker: string;
  company_name: string;
  title: string;
  summary: string;
  sentiment: Sentiment;
  confidence_score: number | null;
  generated_at: string;
  // Forum 整合的完整报告文本（≥2000字）
  synthesis_report?: string;
  // Per-agent structured viewpoints (deterministic, zero-LLM)
  core_viewpoints?: CoreViewpoint[];
  sections: ReportSection[];
  citations: Citation[];
  risks?: string[];
  recommendation?: string;
  tags?: string[];
  report_quality?: ReportQuality;
  report_hints?: {
    is_compare?: boolean;
    has_conflict?: boolean;
    compare_basis?: string[];
    conflict_agents?: string[];
    query_coverage?: QueryCoverage;
  };
  evidence_ledger?: EvidenceLedger;
  holdings_insight?: HoldingsInsight;
  query_coverage?: QueryCoverage;
  artifacts?: {
    evidence_ledger?: EvidenceLedger;
    holdings_insight?: HoldingsInsight;
    holdings?: HoldingsInsight;
    query_coverage?: QueryCoverage;
    [key: string]: unknown;
  };
  // Phase 2 扩展字段
  meta?: {
    agent_traces?: Record<string, any>;
    data_context?: Record<string, any>;
    [key: string]: any;
  };
  agent_status?: Record<string, {
    status: string;
    confidence?: number;
    error?: string;
    skipped_reason?: string;
    fallback_reason?: string;
    retryable?: boolean;
    error_stage?: string;
    duration_ms?: number;
    escalation_not_needed?: boolean;
    evidence_quality?: {
      overall_score?: number;
      source_diversity?: number;
      has_conflicts?: boolean;
      [key: string]: any;
    };
    data_sources?: string[];
  }>;
  conflict_disclosure?: string;
  // P2-1 护城河前置：幻觉洗涤（事实核查）结果，由 FactCheckCard 消费
  fact_check?: {
    verifier_claims: Array<{ claim: string; reason: string }>;
    redaction_count: number;
    verified_at?: string;
    enabled?: boolean;
    checked?: boolean;
  };
  agent_diagnostics?: Record<string, {
    status?: string;
    fallback_reason?: string | null;
    retryable?: boolean;
    error_stage?: string | null;
    confidence?: number;
    has_conflicts?: boolean;
    conflict_flags?: string[];
  }>;
}

export type MarketDataQuality = 'trusted' | 'degraded';

export interface MarketDataEnvelope<T> {
  status?: 'ok' | 'empty' | 'missing' | 'error' | 'degraded';
  observed_at?: string;
  currency?: string | null;
  data_kind?: 'daily_close' | 'intraday_snapshot' | 'unknown';
  data: T;
  capability: 'quote' | 'kline' | 'news' | 'financial';
  provider: string | null;
  source: string | null;
  as_of: string | null;
  freshness_seconds: number | null;
  quality: MarketDataQuality;
  degraded: boolean;
  error_code: string | null;
  error?: string;
  attempted_providers: string[];
  provider_failures?: string[];
  cached: boolean;
}

export interface MarketDataResponse<T> {
  ticker: string;
  data: MarketDataEnvelope<T>;
  cached?: boolean;
  error?: string | null;
}

export interface QuoteData {
  currency?: string | null;
  data_kind?: 'daily_close' | 'intraday_snapshot' | 'unknown';
  source_timestamp?: string | null;
  price: number;
  change: number | null;
  change_percent: number | null;
}

export interface KlineResponse extends MarketDataResponse<KlineData[]> {
  ticker: string;
  data: MarketDataEnvelope<KlineData[]> & {
    kline_data?: KlineData[];
    period?: string;
    interval?: string;
  };
  cached?: boolean;
}

// Agent Log Types - 用于实时日志面板
export type AgentLogLevel = 'info' | 'debug' | 'warn' | 'error' | 'success';

export type AgentLogSource =
  | 'supervisor'
  | 'router'
  | 'gate'
  | 'planner'
  | 'news_agent'
  | 'price_agent'
  | 'fundamental_agent'
  | 'technical_agent'
  | 'macro_agent'
  | 'deep_search_agent'
  | 'forum'
  | 'system';

export interface AgentLogEntry {
  id: string;
  timestamp: string;
  source: AgentLogSource;
  level: AgentLogLevel;
  message: string;
  details?: Record<string, any>;  // JSON 格式的详细数据
  duration_ms?: number;           // 执行耗时
  tool_name?: string;             // 使用的工具名称
  tool_input?: any;               // 工具输入
  tool_output?: any;              // 工具输出
}

export interface AgentStatus {
  source: AgentLogSource;
  status: 'idle' | 'running' | 'success' | 'error' | 'waiting';
  startTime?: string;
  endTime?: string;
  lastMessage?: string;
  progress?: number;  // 0-100
}

// Raw SSE Event - 开发者控制台原始事件
// 包含所有 TraceEmitter 发射的事件类型
export type RawEventType =
  // Token 流式输出
  | 'token'
  // 思考步骤
  | 'thinking'
  // 工具调用
  | 'tool_start'
  | 'tool_end'
  | 'tool_call'
  // LLM 调用
  | 'llm_call'
  | 'llm_start'
  | 'llm_end'
  // 缓存操作
  | 'cache_hit'
  | 'cache_miss'
  | 'cache_set'
  // 数据源和 API
  | 'data_source'
  | 'api_call'
  // Agent 执行
  | 'agent_start'
  | 'agent_done'
  | 'agent_step'
  | 'agent_error'
  // Executor completion stage
  | 'step_done'
  // Executor step lifecycle (agent/tool dispatch)
  | 'step_start'
  | 'step_error'
  // Planner output
  | 'plan_ready'
  // Pipeline stage events
  | 'pipeline_stage'
  // User-visible structured trace events
  | 'trace'
  | 'quality_blocked'
  // Structured decision summaries
  | 'decision_note'
  // Supervisor 执行
  | 'supervisor_start'
  | 'supervisor_done'
  // Forum 综合
  | 'forum_start'
  | 'forum_done'
  // 系统事件
  | 'system'
  // 完成和错误
  | 'done'
  | 'error'
  // 未知类型兜底
  | 'any';

export interface RawSSEEvent {
  id: string;                    // 唯一标识
  timestamp: string;             // ISO 时间戳
  eventType: RawEventType;       // 事件类型
  rawData: string;               // 原始 JSON 字符串
  parsedData: any;               // 解析后的数据对象
  size: number;                  // 数据大小（字节）
  sessionId?: string;            // 会话 ID
  runId?: string;                // 执行 run ID
}
