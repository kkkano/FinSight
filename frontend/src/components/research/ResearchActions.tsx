import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Bell, Download, Ellipsis, RefreshCw, Target, Trash2, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useChatHandoff } from '../../hooks/useChatHandoff';
import { useTrackingChange, type MessageRef, type Tracking } from '../../hooks/useResearchLibrary';
import { useStore } from '../../store/useStore';
import { defaultTrackingFocus, researchLink, updateQuestion } from '../../utils/researchLinks';
import type { Message } from '../../types';
import { MESSAGE_ACTION_LABELS } from '../chatMessageActions';
import styles from '../chat/ChatDesign.module.css';
import { ReportArchiveLink } from '../common/ReportArchiveLink';
import { observedMessageTickers } from '../RightPanel.utils';
import { PredictionAction } from './PredictionAction';

export function FollowQuestion({ reference, symbols, initial, question, answerContent, onSaved }: {
  reference: MessageRef; symbols: string[]; initial?: Tracking | null; question: string; answerContent?: string; onSaved?: () => void;
}) {
  const [focus, setFocus] = useState(initial?.focus || defaultTrackingFocus(answerContent, question));
  const [symbol, setSymbol] = useState(initial?.symbol || symbols[0] || '');
  const mutation = useTrackingChange();
  const control = 'max-w-full rounded-lg border border-t-border bg-t-surface px-3 py-2 text-sm text-t-text [@media(pointer:coarse)]:min-h-11';
  return <form className="my-2 flex w-full min-w-0 flex-wrap items-center gap-2 rounded-xl border border-t-line bg-t-bg2 p-3" onSubmit={(event) => {
    event.preventDefault();
    mutation.mutate({ ref: reference, changes: { action: 'follow', symbol: symbol.trim().toUpperCase(), focus: focus.trim() } }, { onSuccess: onSaved });
  }}>
    {symbols.length ? <select className={control} aria-label="跟踪标的" value={symbol} onChange={(e) => setSymbol(e.target.value)}>
      {symbols.map((item) => <option key={item}>{item}</option>)}
    </select> : <input required className={`${control} w-28`} aria-label="跟踪标的" placeholder="股票代码" maxLength={24} value={symbol} onChange={(e) => setSymbol(e.target.value)} />}
    <input className={`${control} min-w-36 flex-1`} required maxLength={200} aria-label="跟踪问题" placeholder="关注的指标或假设" value={focus} onChange={(e) => setFocus(e.target.value)} />
    <button type="submit" className="design-ghost design-primary [@media(pointer:coarse)]:min-h-11" disabled={!focus.trim() || !symbol.trim() || mutation.isPending}>保存跟踪</button>
    {mutation.isSuccess && <Link className="text-xs text-t-accent" to="/history?view=tracking">已跟踪 · 管理</Link>}
    {mutation.isError && <p role="alert" className="text-xs text-fin-danger">保存失败，请检查标的与原回答后重试。</p>}
  </form>;
}

export function AnswerFooter({ message, children, onExport, onDelete }: {
  message: Message;
  children: ReactNode;
  onExport: () => void;
  onDelete: () => void;
}) {
  const owner = useStore((s) => s.authIdentity?.userId);
  const canResearch = Boolean(owner && message.content?.trim() && !message.error);
  const sessionId = useStore((s) => s.sessionId);
  const question = useStore((s) => s.messages.find((item) => item.id === message.replyTo)?.content);
  const handoff = useChatHandoff();
  const reference: MessageRef = { kind: 'message', session_id: sessionId, message_id: message.id, run_id: message.runId };
  const symbols = canResearch ? observedMessageTickers(message) : [];
  const menuId = useId();
  const more = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<'follow' | 'prediction' | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState('');
  const symbol = symbols.includes(selectedSymbol) ? selectedSymbol : symbols[0];
  const closePanel = () => {
    setPanel(null);
    more.current?.focus();
  };
  useEffect(() => {
    const element = panelRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    // 初次展开或表单变高时为输入框留出空间。用户滚走后不再拉回。
    let height = 0;
    const observer = new ResizeObserver(([entry]) => {
      const previousHeight = height;
      height = entry.contentRect.height;
      if (height <= previousHeight) return;
      if (previousHeight) {
        const { top } = element.getBoundingClientRect();
        if (top + previousHeight <= 0 || top >= window.innerHeight) return;
      }
      element.scrollIntoView({ block: 'nearest' });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [panel]);
  const ask = (draft: string) => handoff({
    draft, targetSession: sessionId, sourceView: 'research', reference,
    referenceLabel: `原回答 · ${question?.slice(0, 55) || new Date(message.timestamp).toLocaleDateString()}`,
    activeSymbol: symbols.length === 1 ? symbols[0] : undefined,
  });
  const dismiss = { popoverTarget: menuId, popoverTargetAction: 'hide' } as const;
  return <div className="flex flex-col gap-2.5 text-[13px] text-t-text2">
    {canResearch && message.researchRef && <Link className="w-fit text-t-accent" to={researchLink(message.researchRef)}>查看引用的{message.researchRef.kind === 'prediction' ? '原判断' : '原研究'}</Link>}
    {canResearch && !!message.followups?.length && <div className="flex flex-wrap gap-2">
      {message.followups.slice(0, 3).map((text) => <button type="button" key={text} className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-xl border border-t-line bg-t-bg2 px-3 py-2 text-left text-sm leading-5 transition-colors hover:border-t-accent/40 hover:text-t-accent [@media(pointer:coarse)]:min-h-11" onClick={() => ask(text)}>
        <span className="break-words [overflow-wrap:anywhere]">{text}</span><ArrowUpRight size={14} className="shrink-0 text-t-text3" />
      </button>)}
    </div>}
    <div role="group" aria-label="回答操作" className={styles.answerActions}>
      {children}
      <button ref={more} type="button" popoverTarget={menuId} aria-label="更多操作" title="更多操作"><Ellipsis size={18} /></button>
      <div id={menuId} popover="auto" className={styles.answerMenu} role="group" aria-label="更多回答操作">
        {canResearch && <>
          <button type="button" {...dismiss} onClick={() => ask(updateQuestion())}><RefreshCw size={15} />更新这条研究</button>
          <button type="button" {...dismiss} onClick={() => setPanel('follow')}><Bell size={15} />跟踪这个问题</button>
          {symbols.length > 0 && <button type="button" {...dismiss} onClick={() => setPanel('prediction')}><Target size={15} />日线预测</button>}
          <hr />
        </>}
        {message.report && !message.error && message.runStatus !== 'persistence_failed' && (
          <ReportArchiveLink reportId={message.report.report_id} quality={message.report.report_quality ?? message.report.meta?.report_quality} />
        )}
        <button type="button" {...dismiss} onClick={onExport}><Download size={15} />{MESSAGE_ACTION_LABELS.export}</button>
        <button type="button" {...dismiss} onClick={onDelete} className="text-fin-danger"><Trash2 size={15} />{MESSAGE_ACTION_LABELS.delete}</button>
      </div>
    </div>
    {canResearch && panel && <div ref={panelRef} tabIndex={-1} role="group" aria-label={panel === 'follow' ? '设置跟踪' : '设置预测'}
      className="flex scroll-mb-20 items-start gap-1 outline-none"
      onKeyDown={(event) => { if (event.key === 'Escape') closePanel(); }}>
      {panel === 'follow' ? <FollowQuestion reference={reference} symbols={symbols} question={question || ''} answerContent={message.content} />
        : symbol && <div className="flex min-w-0 flex-wrap items-center gap-2">
          {symbols.length > 1 && <select className="rounded bg-t-surface p-2" aria-label="预测标的" value={symbol} onChange={(e) => setSelectedSymbol(e.target.value)}>{symbols.map((item) => <option key={item}>{item}</option>)}</select>}
          <PredictionAction key={symbol} symbol={symbol} reference={reference} />
        </div>}
      <button type="button" className="grid size-9 shrink-0 place-items-center rounded-lg text-t-text3 hover:bg-t-hover hover:text-t-text [@media(pointer:coarse)]:size-11"
        aria-label="收起" onClick={closePanel}><X size={16} /></button>
    </div>}
  </div>;
}
