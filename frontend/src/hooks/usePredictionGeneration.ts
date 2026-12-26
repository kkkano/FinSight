import { useCallback, useEffect, useRef, useState } from 'react';

import {
  describePredictionFailure,
  toPredictionFailure,
  type PredictionFailure,
  type PredictionRunView,
} from '../api/domains/predictions';
import { apiClient } from '../api/client';
import { useStore } from '../store/useStore';
import type { MessageRef } from './useResearchLibrary';

export const PREDICTION_POLL_INTERVAL_MS = 1_500;
export const PREDICTION_POLL_BUDGET_MS = 185_000;

const TERMINAL_STATUSES = new Set<PredictionRunView['status']>([
  'succeeded',
  'unavailable',
  'failed',
  'cancelled',
]);

type PollOptions = {
  signal?: AbortSignal;
  intervalMs?: number;
  budgetMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  getRun?: (runId: string, signal?: AbortSignal) => Promise<PredictionRunView>;
};

function abortError(): DOMException {
  return new DOMException('Prediction polling aborted', 'AbortError');
}

export function predictionPollDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(abortError());
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function pollPredictionRun(
  initialRun: PredictionRunView,
  options: PollOptions = {},
): Promise<PredictionRunView> {
  if (TERMINAL_STATUSES.has(initialRun.status)) return initialRun;

  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? predictionPollDelay;
  const getRun = options.getRun ?? apiClient.getPredictionRun;
  const deadline = now() + (options.budgetMs ?? PREDICTION_POLL_BUDGET_MS);
  let current = initialRun;

  while (now() < deadline) {
    if (options.signal?.aborted) throw abortError();
    await sleep(options.intervalMs ?? PREDICTION_POLL_INTERVAL_MS, options.signal);
    current = await getRun(initialRun.id, options.signal);
    if (TERMINAL_STATUSES.has(current.status)) return current;
  }

  return current;
}

export type PredictionGenerationState = {
  phase: 'idle' | 'submitting' | 'polling' | 'succeeded' | 'failed' | 'timed_out';
  run: PredictionRunView | null;
  failure: PredictionFailure | null;
};

const INITIAL_STATE: PredictionGenerationState = {
  phase: 'idle',
  run: null,
  failure: null,
};

export function usePredictionGeneration(
  symbol: string,
  onSucceeded?: (predictionId: string) => void,
) {
  const [state, setState] = useState<PredictionGenerationState>(INITIAL_STATE);
  const [reused, setReused] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const pendingRunId = useRef<string | null>(null);
  const onSucceededRef = useRef(onSucceeded);
  const userId = useStore((store) => store.authIdentity?.userId);
  const normalizedSymbol = symbol.trim().toUpperCase();
  const storageKey = `finsight:prediction-run:${userId || 'anonymous'}:${normalizedSymbol}`;

  useEffect(() => {
    onSucceededRef.current = onSucceeded;
  }, [onSucceeded]);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    pendingRunId.current = null;
    setState(INITIAL_STATE);
    setReused(false);
  }, []);

  const rememberRun = useCallback((runId: string | null) => {
    const previous = pendingRunId.current;
    pendingRunId.current = runId;
    try {
      if (runId) localStorage.setItem(storageKey, runId);
      else if (localStorage.getItem(storageKey) === previous) localStorage.removeItem(storageKey);
    } catch {
      // 存储不可用时仍可以在当前页面追踪该运行。
    }
  }, [storageKey]);

  const handleFailure = useCallback((error: unknown) => {
    const failure = toPredictionFailure(error);
    if (failure.status === 404 || failure.code === 'prediction_run_not_found') rememberRun(null);
    const phase = pendingRunId.current ? 'timed_out' : 'failed';
    setState((previous) => ({ ...previous, phase, failure }));
  }, [rememberRun]);

  const followRun = useCallback(async (initialRun: PredictionRunView, controller: AbortController) => {
    rememberRun(TERMINAL_STATUSES.has(initialRun.status) ? null : initialRun.id);
    setState({ phase: 'polling', run: initialRun, failure: null });
    const run = await pollPredictionRun(initialRun, { signal: controller.signal });
    if (controller.signal.aborted) return null;
    if (TERMINAL_STATUSES.has(run.status)) rememberRun(null);
    if (!TERMINAL_STATUSES.has(run.status)) {
      setState({ phase: 'timed_out', run, failure: {
        code: 'prediction_status_timeout', message: '还没收到最终结果，可以刷新查看进度。', status: null,
      } });
    } else if (run.status === 'succeeded' && run.prediction_id) {
      setState({ phase: 'succeeded', run, failure: null });
      onSucceededRef.current?.(run.prediction_id);
    } else {
      setState({ phase: 'failed', run, failure: describePredictionFailure(run.failure_code, run.failure_detail) });
    }
    return run;
  }, [rememberRun]);

  const resume = useCallback(async () => {
    let runId = pendingRunId.current;
    if (!runId) {
      try { runId = localStorage.getItem(storageKey); } catch { return null; }
    }
    if (!runId || !userId || useStore.getState().authIdentity?.userId !== userId) return null;
    pendingRunId.current = runId;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState((previous) => ({ ...previous, phase: 'polling', failure: null }));
    try {
      const run = await apiClient.getPredictionRun(runId, controller.signal);
      if (controller.signal.aborted) return null;
      if (run.id !== runId || run.symbol !== normalizedSymbol) {
        rememberRun(null);
        throw new Error('任务与当前标的不一致，请重新选择。');
      }
      return await followRun(run, controller);
    } catch (error) {
      if (!controller.signal.aborted) handleFailure(error);
      return null;
    }
  }, [followRun, handleFailure, normalizedSymbol, rememberRun, storageKey, userId]);

  useEffect(() => {
    reset();
    void resume();
    return reset;
  }, [reset, resume]);

  const generate = useCallback(async (reference?: MessageRef) => {
    if (!normalizedSymbol || !userId || useStore.getState().authIdentity?.userId !== userId) return null;

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ phase: 'submitting', run: null, failure: null });

    try {
      const created = await apiClient.generatePrediction(normalizedSymbol, controller.signal, reference);
      if (controller.signal.aborted) return null;
      setReused(created.idempotent_reuse);
      return await followRun(created.run, controller);
    } catch (error) {
      if (controller.signal.aborted) return null;
      handleFailure(error);
      return null;
    }
  }, [normalizedSymbol, followRun, handleFailure, userId]);

  return {
    ...state,
    reused: reused || state.run?.provider_attempts === 0 && state.phase === 'succeeded',
    generate,
    resume,
    reset,
    isGenerating: state.phase === 'submitting' || state.phase === 'polling',
  };
}
