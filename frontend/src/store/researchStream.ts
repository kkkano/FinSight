import { create } from 'zustand';
import type { AnswerBlockMetadata, ResearchAnswerBlock, ResearchArtifact, ResearchBlock, ResearchPlanStep, ResearchReview, ResearchStreamState, RuntimeEvent, ToolUiStatus } from '../types/runtime';

export const emptyResearchStream = (runId?: string): ResearchStreamState => ({ runId, seq: -1, blocks: [] });

const stringValue = (value: unknown): string => typeof value === 'string' ? value : '';

function isPlanSteps(steps: unknown): steps is ResearchPlanStep[] {
  return Array.isArray(steps) && steps.length <= 20 && steps.every((step) => step
    && typeof step.title === 'string' && step.title.trim().length > 0
    && ['pending', 'in_progress', 'completed'].includes(step.status));
}

/** 仅校验事件结构；核查语义与原文定位均不靠关键词推断。 */
export function isResearchReview(value: unknown): value is ResearchReview {
  if (!value || typeof value !== 'object') return false;
  const review = value as ResearchReview;
  if (typeof review.review_id !== 'string' || !review.review_id
      || !['running', 'completed', 'unavailable'].includes(review.status)) return false;
  if (review.status !== 'completed') return true;
  return ['pass', 'revise', 'insufficient'].includes(review.verdict ?? '')
    && Array.isArray(review.findings) && review.findings.every((finding) => finding && typeof finding.quote === 'string'
      && finding.quote.length > 0 && typeof finding.issue === 'string' && typeof finding.evidence === 'string' && typeof finding.suggestion === 'string')
    && Array.isArray(review.coverage) && review.coverage.every((item) => item && typeof item.requirement === 'string' && typeof item.met === 'boolean');
}

export { researchFailure, researchFailureMessage } from '../utils/researchFailure';

/** 实时交付和恢复消息使用同一份最终质量结论，仅外部资料工具失败触发“补取缺失资料”。 */
export function hasMissingSources(quality: unknown): boolean {
  if (!quality || typeof quality !== 'object' || !('reasons' in quality) || !Array.isArray(quality.reasons)) return false;
  return quality.reasons.some((reason) => reason?.code === 'partial_tool_failure');
}

export function hasMissingCitations(quality: unknown): boolean {
  if (!quality || typeof quality !== 'object' || !('reasons' in quality) || !Array.isArray(quality.reasons)) return false;
  return quality.reasons.some((reason) => reason?.code === 'missing_citations' || reason?.code === 'unknown_citations');
}

const QUALITY_REASON_LABELS: Record<string, string> = {
  partial_tool_failure: '部分外部资料未能取得。',
  partial_compute_failure: '部分数据计算未能完成。',
  partial_render_failure: '部分图表或可视化未能生成。',
  subagent_execution_failed: '部分子研究任务未能完成。',
  action_proposal_failed: '自选操作提议未能完成。',
  partial_control_failure: '部分辅助步骤未能完成。',
  missing_citations: '回答缺少可验证的资料引用。',
  unknown_citations: '存在未关联到原始资料的引用编号。',
  unmet_requirements: '部分分析要求尚未完全覆盖。',
  run_budget_exhausted: '已达到本轮研究预算上限。',
  revision_failed: '修订未完成，已保留原版回答。',
  revision_empty: '修订未生成正文，已保留原版回答。',
};

export function researchQualityMessage(meta?: Record<string, unknown>): string {
  const reasons = [meta?.quality, meta?.report_quality].flatMap((quality) => quality && typeof quality === 'object'
    && Array.isArray((quality as Record<string, unknown>).reasons) ? (quality as { reasons: unknown[] }).reasons : []);
  const explicit = [...new Set(reasons.map((reason) => reason && typeof reason === 'object'
    ? stringValue((reason as Record<string, unknown>).message) : '').filter(Boolean))];
  if (explicit.length > 0) return explicit.join(' ');
  const mapped = [...new Set(reasons.map((reason) => reason && typeof reason === 'object'
    ? QUALITY_REASON_LABELS[stringValue((reason as Record<string, unknown>).code)] || '' : '').filter(Boolean))];
  return mapped.join(' ') || '回答已生成，但部分信息还无法确认。';
}

/** 旧的开始事件可能带空信封，执行结果以终态事件的结构字段为准。 */
export function toolUiStatus(event: string, data: Record<string, unknown>): ToolUiStatus {
  if (['tool.started', 'tool_start', 'step_start', 'step.started', 'tool_call'].includes(event)) return 'running';
  const display = data.display && typeof data.display === 'object' ? data.display as Record<string, unknown> : {};
  const status = display.status ?? data.status;
  const ui = display.ui_status ?? data.ui_status;
  if (['tool.failed', 'tool_error', 'step_error', 'step.failed'].includes(event)) return 'error';
  if ((ui === 'running' || status === 'running') && !['tool.result', 'tool_end', 'step_done'].includes(event)) return 'running';
  if (status === 'error' || status === 'failed' || status === 'unavailable' || ui === 'error') return 'error';
  if (status === 'empty' || ui === 'empty') return 'empty';
  const missing = display.missing_sources ?? data.missing_sources;
  if (ui === 'partial' || status === 'partial' || status === 'limited' || (display.partial ?? data.partial) === true
    || (Array.isArray(missing) && missing.some((name) => typeof name === 'string' && name.trim()))) return 'partial';
  if (ui === 'fallback' || (display.fallback_used ?? data.fallback_used) === true) return 'fallback';
  return 'done';
}

export function normalizeRuntimeEvent(data: Record<string, unknown>): RuntimeEvent | null {
  const originalType = stringValue(data.type);
  const runtimeType = stringValue(data.runtime_type);
  if (String(data.schema_version) !== '2' && !originalType.includes('.')) return null;
  const type = runtimeType || (originalType === 'token' ? 'content.delta' : originalType);
  const payload = data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)
    ? data.payload as Record<string, unknown> : data;
  if (['tool.started', 'tool.result', 'tool.failed'].includes(type)) {
    const display = payload.display && typeof payload.display === 'object' ? payload.display : {};
    return { ...data, type, payload: { ...payload, display: { ...display, ui_status: toolUiStatus(type, payload) } } };
  }
  return {
    ...data,
    type,
    payload: type === 'content.delta' ? {
      ...payload, delta: payload.delta ?? data.content ?? '',
      block_id: payload.block_id ?? data.block_id ?? 'answer',
    } : payload,
  } as RuntimeEvent;
}

function isArtifact(value: unknown): value is ResearchArtifact {
  const artifact = value as Partial<ResearchArtifact> | null;
  return typeof artifact?.artifact_id === 'string' && ['chart', 'table', 'image', 'svg'].includes(artifact.kind ?? '');
}

function answerMetadata({ payload, content_phase }: RuntimeEvent): AnswerBlockMetadata {
  const fields: AnswerBlockMetadata = {};
  const phase = payload.content_phase ?? content_phase;
  if (phase === 'progress' || phase === 'answer') fields.content_phase = phase;
  const status = payload.completion_status;
  if (status === 'complete' || status === 'partial' || status === 'tool_pending' || status === 'incomplete') {
    fields.completion_status = status;
  }
  for (const key of ['turn_id', 'revision_id', 'review_id', 'finish_reason'] as const) {
    if (typeof payload[key] === 'string') fields[key] = payload[key];
  }
  if (Array.isArray(payload.revision_of)) fields.revision_of = payload.revision_of.filter((id): id is string => typeof id === 'string');
  return fields;
}

function applyRevisionGroup(state: ResearchStreamState, event: RuntimeEvent, values: ResearchBlock[]): ResearchStreamState {
  const version = answerMetadata(event);
  const group = publicResearchBlocks(values);
  const ids = new Set(state.blocks.map((block) => block.id));
  if (!version.revision_id || !version.revision_of?.length || !group.length || group.length !== values.length) return state;
  const revised: ResearchAnswerBlock[] = [];
  for (const block of group) {
    if ((block.kind !== 'text' && block.kind !== 'artifact') || ids.has(block.id)
      || block.content_phase === 'progress' || (block.revision_id && block.revision_id !== version.revision_id)) return state;
    ids.add(block.id);
    revised.push({ ...block, ...version, seq: event.seq, agent_id: event.agent_id ?? 'root' });
  }
  return { ...state, blocks: [...state.blocks, ...revised] };
}

/** 重放幂等；新的epoch只通过权威快照接管，不接受迟到旧epoch。 */
export function applyResearchEvent(state: ResearchStreamState, event: RuntimeEvent): ResearchStreamState {
  if (state.runId && event.run_id && state.runId !== event.run_id) return state;
  const payload = event.payload;
  if (event.type === 'snapshot.reset') {
    const blocks = Array.isArray(payload.blocks) ? payload.blocks as ResearchBlock[] : [];
    return { runId: event.run_id ?? state.runId, epoch: event.stream_epoch,
      seq: Number(payload.committed_seq ?? event.seq ?? -1), blocks: publicResearchBlocks(blocks) };
  }
  if (state.epoch && event.stream_epoch && state.epoch !== event.stream_epoch) return state;
  if (typeof event.seq === 'number' && event.seq <= state.seq) return state;
  const next: ResearchStreamState = {
    ...state, runId: event.run_id ?? state.runId, epoch: event.stream_epoch ?? state.epoch,
    seq: typeof event.seq === 'number' ? event.seq : state.seq, blocks: state.blocks,
  };
  if (event.type === 'content.revised' && Array.isArray(payload.blocks)) return applyRevisionGroup(next, event, payload.blocks);
  let blockId = stringValue(payload.block_id);
  const artifact = payload.artifact ?? payload;
  if (event.type === 'artifact.ready' && isArtifact(artifact)) blockId ||= artifact.artifact_id;
  if (event.type === 'plan.updated') blockId = 'research-plan';
  if (event.type.startsWith('review.')) blockId = stringValue(payload.review_id);
  if (!blockId && event.type.startsWith('reasoning.')) blockId = payload.kind === 'provider_raw' ? 'provider-reasoning' : 'reasoning-summary';
  if (!blockId) blockId = 'answer';
  const previous = state.blocks.find((block) => block.id === blockId);
  let block: ResearchBlock | undefined;
  if (event.type === 'content.block_finished') {
    if (previous?.kind !== 'text' && previous?.kind !== 'artifact') return next;
    const revision = Number(payload.revision ?? previous.revision);
    if (revision < previous.revision) return next;
    block = { ...previous, ...answerMetadata(event), revision };
  } else if (event.type === 'content.delta' || event.type === 'content.revised') {
    const revision = Number(payload.revision ?? previous?.revision ?? 0);
    if (previous && revision < previous.revision) return next;
    const delta = stringValue(payload.delta ?? payload.content ?? payload.text);
    const priorText = previous?.kind === 'text' ? previous : undefined;
    block = { ...priorText, ...answerMetadata(event), id: blockId, kind: 'text', revision,
      continuation: priorText?.continuation ?? payload.continuation === true,
      content: event.type === 'content.revised' ? delta : (priorText?.content ?? '') + delta };
  } else if (event.type === 'plan.updated') {
    if ((event.agent_id ?? 'root') !== 'root' || (payload.agent_id ?? 'root') !== 'root' || !isPlanSteps(payload.steps)) return next;
    if (!payload.steps.length) return { ...next, blocks: state.blocks.filter((item) => item.kind !== 'plan') };
    block = { id: 'research-plan', kind: 'plan', steps: payload.steps, revision: (previous?.revision ?? 0) + 1 };
  } else if (event.type === 'review.started' || event.type === 'review.finished') {
    if (!isResearchReview(payload)) return next;
    if (previous?.kind === 'review' && previous.review.status !== 'running' && payload.status === 'running') return next;
    block = { id: payload.review_id, kind: 'review', review: payload, revision: payload.status === 'running' ? 0 : 1 };
  } else if (event.type.startsWith('reasoning.')) {
    const raw = payload.kind === 'provider_raw';
    const otherLength = state.blocks.reduce((count, item) => count + (item.id !== blockId && item.kind === 'reasoning'
      && item.reasoning_kind === 'provider_raw' ? item.content.length : 0), 0);
    const content = (previous?.kind === 'reasoning' ? previous.content : '') + stringValue(payload.delta ?? payload.content);
    const limit = Math.max(0, 20000 - otherLength);
    block = { id: blockId, kind: 'reasoning',
      content: raw ? content.slice(0, limit) : content, reasoning_kind: stringValue(payload.kind),
      truncated: raw && (content.length > limit || payload.truncated === true || (previous?.kind === 'reasoning' && previous.truncated)),
      duration_ms: typeof payload.duration_ms === 'number' ? payload.duration_ms : previous?.kind === 'reasoning' ? previous.duration_ms : undefined,
      provider: stringValue(payload.provider) || (previous?.kind === 'reasoning' ? previous.provider : undefined), revision: Number(payload.revision ?? 0) };
  } else if (event.type.startsWith('action.')) {
    const action = (payload.action ?? payload) as Record<string, unknown>;
    if (typeof action.action_id === 'string' && ['watchlist.add', 'watchlist.remove'].includes(String(action.action))) {
      block = { id: action.action_id, kind: 'action', action: action as unknown as Extract<ResearchBlock, { kind: 'action' }>['action'], revision: 0 };
    }
  } else if (event.type === 'artifact.ready' && isArtifact(artifact)) {
    block = { ...answerMetadata(event), id: blockId, kind: 'artifact', artifact, revision: Number(payload.revision ?? 1) };
  }
  if (!block) return next;
  block = { ...block, seq: previous?.seq ?? event.seq,
    agent_id: stringValue(payload.agent_id ?? event.agent_id) || previous?.agent_id,
    agent_label: stringValue(payload.agent_label) || previous?.agent_label };
  const index = next.blocks.findIndex((candidate) => candidate.id === block!.id);
  next.blocks = index < 0 ? [...next.blocks, block] : next.blocks.map((candidate, i) => i === index ? block! : candidate);
  return next;
}

export function isRevisionBlock(block: ResearchBlock): block is ResearchAnswerBlock {
  return (block.kind === 'text' || block.kind === 'artifact') && block.content_phase !== 'progress' && Boolean(block.revision_of?.length);
}

/** 切换整组正文与产物，保留老版本修订未覆盖的独立块和过程说明。 */
export function answerVersion(blocks: ResearchBlock[], original = false): ResearchBlock[] {
  const revisions = blocks.filter(isRevisionBlock);
  const current = revisions.at(-1);
  const hidden = new Set(revisions.flatMap((block) => block.revision_of ?? []));
  const previous = original ? new Set(current?.revision_of) : undefined;
  return blocks.filter((block) => {
    if (block.kind !== 'text' && block.kind !== 'artifact') return true;
    if (block.content_phase === 'progress') return block.kind === 'text';
    if (previous?.has(block.id)) return true;
    if (original && current?.revision_id && block.revision_id === current.revision_id) return false;
    if (original && !current?.revision_id && isRevisionBlock(block)) return false;
    return !hidden.has(block.id);
  });
}

function joinAnswerText(blocks: ResearchBlock[]): string {
  let text = '';
  let truncated = false;
  for (const block of blocks) {
    if (block.kind === 'artifact') truncated = false;
    if (block.kind !== 'text' || block.content_phase === 'progress') continue;
    let content = block.content;
    if (text && content && !block.continuation && !truncated) {
      text = text.replace(/[\r\n]+$/, '');
      content = content.replace(/^[\r\n]+/, '');
      if (text && content) text += '\n\n';
    }
    text += content;
    truncated = block.finish_reason === 'length';
  }
  return text;
}

export function researchText(blocks: ResearchBlock[]): string {
  return joinAnswerText(answerVersion(blocks));
}

export function matchesResearchText(blocks: ResearchBlock[], content: string): boolean {
  if (researchText(blocks) === content) return true;
  // 早期历史消息直接拼接没有阶段字段的正文块。
  const texts = answerVersion(blocks).filter((block) => block.kind === 'text' && block.content_phase !== 'progress');
  return texts.every((block) => block.kind === 'text' && !block.content_phase)
    && texts.map((block) => block.kind === 'text' ? block.content : '').join('') === content;
}

/** 修订块指向被核查的原版本；原文始终从已保存的正文块取得。 */
export function answerForReview(blocks: ResearchBlock[], reviewId: string, fallback: string): string {
  const originals = new Set(blocks.flatMap((block) => isRevisionBlock(block) && block.review_id === reviewId ? block.revision_of ?? [] : []));
  return originals.size ? joinAnswerText(blocks.filter((block) => originals.has(block.id))) : fallback;
}

/** 接收所属消息的对外内容；供应商思考按单run总量截断，未知块不进入视图。 */
export function publicResearchBlocks(blocks: ResearchBlock[]): ResearchBlock[] {
  if (!Array.isArray(blocks)) return [];
  let remaining = 20000;
  return blocks.map((block) => block?.kind === 'artifact' && !block.id && isArtifact(block.artifact)
    ? { ...block, id: block.artifact.artifact_id } : block).filter((block) => {
    if (!block || typeof block.id !== 'string') return false;
    if (block.kind === 'plan') return block.id === 'research-plan' && (block.agent_id ?? 'root') === 'root'
      && isPlanSteps(block.steps) && block.steps.length > 0;
    if (block.kind === 'text' || block.kind === 'reasoning') return typeof block.content === 'string';
    if (block.kind === 'artifact') return isArtifact(block.artifact);
    if (block.kind === 'review') return isResearchReview(block.review);
    return block.kind === 'action' && typeof block.action?.action_id === 'string';
  })
    .map((block) => {
      if (block.kind !== 'reasoning' || block.reasoning_kind !== 'provider_raw') return block;
      const content = block.content.slice(0, remaining);
      remaining -= content.length;
      return { ...block, content, truncated: block.truncated || content.length < block.content.length };
    });
}

interface RuntimeMemory {
  owner: string | null;
  beginOwner(owner: string | null): void;
  clear(): void;
}

/** 身份切换由会话消息存储隔离；不再额外持有一份未保存的供应商思考。 */
export const useRuntimeMemory = create<RuntimeMemory>((set) => ({
  owner: null,
  beginOwner: (owner) => set({ owner }),
  clear: () => set({ owner: null }),
}));

