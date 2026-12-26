import { useState } from 'react';
import { ArrowUpRight, Bell, ChevronDown, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useChatHandoff } from '../../hooks/useChatHandoff';
import { useTrackingChange, type MessageRef, type Tracking } from '../../hooks/useResearchLibrary';
import { useStore } from '../../store/useStore';
import { researchLink, updateQuestion } from '../../utils/researchLinks';
import type { Message } from '../../types';
import { observedMessageTickers } from '../RightPanel.utils';
import { PredictionAction } from './PredictionAction';

export function FollowQuestion({ reference, symbols, initial, question, onSaved }: {
  reference: MessageRef; symbols: string[]; initial?: Tracking | null; question: string; onSaved?: () => void;
}) {
  const [focus, setFocus] = useState(initial?.focus || question.slice(0, 180));
  const [symbol, setSymbol] = useState(initial?.symbol || symbols[0] || '');
  const mutation = useTrackingChange();
  const control = 'rounded-lg border border-t-border bg-t-surface px-3 py-2 text-sm text-t-text';
  return <form className="my-2 flex w-full flex-wrap items-center gap-2 rounded-xl border border-t-line bg-t-bg2 p-3" onSubmit={(event) => {
    event.preventDefault();
    mutation.mutate({ ref: reference, changes: { action: 'follow', symbol: symbol.trim().toUpperCase(), focus: focus.trim() } }, { onSuccess: onSaved });
  }}>
    {symbols.length ? <select className={control} aria-label="跟踪标的" value={symbol} onChange={(e) => setSymbol(e.target.value)}>
      {symbols.map((item) => <option key={item}>{item}</option>)}
    </select> : <input required className={`${control} w-28`} aria-label="跟踪标的" placeholder="股票代码" maxLength={24} value={symbol} onChange={(e) => setSymbol(e.target.value)} />}
    <input className={`${control} min-w-36 flex-1`} required maxLength={200} aria-label="跟踪问题" placeholder="关注的指标或假设" value={focus} onChange={(e) => setFocus(e.target.value)} />
    <button type="submit" className="design-ghost design-primary" disabled={!focus.trim() || !symbol.trim() || mutation.isPending}>保存跟踪</button>
    {mutation.isSuccess && <Link className="text-xs text-t-accent" to="/history?view=tracking">已跟踪 · 管理</Link>}
    {mutation.isError && <p role="alert" className="text-xs text-fin-danger">保存失败，请检查标的与原回答后重试。</p>}
  </form>;
}

export function ResearchActions({ message }: { message: Message }) {
  const sessionId = useStore((s) => s.sessionId);
  const question = useStore((s) => s.messages.find((item) => item.id === message.replyTo)?.content);
  const handoff = useChatHandoff();
  const reference: MessageRef = { kind: 'message', session_id: sessionId, message_id: message.id, run_id: message.runId };
  const symbols = observedMessageTickers(message);
  const [showFollow, setShowFollow] = useState(false);
  const [showPrediction, setShowPrediction] = useState(false);
  const [symbol, setSymbol] = useState(symbols[0]);
  const ask = (draft: string) => handoff({
    draft, targetSession: sessionId, sourceView: 'research', reference,
    referenceLabel: `原回答 · ${question?.slice(0, 55) || new Date(message.timestamp).toLocaleDateString()}`,
    activeSymbol: symbols.length === 1 ? symbols[0] : undefined,
  });
  return <section className="flex flex-col gap-2.5 text-[13px] text-t-text2" aria-label="继续研究">
    {message.researchRef && <Link className="w-fit text-t-accent" to={researchLink(message.researchRef)}>查看引用的{message.researchRef.kind === 'prediction' ? '原判断' : '原研究'}</Link>}
    {!!message.followups?.length && <div className="flex flex-wrap gap-2">
      {message.followups.slice(0, 3).map((text) => <button type="button" key={text} className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-xl border border-t-line bg-t-bg2 px-3 py-2 text-left text-sm leading-5 transition-colors hover:border-t-accent/40 hover:text-t-accent [@media(pointer:coarse)]:min-h-11" onClick={() => ask(text)}>
        <span className="break-words [overflow-wrap:anywhere]">{text}</span><ArrowUpRight size={14} className="shrink-0 text-t-text3" />
      </button>)}
    </div>}
    <div className="flex flex-wrap items-center gap-2 [&>button]:inline-flex [&>button]:min-h-9 [&>button]:items-center [&>button]:gap-1.5 [&>button]:rounded-lg [&>button]:px-2.5 [&>button]:transition-colors [@media(pointer:coarse)]:[&>button]:min-h-11">
      <button type="button" className="border border-t-accent/20 bg-t-accent/10 font-medium text-t-accent hover:bg-t-accent/15" onClick={() => ask(updateQuestion())}><RefreshCw size={14} />更新这条研究</button>
      <button type="button" className="border border-t-line bg-t-surface hover:text-t-accent aria-expanded:border-t-accent/50 aria-expanded:text-t-accent" aria-expanded={showFollow} onClick={() => setShowFollow(!showFollow)}><Bell size={14} />跟踪这个问题</button>
      {!!symbols.length && <button type="button" className="text-t-text3 hover:bg-t-bg2 hover:text-t-text aria-expanded:text-t-accent" aria-expanded={showPrediction} onClick={() => setShowPrediction(!showPrediction)}>日线预测<ChevronDown size={13} className={showPrediction ? 'rotate-180' : ''} /></button>}
    </div>
    {showFollow && <FollowQuestion reference={reference} symbols={symbols} question={question || ''} />}
    {showPrediction && <div className="flex flex-wrap items-center gap-2">
      {symbols.length > 1 && <select className="rounded bg-t-surface p-2" aria-label="预测标的" value={symbol} onChange={(e) => setSymbol(e.target.value)}>{symbols.map((item) => <option key={item}>{item}</option>)}</select>}
      <PredictionAction key={symbol} symbol={symbol} reference={reference} />
    </div>}
  </section>;
}
