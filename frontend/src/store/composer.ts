import type { StateCreator } from 'zustand';
import type { AppState } from './stateTypes';
import type { PendingChatHandoffContext } from '../types/chatHandoff';
import { sessionBelongsToIdentity } from './sessionIdentity';
import { safeSessionStorageGet, safeSessionStorageSet } from './storage';

const draftKey = (owner: string) => `finsight:composer:${owner}`;

export function restoreComposer(owner: string, sessionId: string) {
  const draftBySession: AppState['draftBySession'] = {};
  const pendingChatHandoffContextBySession: AppState['pendingChatHandoffContextBySession'] = {};
  const value = owner && safeSessionStorageGet(draftKey(owner));
  if (value) {
    try {
      const items = JSON.parse(value);
      if (Array.isArray(items)) for (const item of items) {
        if (!sessionBelongsToIdentity(item?.id, { userId: owner, email: null })) continue;
        if (typeof item.draft === 'string') draftBySession[item.id] = item.draft;
        if (item.context?.sessionId === item.id) pendingChatHandoffContextBySession[item.id] = item.context;
      }
    } catch { /* 旧缓存无法解析时保留空草稿。 */ }
  }
  return { draft: draftBySession[sessionId] || '', draftBySession, pendingChatHandoffContextBySession };
}

export function persistComposer(state: AppState, prev: AppState) {
  const owner = state.authIdentity?.userId;
  if (!owner || (state.draftBySession === prev.draftBySession
    && state.pendingChatHandoffContextBySession === prev.pendingChatHandoffContextBySession)) return;
  const keys = new Set([...Object.keys(state.draftBySession), ...Object.keys(state.pendingChatHandoffContextBySession)]);
  const saved = [...keys].filter((id) => sessionBelongsToIdentity(id, state.authIdentity))
    .map((id) => ({ id, draft: state.draftBySession[id], context: state.pendingChatHandoffContextBySession[id] }))
    .filter((item) => item.draft || item.context);
  safeSessionStorageSet(draftKey(owner), JSON.stringify(saved));
}

export type ComposerSlice = Pick<AppState, "draft" | "draftBySession" | "pendingChatHandoffContextBySession" | "setDraft" | "setPendingChatHandoffContext" | "takePendingChatHandoffContext">;

export const createComposerSlice: StateCreator<AppState, [], [], ComposerSlice> = (set) => ({
draft: '',

draftBySession: {},

pendingChatHandoffContextBySession: {},

setDraft: (text) =>
    set((state) => ({
      draft: text,
      draftBySession: {
        ...state.draftBySession,
        [state.sessionId]: text,
      },
    })),

setPendingChatHandoffContext: (sessionId, value) =>
    set((state) => {
      const normalized = String(sessionId || '').trim();
      if (
        !normalized
        || value.sessionId !== normalized
        || !sessionBelongsToIdentity(normalized, state.authIdentity)
      ) return {};
      return {
        pendingChatHandoffContextBySession: {
          ...state.pendingChatHandoffContextBySession,
          [normalized]: value,
        },
      };
    }),

takePendingChatHandoffContext: (sessionId) => {
    const normalized = String(sessionId || '').trim();
    if (!normalized) return undefined;
    let taken: PendingChatHandoffContext | undefined;
    set((state) => {
      if (!sessionBelongsToIdentity(normalized, state.authIdentity)) return {};
      const candidate = state.pendingChatHandoffContextBySession[normalized];
      if (!candidate || candidate.sessionId !== normalized) return {};
      taken = candidate;
      const next = { ...state.pendingChatHandoffContextBySession };
      delete next[normalized];
      return { pendingChatHandoffContextBySession: next };
    });
    return taken;
  }
});
