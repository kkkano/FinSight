import { useMemo, useState } from 'react';
import { useDailyHistory } from '../../hooks/useDailyHistory';
import { useDashboardAsset, useDashboardSnapshot } from '../../hooks/useDashboardData';
import { useStore } from '../../store/useStore';
import { isCandle, periodRows, type DailyPoint } from '../../api/dailyHistory';
import { sourceDisplayName } from '../../utils/sourceDisplayName';
import EChart from '../charts/EChart';
import { chartTokens } from './visualTokens';
import { dashboardResearchContext } from '../../utils/dashboardResearchContext';
import type { DashboardResearchContext } from '../../types/chatHandoff';
import type { ChartPoint } from '../../types/dashboard';

const periods = [
  { value: '1mo', months: 1, label: '1 月' },
  { value: '3mo', months: 3, label: '3 月' },
  { value: '6mo', months: 6, label: '6 月' },
  { value: '1y', months: 12, label: '1 年' },
];

type ChartMode = 'line' | 'kline';

function snapshotPrices(points?: ChartPoint[]): DailyPoint[] {
  return (points ?? []).flatMap((point) => {
    const close = point.close ?? point.value;
    const date = new Date(Number(point.time) * 1000);
    if (!point.time || !Number.isFinite(date.valueOf()) || close == null || !Number.isFinite(close)) return [];
    return [{
      time: date.toISOString().slice(0, 10),
      close,
      ...(point.open != null ? { open: point.open } : {}),
      ...(point.high != null ? { high: point.high } : {}),
      ...(point.low != null ? { low: point.low } : {}),
      ...(point.volume != null ? { volume: point.volume } : {}),
    }];
  });
}

export function DashboardPriceChart({ onResearch }: {
  onResearch?: (context: DashboardResearchContext) => void;
}) {
  const symbol = useDashboardAsset()?.symbol;
  const snapshot = useDashboardSnapshot();
  useStore((state) => state.theme);
  useStore((state) => state.colorConvention);
  const [period, setPeriod] = useState(periods[1]);
  const [chartMode, setChartMode] = useState<ChartMode>('line');
  const query = useDailyHistory(symbol);
  const fallback = useMemo(() => snapshotPrices(snapshot?.charts?.market_chart), [snapshot?.charts?.market_chart]);
  const points = query.data?.points ?? fallback;
  const meta = query.data?.meta ?? snapshot?.meta?.market_chart;
  const rows = useMemo(() => periodRows(points, period.months), [points, period]);
  const hasOhlc = useMemo(() => rows.length > 0 && rows.every(isCandle), [rows]);
  const effectiveMode: ChartMode = chartMode === 'kline' && hasOhlc ? 'kline' : 'line';
  const latest = rows.at(-1);
  const color = chartTokens();

  const option = useMemo(() => ({
    animation: false,
    grid: { left: 12, right: 56, top: 16, bottom: 28 },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: effectiveMode === 'kline' ? 'cross' : 'line' },
    },
    xAxis: {
      type: 'category',
      boundaryGap: effectiveMode === 'kline',
      data: rows.map((row) => row.time.slice(0, 10)),
      axisLine: { lineStyle: { color: color.border } },
      axisTick: { show: false },
      axisLabel: { color: color.text, fontSize: 10, formatter: (value: string) => value.slice(5) },
    },
    yAxis: {
      type: 'value',
      scale: true,
      position: 'right',
      axisLabel: { color: color.text, fontSize: 10 },
      splitLine: { lineStyle: { color: color.line } },
    },
    series: effectiveMode === 'kline'
      ? [{
          type: 'candlestick',
          name: 'K 线',
          data: rows.map((row) => [row.open, row.close, row.low, row.high]),
          itemStyle: {
            color: color.up,
            color0: color.down,
            borderColor: color.up,
            borderColor0: color.down,
          },
        }]
      : [{
          type: 'line',
          name: '收盘价',
          data: rows.map((row) => row.close),
          showSymbol: rows.length === 1,
          lineStyle: { color: color.accent, width: 2 },
          areaStyle: { color: color.accentSoft },
        }],
  }), [rows, effectiveMode, color.border, color.text, color.line, color.accent, color.accentSoft, color.up, color.down]);

  return <section className="design-card daily-price-chart" aria-label="股价走势">
    <div className="dashboard-card-title flex-wrap gap-2">
      <h2>股价走势</h2>
      <div className="flex items-center gap-2">
        {hasOhlc && (
          <div className="flex gap-0.5" role="group" aria-label="图表形态">
            <button
              type="button"
              aria-pressed={effectiveMode === 'line'}
              className={`design-segment !h-7 !px-2.5 ${effectiveMode === 'line' ? 'on' : ''}`}
              onClick={() => setChartMode('line')}
            >
              曲线
            </button>
            <button
              type="button"
              aria-pressed={effectiveMode === 'kline'}
              className={`design-segment !h-7 !px-2.5 ${effectiveMode === 'kline' ? 'on' : ''}`}
              onClick={() => setChartMode('kline')}
            >
              K线
            </button>
          </div>
        )}
        <div className="flex gap-0.5" role="group" aria-label="股价走势时间范围">
          {periods.map((item) => <button type="button" key={item.value} aria-pressed={period === item}
            className={`design-segment !h-7 !px-2.5 ${period === item ? 'on' : ''}`} onClick={() => setPeriod(item)}>{item.label}</button>)}
        </div>
      </div>
    </div>
    {latest ? <EChart option={option} style={{ height: 244 }} />
      : <div className="daily-price-state" role="status">
        {query.isFetching ? <><span className="t-skeleton" />正在读取 {symbol} 日线…</> : <>{symbol} 行情暂时不可用</>}
      </div>}
    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
      {latest && <p className="design-caption">{sourceDisplayName(meta?.provider)} · {rows[0].time.slice(0, 10)} 至 {latest.time.slice(0, 10)} · {effectiveMode === 'kline' ? '日 K 线' : '日收盘价'}{meta?.currency === 'USD' ? '（美元）' : ''}
        {query.isFetching ? ' · 更新中' : query.isError || query.data?.cached ? ' · 上次数据' : ''}</p>}
      {query.isError && !query.isFetching && <button type="button" className="text-xs text-t-accent" onClick={() => void query.refetch()}>重试</button>}
      {onResearch && latest && <button type="button" className="text-xs text-t-accent" onClick={() => onResearch({
        ...dashboardResearchContext(meta, { id: 'close', label: '收盘价', value: latest.close }),
        timeRange: { start: rows[0].time, end: latest.time, period: period.value },
      })}>问 AI</button>}
    </div>
  </section>;
}
