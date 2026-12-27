import { useEffect, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, Bell, Check, Clock3, CornerDownRight, FileText, GitCompare, History, Loader2, MessageSquare, Newspaper, RefreshCw, Target } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../../api/http';
import { apiClient } from '../../api/client';
import { bundledCompanyIcon } from '../../api/marketDirectory';
import type { components } from '../../api/schema';
import { useStore } from '../../store/useStore';
import { useChatHandoff } from '../../hooks/useChatHandoff';
import { RESEARCH_SYNC_INTERVAL_MS, useResearchPage, useTrackingChange, type ResearchHit } from '../../hooks/useResearchLibrary';
import {
  groupResearchChanges,
  homeResearchChanges,
  predictionChange,
  researchChanges,
  type Change,
  type ChangeEntry,
  type GroupedChange,
} from '../../utils/researchChanges';
import { hitLink, plainPreview, hitReference, researchLink, updateQuestion } from '../../utils/researchLinks';
import { FollowQuestion } from './ResearchActions';
import { TickerLogo } from '../common/TickerLogo';

// 新闻网关默认缓存五分钟。仅在跟踪视图可见时轮询，切回页面时补查过期数据。
const changeRefresh = { refetchInterval: 5 * 60_000, refetchOnWindowFocus: true };

const eventStyles = {
  filing: { icon: FileText, color: 'bg-t-accent/10 text-t-accent' },
  prediction: { icon: Target, color: 'bg-[var(--t-violet-soft)] text-[var(--t-violet)]' },
  news: { icon: Newspaper, color: 'bg-[var(--t-amber-soft)] text-[var(--t-amber)]' },
};

function ChangeRow({ hit, event, later, sharedFocus }: ChangeEntry & { sharedFocus: boolean }) {
  const handoff = useChatHandoff();
  const mutation = useTrackingChange();
  const tracking = hit.tracking!;
  const { icon: Icon, color } = eventStyles[event.kind];
  const change = (action: 'read' | 'later') => mutation.mutate({ ref: hitReference(hit), changes: {
    action, event: event.id, snapshot: action === 'later' ? event : undefined,
  } });
  const iconButton = 'inline-flex size-9 items-center justify-center rounded-lg text-t-text3 transition-colors hover:bg-t-hover hover:text-t-text disabled:opacity-50 [@media(pointer:coarse)]:size-11';
  return <article className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 text-sm text-t-text2 max-sm:px-3 max-sm:py-3">
    <div className="flex min-w-0 flex-1 basis-64 items-start gap-3 max-sm:gap-2.5">
      <span className={`mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-lg max-sm:size-8 ${color}`}><Icon size={18} /></span>
      <div className="min-w-0 break-words">
        <div className="font-medium leading-[22px] text-t-text">
          {event.prediction_id ? <Link className="hover:text-t-accent" to={researchLink({ kind: 'prediction', prediction_id: event.prediction_id })}>{event.title}</Link>
            : event.url ? <a className="hover:text-t-accent" href={event.url} rel="noreferrer" target="_blank">{event.title}<ArrowUpRight size={14} className="ml-1 inline text-t-text3" /></a> : event.title}
        </div>
        <p className="mt-1 text-xs leading-[18px] text-t-text3">{!sharedFocus && `${tracking.symbol} · `}{event.published_at.slice(0, 10)} · {event.source}
          {event.kind === 'news' && ' · 报道标题，待核实正文'}{later && ' · 稍后看'}</p>
        {!sharedFocus && <Link className="mt-1.5 flex items-center gap-1 text-xs hover:text-t-accent" to={hitLink(hit)}><CornerDownRight className="shrink-0" size={13} /><span className="truncate">{tracking.focus}</span></Link>}
      </div>
    </div>
    <div className="ml-auto flex items-center gap-1">
      <button type="button" className="mr-1 inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border border-t-accent/20 bg-t-accent/10 px-2.5 text-[13px] font-medium text-t-accent transition-colors hover:bg-t-accent/20 [@media(pointer:coarse)]:min-h-11" onClick={() => handoff({
        draft: `请核对 ${event.published_at.slice(0, 10)} 的变化「${event.title}」是否影响原判断。${updateQuestion(tracking.focus)}`,
        sourceView: 'research', activeSymbol: tracking.symbol, reference: hitReference(hit), referenceLabel: tracking.focus,
        selections: [{ type: event.kind === 'prediction' ? 'doc' : event.kind, id: event.id, title: event.title,
          source: event.source, url: event.url ?? undefined, ts: event.published_at }],
      })}><GitCompare size={14} />对照原判断</button>
      {!later && <button type="button" className={iconButton} aria-label="稍后看" title="稍后看" disabled={mutation.isPending} onClick={() => change('later')}><Clock3 size={16} /></button>}
      <button type="button" className={iconButton} aria-label="标为已读" title="标为已读" disabled={mutation.isPending} onClick={() => change('read')}><Check size={17} /></button>
    </div>
    {mutation.isError && <span role="alert">标记失败，请重试</span>}
  </article>;
}

function GroupedChangeRow({ group, sharedFocus }: { group: GroupedChange; sharedFocus: boolean }) {
  const handoff = useChatHandoff();
  const mutation = useTrackingChange();
  if (group.items.length === 1) {
    return <ChangeRow sharedFocus={sharedFocus} {...group.items[0]} />;
  }
  const { event, symbol, items } = group;
  const { icon: Icon, color } = eventStyles[event.kind];
  const iconButton = 'inline-flex size-8 items-center justify-center rounded-lg text-t-text3 transition-colors hover:bg-t-hover hover:text-t-text disabled:opacity-50 [@media(pointer:coarse)]:size-10';
  return <article className="px-4 py-3.5 text-sm text-t-text2 max-sm:px-3 max-sm:py-3">
    <div className="flex items-start gap-3 max-sm:gap-2.5">
      <span className={`mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-lg max-sm:size-8 ${color}`}><Icon size={18} /></span>
      <div className="min-w-0 flex-1 break-words">
        <div className="font-medium leading-[22px] text-t-text">
          {event.prediction_id ? <Link className="hover:text-t-accent" to={researchLink({ kind: 'prediction', prediction_id: event.prediction_id })}>{event.title}</Link>
            : event.url ? <a className="hover:text-t-accent" href={event.url} rel="noreferrer" target="_blank">{event.title}<ArrowUpRight size={14} className="ml-1 inline text-t-text3" /></a> : event.title}
        </div>
        <p className="mt-1 text-xs leading-[18px] text-t-text3">
          {symbol} · {event.published_at.slice(0, 10)} · {event.source}
          {event.kind === 'news' && ' · 报道标题，待核实正文'} · 关联 {items.length} 条原判断
        </p>
        <div className="mt-2.5 space-y-1.5 border-l-2 border-t-line pl-3">
          {items.map(({ hit, later }) => {
            const tracking = hit.tracking!;
            const change = (action: 'read' | 'later') => mutation.mutate({
              ref: hitReference(hit),
              changes: { action, event: event.id, snapshot: action === 'later' ? event : undefined },
            });
            return <div key={hitLink(hit)} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Link className="flex min-w-0 flex-1 basis-40 items-center gap-1 text-xs text-t-text2 hover:text-t-accent" to={hitLink(hit)}>
                <CornerDownRight className="shrink-0" size={13} />
                <span className="truncate">{tracking.focus}</span>
                {later && <span className="shrink-0 text-t-text3">· 稍后看</span>}
              </Link>
              <div className="ml-auto flex items-center gap-1">
                <button type="button" className="inline-flex min-h-7 items-center justify-center gap-1 rounded-lg border border-t-accent/20 bg-t-accent/10 px-2 text-xs font-medium text-t-accent transition-colors hover:bg-t-accent/20 [@media(pointer:coarse)]:min-h-10" onClick={() => handoff({
                  draft: `请核对 ${event.published_at.slice(0, 10)} 的变化「${event.title}」是否影响原判断。${updateQuestion(tracking.focus)}`,
                  sourceView: 'research', activeSymbol: tracking.symbol, reference: hitReference(hit), referenceLabel: tracking.focus,
                  selections: [{ type: event.kind === 'prediction' ? 'doc' : event.kind, id: event.id, title: event.title,
                    source: event.source, url: event.url ?? undefined, ts: event.published_at }],
                })}><GitCompare size={13} />对照原判断</button>
                {!later && <button type="button" className={iconButton} aria-label="稍后看" title="稍后看" disabled={mutation.isPending} onClick={() => change('later')}><Clock3 size={15} /></button>}
                <button type="button" className={iconButton} aria-label="标为已读" title="标为已读" disabled={mutation.isPending} onClick={() => change('read')}><Check size={16} /></button>
              </div>
            </div>;
          })}
        </div>
      </div>
    </div>
    {mutation.isError && <span role="alert" className="mt-1 block text-xs">标记失败，请重试</span>}
  </article>;
}

function ResearchUpdates({ hits, full }: { hits: ResearchHit[]; full: boolean }) {
  const owner = useStore((s) => s.authIdentity?.userId);
  const active = hits.filter((hit) => hit.tracking && !hit.tracking.paused);
  const symbols = [...new Set(active.map((hit) => hit.tracking!.symbol))];
  const ids = [...new Set(active.flatMap((hit) => hit.prediction_ids))];
  const feeds = useQueries({ queries: symbols.map((symbol) => ({
    ...changeRefresh,
    queryKey: ['research-changes', owner, symbol], retry: false, staleTime: 60_000,
    queryFn: async ({ signal }: { signal: AbortSignal }) => (await api.get<components['schemas']['ResearchChanges']>(
      '/api/conversations/changes', { signal, params: { symbol } },
    )).data,
  })) });
  const predictions = useQueries({ queries: ids.map((id) => ({
    ...changeRefresh,
    queryKey: ['predictions', owner, 'tracked', id], retry: false,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiClient.getPrediction(id, signal),
  })) });
  // 首次加载汇齐各来源再排序，避免较晚到达的事件挤走正在点击的行。
  if (feeds.some((feed) => feed.isLoading) || predictions.some((result) => result.isLoading)) {
    return <div role="status" className="mb-5 flex items-center gap-2 py-3 text-sm text-t-text3"><Loader2 size={15} className="animate-spin" />正在更新跟踪变化…</div>;
  }
  const sources = new Map<string, Change[]>();
  const outcomes = new Map<string, Change>();
  const missing: string[] = [];
  feeds.forEach((feed, i) => {
    if (feed.isError) missing.push(symbols[i]);
    if (feed.data?.unavailable?.length) missing.push(`${symbols[i]} ${feed.data.unavailable.join('、')}`);
    sources.set(symbols[i], feed.data?.items ?? []);
  });
  predictions.forEach((result, i) => {
    const item = result.data && predictionChange(result.data);
    if (item?.prediction_id === ids[i]) outcomes.set(ids[i], item);
    if (result.isError) missing.push('个人预测');
  });
  const changes = researchChanges(hits, sources, outcomes);
  const groups = full ? groupResearchChanges(changes) : homeResearchChanges(changes, 3);
  if (!groups.length && !missing.length) {
    if (full || !hits.length) return null;
    return <div className="mb-4 flex items-center justify-between rounded-xl border border-t-line bg-t-bg2/50 px-4 py-2.5 text-xs text-t-text3">
      <span>已跟踪 {hits.length} 个研究问题，暂无新披露或变化</span>
      <Link className="inline-flex items-center gap-1 font-medium text-t-text2 hover:text-t-accent" to="/history?view=tracking">管理跟踪<ArrowRight size={13} /></Link>
    </div>;
  }
  const allSingle = groups.every((group) => group.items.length === 1);
  const sharedHit = allSingle && groups.length > 1 && groups.every((group) => group.items[0].hit === groups[0].items[0].hit)
    ? groups[0].items[0].hit
    : null;
  return <section className="mb-5" aria-label="跟踪变化">
    {!!groups.length && <>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-[15px] font-semibold text-t-text"><Bell className="text-t-text2" size={16} />跟踪变化</h3>
        {!full && <Link className="flex items-center gap-1 text-[13px] text-t-text3 hover:text-t-accent" to="/history?view=tracking">全部跟踪<ArrowRight size={14} /></Link>}
      </div>
      <div className="divide-y divide-t-line overflow-hidden rounded-xl border border-t-border bg-t-surface">
        {sharedHit?.tracking && <Link to={hitLink(sharedHit)} className="flex items-center gap-2 bg-t-bg2/80 px-4 py-3 text-[13px] text-t-text2 hover:text-t-accent max-sm:px-3">
          <span className="num shrink-0 font-medium">{sharedHit.tracking.symbol}</span>
          <span className="truncate border-l border-t-border pl-2">{sharedHit.tracking.focus}</span>
          <ArrowUpRight size={15} className="ml-auto shrink-0" />
        </Link>}
        {groups.map((group) => <GroupedChangeRow key={group.key} group={group} sharedFocus={!!sharedHit} />)}
      </div>
    </>}
    {!!missing.length && <button type="button" className="py-2 text-xs text-t-text3 hover:text-t-accent" onClick={() => {
      feeds.forEach((feed) => { if (feed.isError || feed.data?.unavailable?.length) void feed.refetch(); });
      predictions.forEach((result) => { if (result.isError) void result.refetch(); });
    }}>{[...new Set(missing)].join('、')} 暂未更新 · 重试</button>}
  </section>;
}

function FollowRow({ hit }: { hit: ResearchHit }) {
  const [editing, setEditing] = useState(false);
  const mutation = useTrackingChange();
  const handoff = useChatHandoff();
  const tracking = hit.tracking!;
  const ref = hitReference(hit);
  return <article className="break-words p-4 text-sm text-t-text2 max-sm:p-3">
    <div className="mb-2.5 flex flex-wrap items-center gap-2 text-xs text-t-text3">
      <TickerLogo symbol={tracking.symbol} size={22} /><span className="num font-medium text-t-text">{tracking.symbol}</span>
      <span className={`rounded-md px-1.5 py-0.5 ${tracking.paused ? 'bg-t-bg2' : 'bg-t-success/10 text-t-success'}`}>{tracking.paused ? '已暂停' : '跟踪中'}</span>
      <span className="ml-auto">自 {new Date(tracking.since).toLocaleDateString('zh-CN')} 起</span>
    </div>
    <Link className="text-[15px] font-medium text-t-text hover:text-t-accent" to={hitLink(hit)}>{tracking.focus}</Link>
    <p className="mt-1.5 line-clamp-2 text-[13px] leading-6 text-t-text2">{plainPreview(hit.snippet)}</p>
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] [&>*]:inline-flex [&>*]:min-h-9 [&>*]:items-center [&>*]:hover:text-t-accent">
      <button type="button" className="gap-1.5 rounded-lg bg-t-accent/10 px-3 font-medium text-t-accent hover:bg-t-accent/15" onClick={() => handoff({ draft: updateQuestion(tracking.focus), sourceView: 'research',
        activeSymbol: tracking.symbol, reference: ref, referenceLabel: tracking.focus })}><RefreshCw size={14} />更新这条研究</button>
      <Link to={hitLink(hit)}>查看原文</Link>
      <button type="button" onClick={() => setEditing(!editing)}>编辑</button>
      <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate({ ref, changes: { action: tracking.paused ? 'resume' : 'pause' } })}>{tracking.paused ? '恢复跟踪' : '暂停跟踪'}</button>
      <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate({ ref, changes: { action: 'cancel' } })}>取消跟踪</button>
    </div>
    {editing && <FollowQuestion reference={ref} symbols={hit.symbols} initial={tracking} question={hit.question} onSaved={() => setEditing(false)} />}
    {mutation.isError && <p role="alert">跟踪状态更新失败，请重试。</p>}
  </article>;
}

export function TrackingPanel({ full = true }: { full?: boolean }) {
  const [cursor, setCursor] = useState(0);
  const query = useResearchPage({ tracked: true, limit: 100, cursor });
  const hits = query.data?.items ?? [];
  return <div className="mx-auto w-full max-w-[var(--t-chat-max,780px)]">
    {query.isError && <button type="button" className="design-ghost" onClick={() => void query.refetch()}>跟踪记录读取失败，重试</button>}
    <ResearchUpdates hits={hits} full={full} />
    {full && <>
      <h2 className="mb-3 text-[15px] font-semibold text-t-text">跟踪的问题</h2>
      {query.isLoading ? <p role="status" className="py-5 text-sm">正在读取…</p> : query.isSuccess && !hits.length && <p className="py-5 text-sm text-t-text2">点击回答下方的「⋯」，选择「跟踪这个问题」，即可在这里查看进展。</p>}
      {!!hits.length && <div className="divide-y divide-t-line rounded-xl border border-t-border bg-t-surface">{hits.map((hit) => <FollowRow key={hitLink(hit)} hit={hit} />)}</div>}
      {cursor > 0 && <button className="design-ghost" onClick={() => setCursor(cursor - 100)}>上一页</button>}
      {query.data?.next_cursor && <button className="design-ghost" onClick={() => setCursor(query.data.next_cursor!)}>下一页</button>}
    </>}
  </div>;
}

export function ResearchHome() {
  const conversations = useStore((s) => s.conversationSummaries);
  const refresh = useStore((s) => s.refreshConversationSummaries);
  useEffect(() => {
    const sync = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    sync();
    const timer = window.setInterval(sync, RESEARCH_SYNC_INTERVAL_MS);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [refresh]);
  const recent = conversations.filter((item) => item.messageCount > 0)
    .sort((a, b) => Number(b.runStatus === 'running') - Number(a.runStatus === 'running')).slice(0, 2);
  return <div className="mx-auto w-full max-w-[var(--t-chat-max,780px)]">
    {!!recent.length && <section className="mb-6 mt-3" aria-label="继续研究">
      <h3 className="mb-3 flex items-center gap-2 text-[15px] font-semibold text-t-text"><History size={16} className="text-t-text2" />继续研究</h3>
      <div className="grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,270px),1fr))] max-sm:gap-2">
        {recent.map((item) => {
          const ticker = item.tickers?.length === 1 ? item.tickers[0] : undefined;
          const preview = plainPreview(item.lastMessagePreview || '');
          return <Link key={item.sessionId} className="group min-w-0 rounded-xl border border-t-border bg-t-surface px-4 py-3.5 transition-colors hover:border-t-accent/50 hover:bg-t-hover max-sm:px-3 max-sm:py-2.5"
            to={`/chat?session=${encodeURIComponent(item.sessionId)}`}>
            <div className="mb-2.5 flex min-w-0 items-center gap-2 text-xs text-t-text3 max-sm:mb-1.5">
              {ticker && (ticker === item.focusSymbol || bundledCompanyIcon(ticker))
                ? <span aria-hidden="true" className="flex"><TickerLogo symbol={ticker} size={23} /></span>
                : <MessageSquare size={16} />}
              {item.tickers?.length ? <span className="num truncate font-medium text-t-text2">{item.tickers.join(' / ')}</span> : null}
              {item.runStatus === 'running' ? <span className="inline-flex shrink-0 items-center gap-1 text-t-accent"><Loader2 size={14} className="animate-spin" />研究中</span>
                : <time className="shrink-0 tabular-nums">{new Date(item.updatedAt).toLocaleDateString('zh-CN')}</time>}
              <ArrowUpRight size={16} className="ml-auto shrink-0 group-hover:text-t-accent" />
            </div>
            <div className="truncate text-[15px] font-medium text-t-text group-hover:text-t-accent max-sm:text-sm">{item.title}</div>
            {preview && preview !== item.title && <p className="mt-1.5 truncate text-[13px] text-t-text3 max-sm:hidden">{preview}</p>}
          </Link>;
        })}
      </div>
    </section>}
    <TrackingPanel full={false} />
  </div>;
}
