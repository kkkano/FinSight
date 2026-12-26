import { periodRows, type DailyHistory } from '../../api/dailyHistory';
import { sourceDisplayName } from '../../utils/sourceDisplayName';

interface QuoteTrendProps {
  symbol: string;
  history?: DailyHistory;
  change?: number | null;
  loading: boolean;
  wide?: boolean;
}

export function QuoteTrend({ symbol, history, change, loading, wide }: QuoteTrendProps) {
  const rows = periodRows(history?.points ?? [], 1).filter((row) => Number.isFinite(row.close));
  if (rows.length < 2) {
    return <span className="text-[11px] text-t-text3">{loading ? '读取中' : '暂无曲线'}</span>;
  }

  const width = wide ? 136 : 64;
  const height = wide ? 42 : 28;
  const values = rows.map((row) => row.close);
  const min = Math.min(...values);
  const span = Math.max(...values) - min;
  const points = values.map((value, index) => {
    const x = 3 + index / (values.length - 1) * (width - 6);
    const y = span ? height - 4 - (value - min) / span * (height - 8) : height / 2;
    return `${x},${y}`;
  }).join(' ');
  const color = change ? change > 0 ? 'var(--t-up)' : 'var(--t-down)' : 'var(--t-text-3)';
  return <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="max-w-full"
    role="img" aria-label={`${symbol} 最近一个月走势`}>
    <title>{sourceDisplayName(history?.meta.provider)} · {rows[0].time.slice(0, 10)} 至 {rows.at(-1)!.time.slice(0, 10)} · 日线收盘</title>
    {wide && <polygon points={`3,${height} ${points} ${width - 3},${height}`} fill={color} fillOpacity="0.09" />}
    <polyline points={points} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
  </svg>;
}
