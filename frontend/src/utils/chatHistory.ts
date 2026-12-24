import type { Message } from '../types';

const FAILED_HISTORY_STATUSES = new Set(['failed', 'interrupted', 'persistence_failed', 'cancelled']);

/** 过滤欢迎占位、加载中及失败/不可用消息，避免异常记录污染跨轮上下文。 */
export function isValidHistoryMessage(message: Message): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') return false;
  if (message.id === 'welcome' || message.id.startsWith('unanswered:')) return false;
  if (message.isLoading === true) return false;
  if (!message.content?.trim()) return false;
  if (message.error) return false;
  if (message.runStatus && FAILED_HISTORY_STATUSES.has(message.runStatus)) return false;
  if (message.answerStatus === 'unavailable') return false;
  return true;
}
