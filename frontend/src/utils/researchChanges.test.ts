import { describe, expect, it } from 'vitest';
import type { ResearchHit } from '../hooks/useResearchLibrary';
import { researchChanges, type Change } from './researchChanges';

const event: Change = { kind: 'filing', id: 'quarter', title: '季报', source: '财报', published_at: '2026-01-02' };
const hit: ResearchHit = {
  session_id: 'public:alice:one', message_id: 'answer', role: 'assistant', run_id: 'run', message_index: 1,
  symbols: ['AAPL'], prediction_ids: ['original'], title: '估值', question: '增长？', snippet: '服务收入',
  timestamp: Date.parse('2025-12-01'), status: 'completed', report_id: null,
  tracking: { focus: '增长', since: Date.parse('2026-01-01'), symbol: 'AAPL', paused: false, read: [], later: [], saved: [] },
};

describe('跟踪变化', () => {
  it('仅保留跟踪后的有效事件和实际关联的预测，按事件去重并保留修订', () => {
    const sources = new Map([['AAPL', [event, event, { ...event, id: 'revision', published_at: '2026-01-03' },
      { ...event, id: 'old', published_at: '2025-04-04' }, { ...event, id: 'future', published_at: '2099-01-01' }]]]);
    const prediction = { ...event, kind: 'prediction' as const, id: 'trigger', prediction_id: 'original' };
    const entries = researchChanges([hit], sources, new Map([['original', prediction], ['other', { ...prediction, id: 'wrong' }]]));
    expect(entries.map(({ event }) => event.id)).toEqual(['revision', 'quarter', 'trigger']);
  });

  it('稍后看可独立回读，已读、暂停和取消均收起该变化', () => {
    const tracking = { ...hit.tracking!, later: [event.id], saved: [event] };
    expect(researchChanges([{ ...hit, tracking }], new Map(), new Map())[0]).toMatchObject({ event, later: true });
    const sources = new Map([['AAPL', [event]]]);
    for (const state of [{ ...tracking, read: [event.id] }, { ...tracking, paused: true }, null]) {
      expect(researchChanges([{ ...hit, tracking: state }], sources, new Map())).toEqual([]);
    }
  });
});
