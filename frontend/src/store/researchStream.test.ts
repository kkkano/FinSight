import { describe, expect, it } from 'vitest';
import { answerForReview, answerVersion, applyResearchEvent, emptyResearchStream, hasMissingCitations, hasMissingSources, normalizeRuntimeEvent, publicResearchBlocks, researchFailureMessage, researchQualityMessage, researchText } from './researchStream';
import type { ResearchBlock, RuntimeEvent } from '../types/runtime';

const event = (seq: number, delta: string, extras: Partial<RuntimeEvent> = {}): RuntimeEvent => ({
  type: 'content.delta', run_id: 'run-a', session_id: 'session-a', stream_epoch: 'epoch-a', seq,
  payload: { block_id: 'answer', delta }, ...extras,
});

describe('research stream identity and recovery', () => {
  it.each([
    ['tool.started', 'empty', 'running'], ['tool.failed', 'error', 'error'], ['tool.result', 'empty', 'empty'],
    ['tool.result', 'ok', 'partial'],
  ])('projects %s / %s without losing facts or changing the envelope', (type, status, ui_status) => {
    const display = { status, provider: 'BEA', fallback_used: true, degraded_quality: true, missing_sources: ['BLS'] };
    const event = normalizeRuntimeEvent({ type, payload: { display } });
    expect(event?.payload.display).toEqual({ ...display, ui_status });
    expect(display).not.toHaveProperty('ui_status');
  });

  it('keeps a limited primary successful and switches only with a recorded fallback', () => {
    const project = (fallback_used: boolean) => normalizeRuntimeEvent({ schema_version: 2, type: 'tool_end', runtime_type: 'tool.result',
      display: { status: 'ok', degraded_quality: true, fallback_used, result: '查询失败' } })?.payload.display;
    expect(project(false)).toMatchObject({ ui_status: 'done' });
    expect(project(true)).toMatchObject({ ui_status: 'fallback' });
  });

  const review = { status: 'completed', review_id: 'review-1', verdict: 'revise',
    findings: [{ quote: '价格 10.25', issue: '数字不符', evidence: '报价为 10.5', suggestion: '按报价修订' }],
    coverage: [{ requirement: '走势图', met: false }] };

  it('replaces a plan in place and keeps it independent of the answer across replay and recovery', () => {
    const first = [{ title: '比较两家公司自由现金流', status: 'in_progress' }];
    const revised = [{ title: '核对财报截止日', status: 'completed' }, { title: '换算为同一币种', status: 'in_progress' }];
    const plan = (seq: number, steps: unknown) => event(seq, '', { type: 'plan.updated', agent_id: 'root', payload: { steps } });
    let state = applyResearchEvent(emptyResearchStream('run-a'), event(1, '分析正文'));
    state = applyResearchEvent(state, plan(2, first));
    state = applyResearchEvent(state, plan(3, revised));
    expect(state.blocks).toHaveLength(2);
    expect(state.blocks[1]).toMatchObject({ id: 'research-plan', kind: 'plan', steps: revised, seq: 2, revision: 2 });
    expect(applyResearchEvent(state, plan(2, first))).toBe(state);
    expect(applyResearchEvent(state, plan(3, revised))).toBe(state);
    const restored = applyResearchEvent(state, event(4, '', { type: 'snapshot.reset', payload: { blocks: state.blocks } }));
    expect(restored.blocks).toEqual(state.blocks);
    expect(researchText(restored.blocks)).toBe('分析正文');
    expect(applyResearchEvent(restored, plan(5, [])).blocks).toEqual([state.blocks[0]]);
  });

  it('rejects invalid task states and child plans without overwriting the active plan', () => {
    const plan = event(1, '', { type: 'plan.updated', payload: { steps: [{ title: '查对区间', status: 'pending' }] } });
    const state = applyResearchEvent(emptyResearchStream('run-a'), plan);
    const invalid = [{ title: '不可靠的完成状态', status: 'done' }];
    expect(applyResearchEvent(state, { ...plan, seq: 2, payload: { steps: invalid } }).blocks).toBe(state.blocks);
    expect(applyResearchEvent(state, { ...plan, seq: 3, agent_id: 'child', payload: { steps: [] } }).blocks).toBe(state.blocks);
    const reset = applyResearchEvent(state, event(4, '', { type: 'snapshot.reset',
      payload: { blocks: [{ ...state.blocks[0], steps: invalid }, { ...state.blocks[0], agent_id: 'child' }] } }));
    expect(reset.blocks).toEqual([]);
  });

  it('replays review events once without changing any answer characters or regressing a completed review', () => {
    const original = '价格 10.25；\n原始 h_value 与空格  保留。';
    let state = applyResearchEvent(emptyResearchStream('run-a'), event(1, original));
    const answerBlock = state.blocks[0];
    state = applyResearchEvent(state, event(2, '', { type: 'review.started', payload: { status: 'running', review_id: 'review-1' } }));
    const finished = event(3, '', { type: 'review.finished', payload: review });
    state = applyResearchEvent(state, finished);
    expect(applyResearchEvent(state, finished)).toBe(state);
    state = applyResearchEvent(state, { ...finished, seq: 4 });
    state = applyResearchEvent(state, event(5, '', { type: 'review.started', payload: { status: 'running', review_id: 'review-1' } }));
    expect(state.blocks).toHaveLength(2);
    expect(state.blocks[0]).toBe(answerBlock);
    expect(state.blocks[1]).toMatchObject({ kind: 'review', review, revision: 1 });
    expect(researchText(state.blocks)).toBe(original);
    const restored = applyResearchEvent(state, event(6, '', { type: 'snapshot.reset', stream_epoch: 'epoch-b',
      payload: { committed_seq: 6, blocks: state.blocks } }));
    expect(restored.blocks).toEqual(state.blocks);
    expect(researchText(restored.blocks)).toBe(original);
  });

  it('keeps both report versions and their review link while selecting the current answer', () => {
    let state = applyResearchEvent(emptyResearchStream('run-a'), event(1, '价格 10.25'));
    state = applyResearchEvent(state, event(2, '', { type: 'review.finished', payload: review }));
    state = applyResearchEvent(state, event(3, '', { type: 'content.revised', payload: {
      block_id: 'revised-answer', text: '价格 10.5', revision: 1, content_phase: 'answer', revision_of: ['answer'], review_id: 'review-1',
    } }));
    expect(state.blocks[0]).toMatchObject({ content: '价格 10.25', revision: 0 });
    expect(state.blocks[2]).toMatchObject({ content: '价格 10.5', revision_of: ['answer'], review_id: 'review-1' });
    expect(researchText(state.blocks)).toBe('价格 10.5');
    expect(answerForReview(state.blocks, 'review-1', '价格 10.5')).toBe('价格 10.25');
    state = applyResearchEvent(state, event(4, '', { type: 'review.finished', payload: {
      ...review, review_id: 'review-2', supersedes_review_id: 'review-1', verdict: 'pass', findings: [], coverage: [],
    } }));
    expect(state.blocks.filter((block) => block.kind === 'review')).toHaveLength(2);
    expect(publicResearchBlocks(state.blocks)).toEqual(state.blocks);
  });

  it('does not accept malformed completed reviews as verified results', () => {
    const state = applyResearchEvent(emptyResearchStream('run-a'), event(1, '原文'));
    const malformed = applyResearchEvent(state, event(2, '', { type: 'review.finished', payload: {
      ...review, coverage: [{ requirement: '走势图', met: 'true' }],
    } }));
    expect(malformed.blocks).toEqual(state.blocks);
    expect(researchText(malformed.blocks)).toBe('原文');
  });

  it('preserves incomplete repair metadata without promoting it to the answer', () => {
    let state = applyResearchEvent(emptyResearchStream('run-a'), event(1, '指数层面的估'));
    state = applyResearchEvent(state, event(2, '', { type: 'content.block_finished', payload: {
      block_id: 'answer', content_phase: 'progress', finish_reason: 'stop', completion_status: 'incomplete',
    } }));
    expect(state.blocks[0]).toMatchObject({ finish_reason: 'stop', completion_status: 'incomplete', content_phase: 'progress' });
    expect(researchText(state.blocks)).toBe('');
    expect(publicResearchBlocks(state.blocks)[0]).toMatchObject({ completion_status: 'incomplete' });
  });
  it('applies a repeated delta once and rejects a foreign run', () => {
    const first = applyResearchEvent(emptyResearchStream('run-a'), event(1, '财报'));
    expect(applyResearchEvent(first, event(1, '财报'))).toBe(first);
    expect(applyResearchEvent(first, event(2, 'foreign', { run_id: 'run-b' }))).toBe(first);
    expect(researchText(applyResearchEvent(first, event(3, '增长')).blocks)).toBe('财报增长');
  });
  it('accepts a committed snapshot with a new epoch even when its sequence is lower', () => {
    const first = applyResearchEvent(emptyResearchStream('run-a'), event(90, 'unsaved'));
    const recovered = applyResearchEvent(first, { type: 'snapshot.reset', run_id: 'run-a', stream_epoch: 'epoch-b', seq: 3,
      payload: { committed_seq: 3, blocks: [{ id: 'answer', kind: 'text', content: '已保存', revision: 1 }] } });
    expect(researchText(recovered.blocks)).toBe('已保存');
    expect(applyResearchEvent(recovered, event(91, 'late'))).toBe(recovered);
    expect(researchText(applyResearchEvent(recovered, event(4, '正文', { stream_epoch: 'epoch-b' })).blocks)).toBe('已保存正文');
  });
  it('updates a content revision in place rather than appending a second answer', () => {
    const first = applyResearchEvent(emptyResearchStream('run-a'), event(1, '旧口径'));
    const revised = applyResearchEvent(first, event(2, '', { type: 'content.revised', payload: { block_id: 'answer', content: '已校正', revision: 2 } }));
    expect(revised.blocks).toHaveLength(1);
    expect(researchText(revised.blocks)).toBe('已校正');
  });
  it('keeps finished progress in sequence without copying it into the answer', () => {
    let state = applyResearchEvent(emptyResearchStream('run-a'), event(1, '我先查看现金流。', { payload: { block_id: 'intro', delta: '我先查看现金流。' } }));
    state = applyResearchEvent(state, event(2, '', { type: 'content.block_finished', payload: { block_id: 'intro', content_phase: 'progress' } }));
    expect(state.blocks[0]).toMatchObject({ content: '我先查看现金流。', content_phase: 'progress', seq: 1 });
    expect(researchText(state.blocks)).toBe('');
    state = applyResearchEvent(state, event(3, '正式结论。', { payload: { block_id: 'final', delta: '正式结论。' } }));
    state = applyResearchEvent(state, event(4, '', { type: 'content.block_finished', content_phase: 'answer', payload: { block_id: 'final' } }));
    expect(researchText(state.blocks)).toBe('正式结论。');
    expect(researchText(publicResearchBlocks(state.blocks))).toBe('正式结论。');
    expect(state.blocks[1]).toMatchObject({ content: '正式结论。', content_phase: 'answer', seq: 3 });
  });
  it('removes an invalid candidate without inventing a withdrawal placeholder', () => {
    const before = applyResearchEvent(emptyResearchStream('run-a'), event(1, '待修正的说法。'));
    const after = applyResearchEvent(before, event(2, '', { type: 'content.revised',
      payload: { block_id: 'answer', content: '', revision: 1, content_phase: 'progress' } }));
    expect(after.blocks[0]).toMatchObject({ content: '', content_phase: 'progress', revision: 1, seq: 1 });
    expect(researchText(after.blocks)).toBe('');
    expect(before.blocks[0]).toMatchObject({ content: '待修正的说法。' });
  });
  it('saves supplied reasoning with its owning run and keeps it out of answer text', () => {
    const summary = (seq: number, delta: string) => event(seq, '', { type: 'reasoning.delta', payload: { kind: 'public_summary', delta } });
    let state = applyResearchEvent(emptyResearchStream('run-a'), summary(1, '核查'));
    state = applyResearchEvent(state, summary(2, '来源'));
    expect(state.blocks[0]).toMatchObject({ kind: 'reasoning', content: '核查来源' });
    const raw = event(3, '', { type: 'reasoning.delta', payload: { kind: 'provider_raw', delta: 'raw-content' } });
    state = applyResearchEvent(state, raw);
    expect(state.blocks[1]).toMatchObject({ kind: 'reasoning', reasoning_kind: 'provider_raw', content: 'raw-content', seq: 3 });
    expect(researchText(state.blocks)).toBe('');
    expect(applyResearchEvent(state, { ...raw, run_id: 'different-owner-run' })).toBe(state);
    expect(publicResearchBlocks(state.blocks)[1]).toMatchObject({ content: 'raw-content' });
  });
  it('caps the entire run including child reasoning at 20000 characters and marks truncation', () => {
    const first = applyResearchEvent(emptyResearchStream('run-a'), event(1, '', { type: 'reasoning.delta',
      payload: { kind: 'provider_raw', block_id: 'root-reasoning', delta: 'a'.repeat(19000) } }));
    const second = applyResearchEvent(first, event(2, '', { type: 'reasoning.delta',
      payload: { kind: 'provider_raw', block_id: 'child-reasoning', delta: 'b'.repeat(2000), agent_id: 'child' } }));
    expect(second.blocks[1]).toMatchObject({ content: 'b'.repeat(1000), truncated: true, agent_id: 'child' });
    const restored = publicResearchBlocks([{ id: 'root', kind: 'reasoning', reasoning_kind: 'provider_raw', content: 'a'.repeat(15000), revision: 0 },
      { id: 'child', kind: 'reasoning', reasoning_kind: 'provider_raw', content: 'b'.repeat(15000), revision: 0 }]);
    expect(restored[1]).toMatchObject({ content: 'b'.repeat(5000), truncated: true });
  });
  it('normalizes one backwards-compatible token into one typed delta', () => {
    expect(normalizeRuntimeEvent({ schema_version: 2, type: 'token', runtime_type: 'content.delta', content: '一次', block_id: 'b', seq: 1 }))
      .toMatchObject({ type: 'content.delta', payload: { delta: '一次', block_id: 'b' } });
    expect(normalizeRuntimeEvent({ type: 'token', content: 'legacy' })).toBeNull();
  });

  it('按定位顺序恢复两图一表和四段正文，整组修订复用产物且切换时不串版', () => {
    const charts = [
      { artifact_id: 'chart_1111111111111111', kind: 'chart', title: 'A' },
      { artifact_id: 'chart_2222222222222222', kind: 'chart', title: 'B' },
      { artifact_id: 'table_3333333333333333', kind: 'table', title: '表' },
    ] as const;
    let state = emptyResearchStream('run-a');
    let seq = 0;
    const send = (type: string, payload: Record<string, unknown>) => {
      state = applyResearchEvent(state, event(++seq, '', { type, payload }));
    };
    const order = (blocks: ResearchBlock[], original = false) => answerVersion(blocks, original).map((block) =>
      block.kind === 'artifact' ? block.artifact.title : block.kind === 'text' ? block.content.trim() : block.id);
    const oldOrder = ['一', 'A', '二', 'B', '三', '表', '四'];
    const newOrder = ['修订一', 'B', '修订二', 'A', '修订三', '表', '修订四'];
    for (const title of ['废弃图', 'B', 'A', '表']) send('tool.result', { output_preview: { title } });
    expect(state.blocks).toHaveLength(0);
    for (const [index, text] of ['一\n\n', '二', '\n三', '四'].entries()) {
      send('content.delta', { block_id: `t-${index}`, delta: text });
      expect(order(state.blocks)).toEqual(oldOrder.slice(0, 2 * index + 1));
      if (index < 3) send('artifact.ready', { block_id: `a-${index}`, artifact: charts[index], content_phase: 'answer' });
      if (index === 1) send('snapshot.reset', { blocks: JSON.parse(JSON.stringify(state.blocks)) });
    }
    const originals = state.blocks.map((block) => block.id);
    for (const block_id of originals) send('content.block_finished', { block_id, content_phase: 'answer', completion_status: 'complete', finish_reason: 'stop' });
    expect(order(state.blocks)).toEqual(oldOrder);
    expect(researchText(state.blocks)).toBe('一\n\n二\n\n三\n\n四');
    const group = { revision: 1, revision_id: 'new', revision_of: originals, review_id: 'check', content_phase: 'answer' };
    const revised = newOrder.map((value, index) => {
      const artifact = charts.find((item) => item.title === value);
      return { ...group, id: `new-${index}`, ...(artifact ? { kind: 'artifact', artifact } : { kind: 'text', content: value }) };
    });
    send('content.revised', { ...group, blocks: [...revised, { kind: 'artifact' }] });
    expect(order(state.blocks)).toEqual(oldOrder);
    send('content.revised', { ...group, blocks: revised });
    send('content.revised', { ...group, blocks: revised });
    const committed = state.blocks;
    send('snapshot.reset', { blocks: JSON.parse(JSON.stringify(committed)) });
    for (const blocks of [committed, state.blocks, publicResearchBlocks(JSON.parse(JSON.stringify(state.blocks)))]) {
      expect(blocks).toHaveLength(14);
      expect(order(blocks)).toEqual(newOrder);
      expect(order(blocks, true)).toEqual(oldOrder);
      expect(researchText(blocks)).toBe('修订一\n\n修订二\n\n修订三\n\n修订四');
      expect(answerForReview(blocks, 'check', '')).toBe('一\n\n二\n\n三\n\n四');
      expect(JSON.stringify(blocks)).not.toContain('废弃图');
    }
  });

  it('图解与文字共享结算字段，进展图退出正文，旧图按实体 ID 恢复', () => {
    const artifact = { artifact_id: 'svg_aaaaaaaaaaaaaaaa', kind: 'svg', title: '示意' };
    const version = { review_id: 'review', revision_id: 'new', revision_of: ['old'] };
    let state = applyResearchEvent(emptyResearchStream(), event(1, '', { type: 'artifact.ready',
      payload: { block_id: 'figure', artifact, content_phase: 'answer', ...version } }));
    expect(state.blocks[0]).toMatchObject({ id: 'figure', kind: 'artifact', artifact, ...version });
    state = applyResearchEvent(state, event(2, '', { type: 'content.block_finished',
      payload: { block_id: 'figure', content_phase: 'progress', finish_reason: 'tool_calls', completion_status: 'complete' } }));
    expect(state.blocks[0]).toMatchObject({ ...version, kind: 'artifact', content_phase: 'progress', finish_reason: 'tool_calls', completion_status: 'complete' });
    expect(answerVersion(state.blocks)).toEqual([]);
    state = applyResearchEvent(state, event(3, '', { type: 'artifact.ready', payload: { artifact } }));
    expect(answerVersion(state.blocks)).toEqual([expect.objectContaining({ id: artifact.artifact_id, artifact })]);
    const history = [{ kind: 'artifact', artifact, revision: 1 }] as ResearchBlock[];
    expect(publicResearchBlocks(history)[0].id).toBe(artifact.artifact_id);
  });

  it('跨片续写保留首片标志，跨图时恢复段间空行', () => {
    let state = applyResearchEvent(emptyResearchStream(), event(1, '首段'));
    state = applyResearchEvent(state, event(2, '', { payload: { block_id: 'continued', delta: '续', continuation: true } }));
    state = applyResearchEvent(state, event(3, '', { payload: { block_id: 'continued', delta: '写', continuation: false } }));
    state = applyResearchEvent(state, event(4, '', { type: 'content.block_finished',
      payload: { block_id: 'continued', completion_status: 'partial', finish_reason: 'length' } }));
    expect(state.blocks[1]).toMatchObject({ continuation: true, completion_status: 'partial' });
    state = applyResearchEvent(state, event(5, '', { type: 'artifact.ready', payload: { artifact_id: 'img', kind: 'image' } }));
    state = applyResearchEvent(state, event(6, '', { payload: { block_id: 'last', delta: '下一段' } }));
    expect(researchText(state.blocks)).toBe('首段续写\n\n下一段');
  });

  it('uses structured codes instead of parsing or exposing terminal prose', () => {
    expect(researchFailureMessage({ error_code: 'model_timeout', message: '等待模型生成结论超过本轮时限。' }))
      .toBe('模型响应超时，研究已中断。 请稍后重试。');
    expect(researchFailureMessage({ error_code: 'model_timeout', message: '本轮研究未完成，已保留可用内容。' }))
      .toBe('模型响应超时，研究已中断。 请稍后重试。');
    expect(researchFailureMessage({ reason: 'internal service error', error_code: 'tool_provider_error' }))
      .toBe('数据源没有返回可用结果。 请稍后重试。');
  });

  it('keeps report evidence failures in the completed research explanation', () => {
    expect(researchQualityMessage({ quality: { reasons: [{ message: '来源不足。' }] },
      report_quality: { reasons: [{ message: '来源不足。' }, { message: '部分数值未通过核验。' }] } }))
      .toBe('来源不足。 部分数值未通过核验。');
  });

  it('does not treat local compute failures or missing citations as missing external sources', () => {
    expect(hasMissingSources({ reasons: [{ code: 'partial_compute_failure', count: 1 }] })).toBe(false);
    expect(hasMissingSources({ reasons: [{ code: 'partial_tool_failure', count: 1 }] })).toBe(true);
    expect(hasMissingSources({ reasons: [{ code: 'missing_citations' }] })).toBe(false);
    expect(hasMissingCitations({ reasons: [{ code: 'missing_citations' }] })).toBe(true);
    expect(hasMissingCitations({ reasons: [{ code: 'unknown_citations' }] })).toBe(true);
    expect(hasMissingCitations({ reasons: [{ code: 'partial_tool_failure' }] })).toBe(false);
  });

});

