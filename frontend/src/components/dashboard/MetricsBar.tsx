import type { ValuationData, SnapshotData } from '../../types/dashboard';
import { formatMoney, formatMarketCapForMarket, formatDividendYield } from '../../utils/format';
import { DashboardSourceBadge } from './DashboardSourceBadge';
import { MessageCircleQuestion } from 'lucide-react';
import { useDashboardSnapshot } from '../../hooks/useDashboardData';
import { dashboardResearchContext } from '../../utils/dashboardResearchContext';
import type { DashboardResearchContext } from '../../types/chatHandoff';
interface MetricsBarProps {
  valuation?: ValuationData | null;
  snapshot?: SnapshotData | null;
  ticker?: string | null;
  loading?: boolean;
  onSelectMetric?: (context: DashboardResearchContext) => void;
}

const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function MetricsBar({ valuation, snapshot, ticker, loading, onSelectMetric }: MetricsBarProps) {
  const metadata = useDashboardSnapshot()?.meta;
  const v = valuation || {};
  const s = snapshot || {};
  const priceSource = metadata?.closing_price ? 'closing_price' : 'valuation';
  const metrics = [
    { id: 'market_cap', label: '总市值', raw: v.market_cap, value: formatMarketCapForMarket(v.market_cap, ticker, v.market_cap_currency), meta: priceSource, unit: v.market_cap_currency },
    { id: 'trailing_pe', label: '市盈率', raw: v.trailing_pe, value: valid(v.trailing_pe) ? v.trailing_pe.toFixed(1) : null, meta: 'valuation', unit: '倍' },
    { id: 'price_to_book', label: '市净率', raw: v.price_to_book, value: valid(v.price_to_book) ? v.price_to_book.toFixed(1) : null, meta: 'valuation', unit: '倍' },
    { id: 'eps', label: '每股收益', raw: s.eps, value: formatMoney(s.eps, s.financial_currency), meta: 'financials', unit: s.financial_currency },
    { id: 'dividend_yield', label: '股息率', raw: v.dividend_yield, value: formatDividendYield(v.dividend_yield), meta: 'valuation', unit: '（比率）' },
    { id: 'beta', label: '市场敏感度', raw: v.beta, value: valid(v.beta) ? v.beta.toFixed(2) : null, meta: 'valuation' },
    { id: 'week52_low', label: '52周最低', raw: v.week52_low, value: formatMoney(v.week52_low, v.currency), meta: priceSource, unit: v.currency },
    { id: 'week52_high', label: '52周最高', raw: v.week52_high, value: formatMoney(v.week52_high, v.currency), meta: priceSource, unit: v.currency },
  ];
  const sameSource = (key: string) => JSON.stringify(metadata?.[key]) === JSON.stringify(metadata?.valuation);
  return <section className="design-card" aria-label="关键指标">
    <div className="dashboard-card-title"><h2>关键指标</h2><DashboardSourceBadge metaKey="valuation" /></div>
    <dl className="dashboard-metrics">
      {metrics.map((item) => <div key={item.id} className="dashboard-metric group relative">
        <dt className="flex items-center justify-between gap-1">
          {item.label}
          {onSelectMetric && !loading && <button type="button" aria-label={`问 AI · ${item.label}`} title={`带上${item.label}和数据时间提问`}
            className="rounded text-t-text3 after:absolute after:inset-0 after:rounded-lg hover:text-t-accent focus-visible:after:ring-2 focus-visible:after:ring-t-accent"
            onClick={() => onSelectMetric(dashboardResearchContext(metadata?.[item.meta], {
              id: item.id, label: item.label, value: valid(item.raw) ? item.raw : null, unit: item.unit,
            }))}><MessageCircleQuestion size={14} /></button>}
        </dt>
        {loading ? <dd className="t-skeleton h-6 w-16" /> : <dd className="num">{valid(item.raw) ? item.value : '暂无'}</dd>}
        {!sameSource(item.meta) && <small><DashboardSourceBadge metaKey={item.meta} /></small>}
        {!loading && !valid(item.raw) && <small>来源未返回该指标</small>}
      </div>)}
    </dl>
  </section>;
}
export default MetricsBar;
