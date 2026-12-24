import { useState } from 'react';
import { Loader2, MessageSquare, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useStore, type ConversationSummary } from '../../store/useStore';
import { conversationStatus, groupConversations } from '../../utils/conversationHistory';
import { ConversationDeleteDialog } from './ConversationDeleteDialog';

const plainPreview = (text: string): string =>
  text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export function ConversationHistoryPanel() {
  const navigate = useNavigate();
  const conversations = useStore((state) => state.conversationSummaries);
  const chatLoadingBySession = useStore((state) => state.chatLoadingBySession);
  const listStatus = useStore((state) => state.conversationListStatus);
  const refresh = useStore((state) => state.refreshConversationSummaries);
  const [query, setQuery] = useState('');
  const [ticker, setTicker] = useState('');
  const [status, setStatus] = useState('');
  const [deleting, setDeleting] = useState<ConversationSummary | null>(null);
  const tickers = [...new Set(conversations.flatMap((item) => item.tickers ?? []))].sort();
  const resolvedStatus = (item: ConversationSummary) => {
    const liveLoading = chatLoadingBySession[item.sessionId];
    if (liveLoading) return { value: 'running', label: '进行中' };
    if (liveLoading === false && item.runStatus === 'running') return { value: 'saved', label: '已保存' };
    return conversationStatus(item);
  };
  const groups = groupConversations(conversations.filter((item) =>
    (!query || `${item.title} ${item.lastMessagePreview} ${(item.tickers ?? []).join(' ')}`.toLowerCase().includes(query.toLowerCase()))
    && (!ticker || item.tickers?.includes(ticker)) && (!status || resolvedStatus(item).value === status)));
  const control = 'h-9 rounded-lg border border-t-border bg-t-surface px-3 text-sm text-t-text2 transition-colors focus:border-t-accent focus:outline-none';
  const statusTone = (value: string) => {
    if (value === 'completed') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
    if (value === 'partial') return 'border-t-warning/35 bg-t-warning/10 text-t-warning';
    if (value === 'failed') return 'border-fin-danger/35 bg-fin-danger/10 text-fin-danger';
    if (value === 'running') return 'border-t-accent/35 bg-t-accent/10 text-t-accent';
    return 'border-t-border bg-t-bg2 text-t-text3';
  };
  return <section className="mx-auto w-full max-w-[var(--t-shell-max,1024px)]">
    <div className="mb-6 flex flex-wrap items-center gap-3">
      <label className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-t-border bg-t-surface px-3 transition-colors focus-within:border-t-accent">
        <Search size={15} className="text-t-text3" /><input className="h-9 min-w-0 flex-1 border-0 bg-transparent text-sm text-t-text outline-none"
          aria-label="搜索对话" placeholder="搜索标题、标的或对话内容" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <select className={control} aria-label="按标的筛选对话" value={ticker} onChange={(event) => setTicker(event.target.value)}>
        <option value="">全部标的</option>{tickers.map((item) => <option key={item}>{item}</option>)}
      </select>
      <select className={control} aria-label="按状态筛选对话" value={status} onChange={(event) => setStatus(event.target.value)}>
        <option value="">全部状态</option><option value="completed">完成</option><option value="partial">部分完成</option>
        <option value="failed">失败</option><option value="running">进行中</option><option value="saved">已保存</option>
      </select>
    </div>
    {listStatus === 'loading' && <p role="status" className="my-3 text-sm text-t-text3">正在同步历史对话…</p>}
    {listStatus === 'error' && <div role="alert" className="my-3 flex items-center gap-2 text-sm text-t-text2">
      <span>未能读取服务器上的对话。</span>
      <button type="button" onClick={() => void refresh()} className="flex items-center gap-1 rounded px-2 py-1 hover:bg-t-hover">
        <RefreshCw size={14} aria-hidden="true" />重试
      </button>
    </div>}
    {!groups.length && listStatus !== 'loading' && listStatus !== 'error' && <div className="flex min-h-56 flex-col items-center justify-center gap-3 text-sm text-t-text3"><MessageSquare size={24} />
      {query || ticker || status ? '没找到相关对话，换个关键词试试。' : '还没有对话。问个问题试试？'}</div>}
    {groups.map((group) => <section key={group.label} className="mb-6">
      <h2 className="mb-2 px-2.5 text-xs font-medium text-t-text3">{group.label}</h2>
      <div className="divide-y divide-t-divider rounded-xl border border-t-border bg-t-surface/70 overflow-hidden">
      {group.items.map((item) => {
        const itemStatus = resolvedStatus(item);
        return <article key={item.sessionId} className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-t-hover" data-testid="history-conversation">
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { useStore.getState().selectConversation(item.sessionId); navigate('/chat'); }}>
          <div className="flex flex-wrap items-center gap-2"><span className="truncate text-[14px] font-medium text-t-text">{item.title}</span>
            {(item.tickers ?? []).map((symbol) => <span key={symbol} className="num rounded border border-t-border bg-t-bg2 px-1.5 py-0.5 text-[11px] text-t-text2">{symbol}</span>)}</div>
          {item.lastMessagePreview ? <p className="mt-1 truncate text-xs text-t-text3">{plainPreview(item.lastMessagePreview)}</p> : null}
          <div className="mt-1.5 flex items-center gap-2.5 text-xs text-t-text3"><time className="tabular-nums" dateTime={new Date(item.updatedAt).toISOString()}>
            {new Date(item.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}</time>
            <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusTone(itemStatus.value)}`}>{itemStatus.value === 'running' && <Loader2 size={11} className="animate-spin" aria-hidden="true" />}{itemStatus.label}</span></div>
        </button>
        <button type="button" aria-label={`删除对话 ${item.title}`} className="rounded-md p-2 text-t-text3 opacity-0 transition-opacity hover:bg-fin-danger/10 hover:text-fin-danger group-hover:opacity-100 focus:opacity-100 max-lg:opacity-100"
          onClick={() => setDeleting(item)}><Trash2 size={14} /></button>
      </article>;
      })}
      </div>
    </section>)}
    <ConversationDeleteDialog title={deleting?.title ?? null} onCancel={() => setDeleting(null)} onConfirm={() => {
      if (deleting) useStore.getState().deleteConversation(deleting.sessionId); setDeleting(null);
    }} />
  </section>;
}
