import { useState } from 'react';
import { ArrowUpRight, Loader2, MessageSquare, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useStore, type ConversationSummary } from '../../store/useStore';
import { conversationStatus, groupConversations } from '../../utils/conversationHistory';
import { hitLink, plainPreview } from '../../utils/researchLinks';
import { useListPosition, useResearchPage, useSearchTerm } from '../../hooks/useResearchLibrary';
import { ConversationDeleteDialog } from './ConversationDeleteDialog';
import { TickerLogo } from '../common/TickerLogo';

export function ConversationHistoryPanel() {
  const navigate = useNavigate();
  const conversations = useStore((state) => state.conversationSummaries);
  const chatLoadingBySession = useStore((state) => state.chatLoadingBySession);
  const listStatus = useStore((state) => state.conversationListStatus);
  const refresh = useStore((state) => state.refreshConversationSummaries);
  const [params, setParams] = useSearchParams();
  const query = params.get('q') || '';
  const ticker = params.get('symbol') || '';
  const status = params.get('status') || '';
  const cursor = Math.max(0, Number(params.get('cursor')) || 0);
  const term = useSearchTerm(query);
  const searching = Boolean(query.trim() || ticker || status);
  const results = useResearchPage({ q: term, symbol: ticker, status, cursor }, searching && term === query.trim());
  const listRef = useListPosition(searching ? term === query.trim() && !results.isLoading : listStatus !== 'loading');
  const filter = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (name !== 'cursor') next.delete('cursor');
    if (value) next.set(name, value); else next.delete(name);
    setParams(next, { replace: name !== 'cursor' });
  };
  const [deleting, setDeleting] = useState<ConversationSummary | null>(null);
  const tickers = [...new Set(conversations.flatMap((item) => item.tickers ?? []))].sort();
  const resolvedStatus = (item: ConversationSummary) => {
    const liveLoading = chatLoadingBySession[item.sessionId];
    if (liveLoading) return { value: 'running', label: '进行中' };
    if (liveLoading === false && item.runStatus === 'running') return { value: 'saved', label: '已保存' };
    return conversationStatus(item);
  };
  const groups = groupConversations(searching && !results.isError ? [] : conversations.filter((item) =>
    (!query || `${item.title} ${item.lastMessagePreview}`.toLowerCase().includes(query.toLowerCase()))
    && (!ticker || item.tickers?.includes(ticker)) && (!status || resolvedStatus(item).value === status)));
  const control = 'h-9 rounded-lg border border-t-border bg-t-surface px-3 text-sm text-t-text2 transition-colors focus:border-t-accent focus:outline-none max-sm:flex-1';
  const statusTone = (value: string) => {
    if (value === 'completed') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
    if (value === 'partial') return 'border-t-warning/35 bg-t-warning/10 text-t-warning';
    if (value === 'failed') return 'border-fin-danger/35 bg-fin-danger/10 text-fin-danger';
    if (value === 'running') return 'border-t-accent/35 bg-t-accent/10 text-t-accent';
    return 'border-t-border bg-t-bg2 text-t-text3';
  };
  return <section ref={listRef} className="mx-auto min-h-0 w-full max-w-[var(--t-shell-max,1024px)] flex-1 overflow-y-auto">
    <div className="mb-6 flex flex-wrap items-center gap-3">
      <label className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-t-border bg-t-surface px-3 transition-colors focus-within:border-t-accent max-sm:basis-full">
        <Search size={15} className="text-t-text3" /><input className="h-9 min-w-0 flex-1 border-0 bg-transparent text-sm text-t-text outline-none"
          maxLength={256} aria-label="搜索对话" placeholder="搜索标题、标的或对话内容" value={query} onChange={(event) => filter('q', event.target.value)} />
      </label>
      <select className={control} aria-label="按标的筛选对话" value={ticker} onChange={(event) => filter('symbol', event.target.value)}>
        <option value="">全部标的</option>{tickers.map((item) => <option key={item}>{item}</option>)}
      </select>
      <select className={control} aria-label="按状态筛选对话" value={status} onChange={(event) => filter('status', event.target.value)}>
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
    {searching && <div className="mb-5 divide-y divide-t-line overflow-hidden rounded-xl border border-t-border bg-t-surface">
      {results.isError && <button type="button" className="p-4 text-sm text-t-accent" onClick={() => void results.refetch()}>全文读取失败，当前仅匹配本地摘要。重试</button>}
      {(term !== query.trim() || results.isLoading) && <p className="p-4 text-sm text-t-text3" role="status">正在查找原文…</p>}
      {results.data?.items.map((item) => <Link className="group flex gap-3 p-4 transition-colors hover:bg-t-hover max-sm:p-3" key={hitLink(item)} to={hitLink(item)}>
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-t-bg2 text-t-text3">
          {item.symbols.length === 1 ? <TickerLogo symbol={item.symbols[0]} size={32} /> : <MessageSquare size={16} />}
        </span>
        <div className="min-w-0 flex-1 break-words">
          <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-t-text3">
            {!!item.symbols.length && <span className="num font-medium text-t-text2">{item.symbols.join(' / ')}</span>}
            <span className="rounded bg-t-bg2 px-1.5 py-0.5">{item.role === 'user' ? '提问' : '回答'}</span>
            <time>{new Date(item.timestamp).toLocaleString('zh-CN')}</time>
          </div>
          <p className="text-[15px] font-medium text-t-text group-hover:text-t-accent">{item.title}</p>
          <p className="mt-1 line-clamp-2 text-sm leading-6 text-t-text2">{plainPreview(item.snippet)}</p>
        </div>
        <ArrowUpRight size={16} className="shrink-0 text-t-text3 group-hover:text-t-accent" />
      </Link>)}
      {results.data && !results.data.items.length && <p className="py-8 text-center text-sm text-t-text3">没有匹配的对话</p>}
      {(cursor > 0 || results.data?.next_cursor) && <nav className="flex gap-3 p-3" aria-label="对话检索分页">
        <button type="button" className="design-ghost" disabled={!cursor} onClick={() => filter('cursor', String(Math.max(0, cursor - 20)))}>上一页</button>
        <button type="button" className="design-ghost" disabled={!results.data?.next_cursor} onClick={() => filter('cursor', String(results.data?.next_cursor))}>下一页</button>
      </nav>}
    </div>}
    {!searching && !groups.length && listStatus !== 'loading' && listStatus !== 'error' && <div className="flex min-h-56 flex-col items-center justify-center gap-3 text-sm text-t-text3"><MessageSquare size={24} />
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
