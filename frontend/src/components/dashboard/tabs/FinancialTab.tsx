/**
 * FinancialTab - Container component for the financial dashboard panel.
 *
 * Renders financial sub-components:
 * AI Insight Card (full width, when available)
 * Row 1: IncomeTable (full width)
 * Row 2: ProfitabilityChart + ValuationGrid
 * Row 3: EarningsSurpriseChart + AnalystTargetCard  (G2 new)
 * Row 4: BalanceSheetSummary
 */
import { useDashboardSnapshot } from '../../../hooks/useDashboardData';
import { IncomeTable } from './financial/IncomeTable';
import { ProfitabilityChart } from './financial/ProfitabilityChart';
import { ValuationGrid } from './financial/ValuationGrid';
import { BalanceSheetSummary } from './financial/BalanceSheetSummary';
import { EarningsSurpriseChart } from './financial/EarningsSurpriseChart';
import { AnalystTargetCard } from './financial/AnalystTargetCard';

// --- Component ---

export function FinancialTab() {
  const dashboardData = useDashboardSnapshot();

  const financials = dashboardData?.financials;
  const valuation = dashboardData?.valuation;
  const earningsHistory = dashboardData?.earnings_history;
  const analystTargets = dashboardData?.analyst_targets;
  const recommendations = dashboardData?.recommendations;
  const currentPrice = dashboardData?.technicals?.close ?? dashboardData?.snapshot?.index_level ?? null;

  return (
    <div className="flex flex-col gap-4">
      <div className="border-y border-t-border py-2 text-2xs text-t-text3">
        {dashboardData?.meta?.valuation?.source_type === 'closing_valuation' && dashboardData.meta.valuation.estimated ? '按收盘价估算市盈率和市净率，采用最近四季摊薄每股收益和最近一期股东权益。' : '财务数据来自财报和行情数据。'}
      </div>

      {/* Row 1: Income table full width */}
      <IncomeTable financials={financials} />

      {/* Row 2: Profitability + Valuation side by side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ProfitabilityChart financials={financials} />
        <ValuationGrid valuation={valuation} />
      </div>

      {/* Row 3: EPS Surprise + Analyst Targets (G2 new) */}
      {(Boolean(earningsHistory?.length) || analystTargets || recommendations) && <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {Boolean(earningsHistory?.length) && <EarningsSurpriseChart data={earningsHistory} />}
        {(analystTargets || recommendations) && <AnalystTargetCard
          targets={analystTargets}
          recommendations={recommendations}
          currentPrice={currentPrice}
        />}
      </div>}

      {/* Row 4: Balance sheet summary */}
      <BalanceSheetSummary financials={financials} />
    </div>
  );
}

export default FinancialTab;
