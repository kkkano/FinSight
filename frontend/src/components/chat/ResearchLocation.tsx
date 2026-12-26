import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { apiClient } from '../../api/client';
import { sessionBelongsToIdentity } from '../../store/sessionIdentity';
import { useStore } from '../../store/useStore';
import type { Message } from '../../types';
import styles from './ChatDesign.module.css';

export function ResearchLocation({ reportId }: { reportId?: string | null }) {
  const { key, search } = useLocation();
  const owner = useStore((state) => state.authIdentity?.userId);
  const [status, setStatus] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams(search);
    const session = params.get('session');
    const messageId = params.get('message');
    const index = params.has('index') ? Number(params.get('index')) : -1;
    setStatus('');
    if (!owner || (!reportId && !session)) return;
    const controller = new AbortController();
    const initialSession = useStore.getState().sessionId;
    let expectedSession = initialSession;
    const stillHere = (id: string) => !controller.signal.aborted && useStore.getState().sessionId === id
      && useStore.getState().authIdentity?.userId === owner;
    let frame = 0;
    let highlight: HTMLElement | null = null;
    let timer = 0;
    async function locate() {
      setStatus('正在定位原文…');
      const replay = reportId ? await apiClient.getReportReplay({ reportId }, controller.signal) : null;
      if (!stillHere(initialSession)) {
        if (!controller.signal.aborted) setStatus('');
        return;
      }
      const target = replay?.session_id || session;
      const state = useStore.getState();
      if (!target || !sessionBelongsToIdentity(target, state.authIdentity)) throw new Error();
      expectedSession = target;
      const loaded = await state.selectConversation(target, true);
      if (!stillHere(target)) {
        if (!controller.signal.aborted) setStatus('');
        return;
      }
      const current = useStore.getState();
      const rows = loaded ?? (current.isChatLoading ? current.messages : []);
      const match = (m: Message) => reportId
        ? m.role === 'assistant' && (m.report?.report_id === reportId || (m.runId && m.runId === replay?.trace_digest?.run_id))
        : m.id === messageId;
      const item = reportId || messageId ? rows.find(match) : rows.filter((m) => m.id !== 'welcome')[index];
      if (!item && (reportId || messageId || index !== -1 || !rows.length)) throw new Error();
      setStatus('');
      if (!item) return;
      frame = requestAnimationFrame(() => {
        if (!stillHere(target)) return;
        highlight = document.getElementById(`message-${item.id}`);
        if (!highlight) { setStatus('无法定位原文'); return; }
        highlight.scrollIntoView({ block: 'start' });
        highlight.tabIndex = -1;
        highlight.focus({ preventScroll: true });
        highlight.classList.add(styles.highlight);
        timer = window.setTimeout(() => highlight?.classList.remove(styles.highlight), 2400);
      });
    }
    void locate().catch(() => {
      if (!controller.signal.aborted) setStatus(stillHere(expectedSession) ? '原文已移除或暂时无法读取' : '');
    });
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      highlight?.classList.remove(styles.highlight);
    };
  }, [owner, key, search, reportId, attempt]);

  if (!status) return null;
  return <div role="status" className="flex flex-wrap items-center gap-3 bg-t-bg-2 px-5 py-2 text-sm text-t-text2">
    {status}
    {status !== '正在定位原文…' && <>
      <button type="button" onClick={() => setAttempt((n) => n + 1)} className="text-t-accent">重试</button>
      {reportId && <Link className="text-t-accent" to={`/history?report=${encodeURIComponent(reportId)}`}>单独阅读报告</Link>}
      <Link className="text-t-accent" to="/history">全部研究</Link>
    </>}
  </div>;
}
