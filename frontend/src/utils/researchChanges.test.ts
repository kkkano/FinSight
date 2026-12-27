import { describe, expect, it } from 'vitest';
import type { ResearchHit } from '../hooks/useResearchLibrary';
import { groupResearchChanges, homeResearchChanges, researchChanges, type Change } from './researchChanges';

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

  it('同股多问题按事件聚合，首页优先保留季报不被重复新闻挤出，单条已读不影响其余问题', () => {
    const hits: ResearchHit[] = ['服务收入能否抵消硬件下滑', '回购能否抵消股权稀释', '大中华区是否恢复增长'].map((focus, idx) => ({
      ...hit,
      message_id: `answer-${idx}`,
      prediction_ids: [],
      tracking: { focus, since: Date.parse('2024-01-01'), symbol: 'AAPL', paused: false, read: [], later: [], saved: [] },
    }));
    const filing: Change = { kind: 'filing', id: 'q2', title: 'AAPL 披露 10-Q', source: 'SEC EDGAR', published_at: '2024-05-03T12:00:00Z' };
    const colorNews: Change = { kind: 'news', id: 'color', title: '苹果发布新配色', source: 'media', published_at: '2024-05-04T12:00:00Z' };
    const entries = researchChanges(hits, new Map([['AAPL', [filing, colorNews]]]), new Map());

    const home = homeResearchChanges(entries, 3);
    expect(home.map((group) => group.event.id)).toEqual(['q2', 'color']);
    expect(home[0].items).toHaveLength(3);
    expect(home[1].items).toHaveLength(3);

    // 标第一条问题对季报已读后，其余两条问题仍保留在季报聚合中
    const afterReadOne = hits.map((item, idx) => idx === 0
      ? { ...item, tracking: { ...item.tracking!, read: ['q2'] } }
      : item);
    const updatedGroups = groupResearchChanges(
      researchChanges(afterReadOne, new Map([['AAPL', [filing, colorNews]]]), new Map()),
    );
    const q2Group = updatedGroups.find((g) => g.event.id === 'q2');
    expect(q2Group?.items.map((item) => item.hit.message_id)).toEqual(['answer-1', 'answer-2']);
  });
});
