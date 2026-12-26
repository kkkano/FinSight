import { useState } from 'react';
import { useWatchlistPrices } from '../../hooks/useDailyHistory';
import { Plus, X } from 'lucide-react';
import { useWatchlist } from '../../hooks/useWatchlist';
import { useStore } from '../../store/useStore';
import { QuoteTrend } from './QuoteTrend';
import { sourceDisplayName } from '../../utils/sourceDisplayName';
import { TickerLogo } from '../common/TickerLogo';
export function DashboardWatchlistCard({activeSymbol,onSelect}:{activeSymbol:string;onSelect:(symbol:string)=>void}){
 const owner=useStore(s=>s.authIdentity?.userId);const {watchlist,addWatchItemApi,removeWatchItemApi,query,mutation}=useWatchlist();const [adding,setAdding]=useState(false);const [symbol,setSymbol]=useState('');const [error,setError]=useState('');const [showAll,setShowAll]=useState(false);
 const items=showAll?watchlist:watchlist.slice(0,8);
 const prices = useWatchlistPrices(items);
 const add=async()=>{if(!symbol.trim())return;try{await addWatchItemApi(symbol.trim().toUpperCase());setAdding(false);setSymbol('');setError('');}catch(err){setError(err instanceof Error?err.message:'添加失败，请重试');}};
 const remove=async(ticker:string)=>{try{await removeWatchItemApi(ticker);setError('');}catch(err){setError(err instanceof Error?err.message:'移除失败，请稍后重试');}};
 return <section className="design-card"><div className="dashboard-card-title"><h2>自选列表</h2>{owner&&<button type="button" aria-label="添加自选" className="inline-flex size-7 items-center justify-center rounded hover:bg-t-hover" onClick={()=>setAdding(!adding)}><Plus size={16}/></button>}</div>{adding&&<form className="mb-3 flex gap-2" onSubmit={e=>{e.preventDefault();void add();}}><input className="min-w-0 flex-1 rounded border border-t-border bg-t-bg px-2 py-1 text-sm" aria-label="股票代码" value={symbol} onChange={e=>setSymbol(e.target.value)} placeholder="输入股票代码"/><button className="design-ghost" type="submit">添加</button></form>}{error&&<p role="alert" className="text-xs text-t-down">{error}</p>}
  {!items.length?<p className="design-empty">{!owner?'登录后可以保存自己的自选。':query.isError?'自选暂时无法读取，请稍后重试。':'还没有自选，点击右上角添加。'}</p>:items.map((item,index)=>{
    const { envelope, history, value: quote, cached, loading } = prices[index];
    const source = envelope ?? history?.meta;
    const title = `${sourceDisplayName(source?.provider)} · ${source?.as_of || '时间未注明'}${envelope ? '' : ' · 收盘价'}${cached ? ' · 上次数据' : ''}`;
    const positive = (quote?.change_percent ?? 0) >= 0;
    return <div key={item.symbol} className="flex items-center gap-1">
      <button type="button" className={`dashboard-watch-row ${item.symbol === activeSymbol ? 'on' : ''}`} onClick={() => onSelect(item.symbol)} title={title}>
        <div className="flex min-w-0 items-center gap-2">
          <TickerLogo symbol={item.symbol} name={item.name} size={22} />
          <div className="min-w-0">
            <div className="num text-[13px] font-medium">{item.symbol}</div>
            <div className="truncate text-[11.5px] text-t-text3">{item.name || item.symbol}</div>
          </div>
        </div>
        <QuoteTrend symbol={item.symbol} history={history} change={quote?.change_percent} loading={loading} />
        <div className="text-right">
          <div className="num text-[12.5px]">{quote?.price != null ? quote.price.toFixed(2) : loading ? '…' : '暂无'}</div>
          <div className={`num text-[11.5px] ${quote?.change_percent == null ? 'text-t-text3' : positive ? 'text-t-up' : 'text-t-down'}`}>
            {quote?.change_percent != null ? `${positive ? '+' : ''}${quote.change_percent.toFixed(2)}%` : '暂无涨跌'}
          </div>
        </div>
      </button>
      {owner && <button type="button" aria-label={`从自选列表中删除 ${item.symbol}`} disabled={mutation.isPending} onClick={() => void remove(item.symbol)}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded text-t-text3 hover:bg-t-hover hover:text-t-down disabled:opacity-50"><X size={14} /></button>}
    </div>;
  })}
 {watchlist.length>8&&<button type="button" className="mt-2 text-xs text-t-accent" onClick={()=>setShowAll(!showAll)}>{showAll?'收起部分自选':`查看全部 ${watchlist.length} 只`}</button>}</section>;
}
