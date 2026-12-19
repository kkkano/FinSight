import { Star, MessageSquare } from 'lucide-react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useWatchlist } from '../../hooks/useWatchlist';
import { useCompanyProfile, exchangeDisplayName } from '../../hooks/useCompanyProfile';
import { currentQuote, quoteQuery, useDailyHistory } from '../../hooks/useDailyHistory';
import { useDashboardSnapshot } from '../../hooks/useDashboardData';
import { useStore } from '../../store/useStore';
import type { SnapshotData, ChartPoint, ValuationData } from '../../types/dashboard';
import { sourceDisplayName } from '../../utils/sourceDisplayName';
import { TickerLogo } from '../common/TickerLogo';
import { useToast } from '../ui';

interface StockHeaderProps { ticker: string; displayName: string; assetType: string; snapshot: SnapshotData; charts: Record<string, ChartPoint[]>; valuation?: ValuationData | null; loading?: boolean; onResearch?: () => void; controls?: ReactNode }
export function StockHeader({ticker,displayName,snapshot,charts,onResearch,controls}:StockHeaderProps) {
  const {watchlist,addWatchItemApi,removeWatchItemApi}=useWatchlist();
  const owner=useStore(state=>state.authIdentity?.userId);
  const data=useDashboardSnapshot();
  const company=useCompanyProfile(ticker);
  const {toast}=useToast();
  const quote = useQuery(quoteQuery(ticker));
  const history = useDailyHistory(ticker);
  const daily = history.data;
  const profile = company.data?.status === 'ok' ? company.data : null;
  const companyName = profile?.name_zh || profile?.name || daily?.company?.name || displayName;
  const exchange = exchangeDisplayName(profile?.exchange || daily?.company?.exchange);
  const envelope = currentQuote(quote.data, daily);
  const value = envelope?.data;
  const latest = daily?.points.at(-1);
  const chartPoint = charts.market_chart?.at(-1);
  const prior = charts.market_chart?.at(-2);
  const close = value?.price ?? latest?.close ?? snapshot.index_level ?? snapshot.nav ?? chartPoint?.close ?? chartPoint?.value;
  const previous = daily?.points.at(-2)?.close ?? prior?.close ?? prior?.value;
  const change = value?.change ?? (close != null && previous != null ? close - previous : null);
  const percent = value?.change_percent ?? (change != null && previous ? change / previous * 100 : null);
  const kind = value?.data_kind ?? envelope?.data_kind;
  const quoteDetails = value as typeof value & { market_session?: string; delay_seconds?: number };
  const timestamp = value ? value.source_timestamp ?? envelope?.as_of : latest?.time ?? data?.meta?.market_chart?.as_of;
  const source = sourceDisplayName(value ? envelope?.provider : daily?.meta.provider ?? data?.meta?.market_chart?.provider);
  const session = quoteDetails?.market_session;
  const isDaily = kind === 'daily_close' || session === 'regular_close' || (!value && Boolean(latest || chartPoint));
  const timeText = timestamp && Number.isFinite(Date.parse(timestamp))
    ? isDaily || timestamp.length === 10 ? timestamp.slice(5, 10).replace('-', '/')
      : new Intl.DateTimeFormat('zh-CN', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(timestamp)) + ' ET'
    : '时间未注明';
  const sessionName = ({ pre_market: '盘前', after_hours: '盘后', regular: '盘中' } as Record<string, string>)[session ?? ''] ?? '行情快照';
  const delay = quoteDetails?.delay_seconds != null ? `延迟 ${Math.round(quoteDetails.delay_seconds / 60)} 分钟` : '延迟情况未注明';
  const status = isDaily ? `${timeText} 收盘价 · 非实时 · ${source}` : `${sessionName} · ${delay} · ${timeText} · ${source}`;
  const updating = quote.isFetching || history.isFetching;
  const stale = value ? quote.isError : history.isError || daily?.cached;
  const inWatchlist=watchlist.some(item=>item.symbol===ticker);
  const toggle=async()=>{try{if(inWatchlist)await removeWatchItemApi(ticker);else await addWatchItemApi(ticker);}catch(error){toast({type:'error',title:'自选操作未完成',message:error instanceof Error?error.message:'请稍后重试'});}};
  return <header className="dashboard-header"><div><div className="dashboard-stock-name"><TickerLogo symbol={ticker} name={companyName} size={32} /><h1>{companyName||ticker}</h1>{(companyName!==ticker||exchange)&&<span className="num text-[13px] text-t-text3">{ticker}{exchange?` · ${exchange}`:''}</span>}</div><div className="dashboard-price-line">
    {updating&&close==null?<div className="t-skeleton h-11 w-36"/>:<span className="dashboard-price num">{typeof close==='number'&&Number.isFinite(close)?close.toFixed(2):'暂无'}</span>}
    {change!=null&&percent!=null&&<span className={`num text-[15px] ${change>=0?'text-t-up':'text-t-down'}`}>{change>=0?'+':''}{change.toFixed(2)} ({percent>=0?'+':''}{percent.toFixed(2)}%)</span>}
    <span className="design-caption inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full" style={{background:'var(--t-amber)'}}/>{close==null ? updating ? '正在读取报价…' : '暂无报价' : stale ? `${status} · 上次数据` : status}</span>
  </div></div><div className="dashboard-actions">{onResearch&&<button type="button" onClick={onResearch} className="design-ghost design-primary"><MessageSquare size={14}/>问 AI</button>}{owner&&<button type="button" className="design-ghost" onClick={()=>void toggle()}><Star size={14} fill={inWatchlist?'currentColor':'none'}/>{inWatchlist?'已加入自选':'加入自选'}</button>}{controls}</div></header>;
}
export default StockHeader;
