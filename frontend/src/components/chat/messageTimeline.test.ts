import { describe, expect, it } from 'vitest';
import type { ResearchBlock } from '../../types/runtime';
import { matchesResearchText, researchText } from '../../store/researchStream';
import { buildMessageTimeline } from './messageTimeline';

describe('message event sequence', () => {
  it('keeps text before and after tool work in its original event positions', () => {
    const timeline = buildMessageTimeline([
      { id: 'intro', kind: 'text', content: '先说明分析范围。', content_phase: 'progress', revision: 0, seq: 1 },
      { id: 'thought', kind: 'reasoning', reasoning_kind: 'provider_raw', content: '核查原始资料。', revision: 0, seq: 2 },
      { id: 'answer', kind: 'text', content: '这是取证后的结论。', revision: 0, seq: 6 },
    ], [
      { stage: 'tool_start', timestamp: '', result: { name: 'get_stock_price', tool_call_id: 'quote', seq: 3 } },
      { stage: 'tool_end', timestamp: '', result: { name: 'get_stock_price', tool_call_id: 'quote', seq: 4 } },
      { stage: 'tool_end', timestamp: '', result: { name: 'search', tool_call_id: 'search', seq: 5 } },
    ], false);
    expect(timeline.map((item) => item.kind === 'block' ? item.block.id : 'tools')).toEqual(['intro', 'thought', 'tools', 'answer']);
    expect(timeline[2]).toMatchObject({ rows: [{ id: 'quote' }, { id: 'search' }] });
  });

  it('按回答版本选择整组图文，排除进展图并保留同一事件中的修订顺序', () => {
    const figure = { artifact_id: 'chart_a', title: '价格', kind: 'chart' } as const;
    const original: ResearchBlock[] = [
      { id: 'p1', kind: 'text', content: '一', revision: 0 },
      { id: 'a', kind: 'artifact', artifact: figure, revision: 1 },
      { id: 'p2', kind: 'text', content: '二', revision: 0 },
      { id: 'b', kind: 'artifact', artifact: { ...figure, kind: 'svg', artifact_id: 'svg_b' }, revision: 1 },
      { id: 'p3', kind: 'text', content: '三', revision: 0 },
    ];
    expect(researchText(original)).toBe('一\n\n二\n\n三');
    expect(matchesResearchText(original, '一\n\n二\n\n三')).toBe(true);
    expect(matchesResearchText(original, '一二三')).toBe(true);
    expect(matchesResearchText(original, '另一条回复')).toBe(false);
    const revision = { revision_of: original.map((item) => item.id), revision_id: 'v2', review_id: 'r', revision: 1, seq: 20 };
    const blocks: ResearchBlock[] = [
      { id: 'progress', kind: 'artifact', artifact: figure, revision: 1, content_phase: 'progress' },
      ...original,
      { ...revision, id: 'new-text', kind: 'text', content: '修订' },
      { ...revision, id: 'new-a', kind: 'artifact', artifact: figure },
      { ...revision, id: 'end', kind: 'text', content: '结论' },
    ];
    const ids = (before: boolean) => buildMessageTimeline(blocks, [], false, before).map((item) => item.kind === 'block' && item.block.id);
    expect(ids(false)).toEqual(['new-text', 'new-a', 'end']);
    expect(ids(true)).toEqual(['p1', 'a', 'p2', 'b', 'p3']);
    expect(researchText(blocks)).toBe('修订\n\n结论');
  });

  it('旧消息按原顺序展示，长度截断的 Markdown 只渲染一次', () => {
    const blocks: ResearchBlock[] = [
      { id: 'old', kind: 'text', content: '前', revision: 0, finish_reason: 'length' },
      { id: 'continued', kind: 'text', content: '后', revision: 0 },
      { id: 'table', kind: 'artifact', artifact: { artifact_id: 'table', kind: 'table', title: '原表' }, revision: 1 },
    ];
    expect(buildMessageTimeline(blocks, [], false)).toMatchObject([
      { kind: 'block', block: { content: '前后' } }, { kind: 'block', block: { id: 'table' } },
    ]);
    expect(blocks[0]).toMatchObject({ content: '前' });
  });
});
