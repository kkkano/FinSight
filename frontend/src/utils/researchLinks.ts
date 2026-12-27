import type { MessageRef, ResearchHit } from '../hooks/useResearchLibrary';
import type { ResearchReference } from '../types/chatHandoff';

export function researchLink(ref: ResearchReference | Pick<MessageRef, 'kind' | 'session_id' | 'message_id'>) {
  if (ref.kind === 'prediction') return `/history?view=predictions&prediction=${encodeURIComponent(ref.prediction_id)}`;
  if (ref.kind === 'report') return `/history?report=${encodeURIComponent(ref.report_id)}`;
  return `/chat?${new URLSearchParams({ session: ref.session_id, message: ref.message_id })}`;
}

export function hitReference(hit: ResearchHit): MessageRef {
  return { kind: 'message', session_id: hit.session_id, message_id: hit.message_id ?? '', run_id: hit.run_id ?? undefined };
}

export function hitLink(hit: ResearchHit) {
  if (hit.message_id) return researchLink(hitReference(hit));
  return `/chat?${new URLSearchParams({ session: hit.session_id, index: String(hit.message_index) })}`;
}

export function updateQuestion(focus?: string) {
  return `请对照上次研究${focus ? `，重点检查「${focus}」` : ''}。保留当时的假设和数据时点，核对之后的新证据，说明哪些结论仍成立、哪些需要修正，以及下一步该验证什么。`;
}

export function defaultTrackingFocus(answerContent: string | undefined, question: string): string {
  const fallback = question.trim().slice(0, 180);
  if (!answerContent) return fallback;
  const cleaned = answerContent.replace(/\r/g, '');
  const match = cleaned.match(
    /(?:^|\n)\s*\*{0,2}(?:下一次|下次)(?:要|值得|需要)?验证(?:判断|的问题)?\*{0,2}\s*[：:]\s*(.+)/,
  );
  if (!match?.[1]) return fallback;
  const extracted = match[1]
    .replace(/\*\*/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s*\[\d+\]/g, '')
    .trim();
  return extracted ? extracted.slice(0, 200) : fallback;
}

export const plainPreview = (text: string): string =>
  text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[S\d+\]/g, '')
    .replace(/^\|[\t :|-]+\|[\t ]*$/gm, '')
    .replace(/^\|(.+)$/gm, (_, cells: string) => cells.split('|').map((cell) => cell.trim()).filter(Boolean).join(' · '))
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
