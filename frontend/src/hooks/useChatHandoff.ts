import { useCallback } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router-dom';

import { safeSessionStorageGet, safeSessionStorageSet } from '../store/storage';
import { useStore } from '../store/useStore';
import type { ChatHandoff } from '../types/chatHandoff';

const SYMBOL_PATTERN = /^(?=.{1,32}$)(?:\^[A-Z0-9][A-Z0-9.-]*|[A-Z0-9][A-Z0-9.-]*(?:=[A-Z])?)$/;

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function normalizeSymbol(value: string | undefined): string | undefined {
  const normalized = String(value ?? '').trim().toUpperCase();
  return normalized && SYMBOL_PATTERN.test(normalized) ? normalized : undefined;
}

function normalizeSourceTab(value: string | undefined): string | undefined {
  const normalized = String(value ?? '').trim();
  return normalized && normalized.length <= 64 && !hasControlCharacter(normalized)
    ? normalized
    : undefined;
}

const guestDraftKey = 'finsight:guest-research:';

export function restoreGuestHandoff(id: string): ChatHandoff | null {
  const key = guestDraftKey + id;
  const value = safeSessionStorageGet(key);
  if (!value) return null;
  safeSessionStorageSet(key, '');
  try {
    const saved = JSON.parse(value);
    if (Date.now() - saved.createdAt < 30 * 60_000 && saved.handoff?.sourceView !== 'research') return saved.handoff;
  } catch { return null; }
  return null;
}

export function applyChatHandoff(handoff: ChatHandoff) {
  const state = useStore.getState();
  const draft = handoff.draft.trim();
  const activeSymbol = normalizeSymbol(handoff.activeSymbol);
  if (handoff.targetSession && state.sessionId !== handoff.targetSession) {
    state.selectConversation(handoff.targetSession);
    if (useStore.getState().sessionId !== handoff.targetSession) return false;
  }
  const target = useStore.getState();
  const pending = target.pendingChatHandoffContextBySession[target.sessionId];
  const context = {
    sessionId: target.sessionId, activeSymbol,
    sourceView: handoff.sourceView,
    sourceTab: normalizeSourceTab(handoff.sourceTab),
    selectedMetric: handoff.selectedMetric,
    timeRange: handoff.timeRange,
    dataRefs: handoff.dataRefs,
    selections: handoff.selections,
    reference: handoff.reference,
    referenceLabel: handoff.referenceLabel,
  };
  if (pending && target.draft === draft && JSON.stringify(pending) === JSON.stringify(context)) return true;
  if (target.isChatLoading || pending || (target.draft.trim() && target.draft !== draft)
      || (!handoff.targetSession && target.messages.some((message) => message.id !== 'welcome'))) {
    target.startNewChat();
  }
  const { sessionId, setDraft, setPendingChatHandoffContext } = useStore.getState();
  setDraft(draft);
  setPendingChatHandoffContext(sessionId, { ...context, sessionId });
  return true;
}

export function performChatHandoff(handoff: ChatHandoff, navigate: NavigateFunction): boolean {
  if (!handoff.draft?.trim()) return false;
  if (!useStore.getState().authIdentity?.userId) {
    const id = crypto.randomUUID();
    if (safeSessionStorageSet(guestDraftKey + id, JSON.stringify({ handoff, createdAt: Date.now() }))) {
      navigate(`/chat?handoff=${id}`);
    } else {
      navigate('/chat');
    }
    return true;
  }
  if (!applyChatHandoff(handoff)) return false;
  navigate({ pathname: '/chat', search: '' });
  return true;
}

export function useChatHandoff(): (handoff: ChatHandoff) => boolean {
  const navigate = useNavigate();
  return useCallback(
    (handoff: ChatHandoff) => performChatHandoff(handoff, navigate),
    [navigate],
  );
}
