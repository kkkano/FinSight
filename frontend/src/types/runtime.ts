/** 当前轮图片输入，禁止写入普通Message或requestSnapshot。 */
export interface ChatImageInput {
  data_url: string;
  name?: string;
}

export interface ResearchSkill {
  id: string;
  name: string;
  description: string;
  category: string;
}

/** 服务端研究运行事件；身份必须来自当前请求。 */
export interface RuntimeEvent {
  schema_version?: string | number;
  type: string;
  run_id?: string;
  session_id?: string;
  message_id?: string;
  agent_id?: string;
  attempt_id?: string;
  stream_epoch?: string;
  event_id?: string;
  seq?: number;
  timestamp?: string;
  content_phase?: 'progress' | 'answer';
  payload: Record<string, unknown>;
}

export type ToolUiStatus = 'running' | 'error' | 'empty' | 'partial' | 'fallback' | 'done';

/** 面向用户的有界活动详情；输入与结果在服务端脱敏后发送。 */
export interface RuntimeActivityDetails {
  display?: {
    target: string; result: string; title?: string;
    kind?: 'quote' | 'series' | 'table' | 'news' | 'document' | 'computation' | 'chart' | 'visual' | 'control';
    status?: 'ok' | 'empty' | 'error';
    ui_status?: ToolUiStatus;
    fallback_used?: boolean;
    degraded_quality?: boolean;
    partial?: boolean;
    missing_sources?: string[];
    provider?: string | null;
    recovery_links?: Array<{ title: string; url: string }>;
    key_facts?: Array<{ label: string; value: unknown }>;
  };
  inputs?: unknown;
  output_preview?: unknown;
  sources?: unknown;
  source_refs?: unknown;
  data_refs?: unknown;
  evidence_refs?: unknown;
  reason?: string;
  error_code?: string;
  recovery_action?: string;
  limitations?: unknown;
  role?: string;
  task?: string;
}

export interface ResearchPriceLevel {
  price: number;
  label: string;
  source_block_id: string;
  ticker?: string;
}

interface ResearchBlockPosition {
  seq?: number;
  agent_id?: string;
  agent_label?: string;
}

export interface ResearchArtifact {
  artifact_id: string;
  kind: 'chart' | 'table' | 'image' | 'svg';
  title: string;
  dataset_refs?: string[];
  source_refs?: string[];
  spec?: {
    chart_type?: string;
    x?: string;
    y?: string;
    series?: Array<{
      field: string;
      name?: string;
      unit?: string;
      role?: 'primary' | 'indicator' | 'comparison' | 'benchmark' | 'reference';
    }>;
    scale?: 'linear' | 'log';
    default_range?: '1mo' | '3mo' | '6mo' | '1y' | 'all';
    available_ranges?:
      | string[]
      | { covered_ranges?: string[]; extendable_ranges?: string[] };
    renderer?: 'auto' | 'svg' | 'canvas';
    annotations?: Array<{ label?: string; start?: string | number; end?: string | number; value?: number }>;
  };
  data?: {
    rows?: Array<Record<string, unknown>>;
    panels?: Array<{ title: string; rows: Array<Record<string, unknown>>; chart_type?: string; baseline_included?: boolean; periods?: number }>;
    svg?: string;
    alt?: string;
    caption?: string;
    view_box?: string;
    node_count?: number;
    svg_bytes?: number;
  };
  metadata?: Record<string, unknown>;
  method?: Record<string, unknown>;
  limitations?: string[];
}

export interface ResearchAction {
  action_id: string;
  action: 'watchlist.add' | 'watchlist.remove';
  ticker: string;
  payload_hash: string;
  status: 'proposed' | 'completed' | 'cancelled' | 'expired';
  expires_at?: string;
}

export interface ReviewFinding {
  quote: string;
  issue: string;
  evidence: string;
  suggestion: string;
}

export interface ReviewCoverage {
  requirement: string;
  met: boolean;
}

export interface ResearchReview {
  status: 'running' | 'completed' | 'unavailable';
  review_id: string;
  verdict?: 'pass' | 'revise' | 'insufficient';
  findings?: ReviewFinding[];
  coverage?: ReviewCoverage[];
  error_code?: string;
  supersedes_review_id?: string | null;
  answer_sha256?: string;
}

export interface ReviewRevisionRequest {
  source_message_id: string;
  source_run_id: string;
  review_id: string;
  answer: string;
  findings: ReviewFinding[];
  coverage: ReviewCoverage[];
}

export interface ResearchPlanStep {
  title: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface AnswerBlockMetadata {
  turn_id?: string;
  content_phase?: 'progress' | 'answer';
  finish_reason?: string;
  completion_status?: 'complete' | 'partial' | 'tool_pending' | 'incomplete';
  revision_id?: string;
  revision_of?: string[];
  review_id?: string;
}

export type ResearchAnswerBlock = ResearchBlockPosition & AnswerBlockMetadata & (
  | { id: string; kind: 'text'; content: string; revision: number; continuation?: boolean }
  | { id: string; kind: 'artifact'; artifact: ResearchArtifact; revision: number });

export type ResearchBlock = ResearchBlockPosition & (
  | ResearchAnswerBlock
  | { id: string; kind: 'reasoning'; content: string; provider?: string; revision: number;
      reasoning_kind?: string; truncated?: boolean; duration_ms?: number }
  | { id: string; kind: 'action'; action: ResearchAction; revision: number }
  | { id: 'research-plan'; kind: 'plan'; steps: ResearchPlanStep[]; revision: number }
  | { id: string; kind: 'review'; review: ResearchReview; revision: number });

export interface ResearchStreamState {
  runId?: string;
  epoch?: string;
  seq: number;
  blocks: ResearchBlock[];
}

export interface ProviderReasoning {
  id: string;
  content: string;
  provider?: string;
}

