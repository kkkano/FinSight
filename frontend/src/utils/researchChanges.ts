import type { components } from '../api/schema';
import type { PredictionResponse } from '../api/domains/predictions';
import type { ResearchHit } from '../hooks/useResearchLibrary';

export type Change = components['schemas']['ResearchChange'];
export type ChangeEntry = { hit: ResearchHit; event: Change; later: boolean };

export function predictionChange(record: PredictionResponse): Change | null {
  const { prediction, outcome } = record;
  if (!prediction || !outcome) return null;
  const date = outcome.resolved_at || outcome.entry_time;
  const labels: Record<string, string> = {
    triggered: '触发入场', open: '已入场', invalidated: '条件失效', hit_target: '达到目标',
    hit_stop: '触及止损', held_range: '区间成立', broke_range: '突破区间',
  };
  if (!date || !labels[outcome.status]) return null;
  return {
    id: `prediction:${prediction.prediction_id}:${outcome.status}`, kind: 'prediction',
    title: `${prediction.symbol} 日线判断 · ${labels[outcome.status]}`, published_at: date,
    source: outcome.market_provider || '个人预测记录', prediction_id: prediction.prediction_id,
  };
}

export function researchChanges(hits: ResearchHit[], sources: Map<string, Change[]>, outcomes: Map<string, Change>) {
  const entries: ChangeEntry[] = [];
  for (const hit of hits) {
    const tracking = hit.tracking;
    if (!tracking || tracking.paused) continue;
    const seen = new Set(tracking.read);
    const predictions = hit.prediction_ids.map((id) => outcomes.get(id)).filter((item): item is Change => !!item);
    for (const event of [...(sources.get(tracking.symbol) ?? []), ...predictions, ...(tracking.saved ?? [])]) {
      const time = Date.parse(event.published_at);
      if (seen.has(event.id) || !Number.isFinite(time) || time <= tracking.since || time > Date.now()) continue;
      seen.add(event.id);
      entries.push({ hit, event, later: tracking.later.includes(event.id) });
    }
  }
  return entries.sort((a, b) => Date.parse(b.event.published_at) - Date.parse(a.event.published_at));
}
