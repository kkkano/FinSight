import type { FinancialStatement } from '../types/dashboard';

const incomeCodes = {
  revenue: '004001999', gross_profit: '004005999', operating_income: '004009999',
  net_income: '004013999', eps: '004017004',
};
const balanceCodes = { total_assets: '004005999', total_liabilities: '004011999', equity: '004017999' };

type ReportRow = {
  SECURITY_CODE: string; SECUCODE: string; REPORT_DATE: string; REPORT: string; REPORT_TYPE: string;
  CURRENCY_ABBR: string; STD_ITEM_CODE: string; AMOUNT: number; YOY_RATIO: number | null;
};

export async function loadReport(symbol: string, table: 'INCOME' | 'BALANCE', signal: AbortSignal) {
  if (!/^[A-Z]{1,5}$/.test(symbol)) throw new Error('暂不支持该标的');
  const fields = table === 'INCOME' ? incomeCodes : balanceCodes;
  const codes = Object.values(fields).map((code) => `"${code}"`).join(',');
  const quarter = table === 'INCOME' ? '(REPORT_TYPE="单季报")' : '';
  const params = new URLSearchParams({
    reportName: `RPT_USF10_FN_${table}`,
    columns: 'SECURITY_CODE,SECUCODE,REPORT,REPORT_DATE,REPORT_TYPE,CURRENCY_ABBR,STD_ITEM_CODE,AMOUNT,YOY_RATIO',
    filter: `(SECURITY_CODE="${symbol}")${quarter}(STD_ITEM_CODE in (${codes}))`,
    pageSize: '40', pageNumber: '1', sortTypes: '-1', sortColumns: 'REPORT_DATE', source: 'SECURITIES', client: 'PC',
  });
  const start = performance.now();
  const response = await fetch(`https://datacenter.eastmoney.com/securities/api/data/v1/get?${params}`, {
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
  });
  if (!response.ok) throw new Error('备用报表暂时不可用');
  const payload = await response.json();
  const rows: ReportRow[] = payload?.result?.data;
  if (!payload?.success || !Array.isArray(rows) || !rows.length) throw new Error('暂无可用报表');
  const today = new Date().toISOString().slice(0, 10);
  const byDate = new Map<string, Map<string, ReportRow>>();
  for (const row of rows) {
    const end = row.REPORT_DATE.slice(0, 10);
    if (row.SECURITY_CODE !== symbol || !row.SECUCODE.startsWith(`${symbol}.`) || row.SECUCODE !== rows[0].SECUCODE
        || row.CURRENCY_ABBR !== 'USD' || end > today || new Date(end).toISOString().slice(0, 10) !== end
        || (table === 'INCOME' && (row.REPORT_TYPE !== '单季报' || !/^\d{4}\/Q[1-4]$/.test(row.REPORT)))) {
      throw new Error('报表代码、币种或报告期不符');
    }
    if (!Number.isFinite(row.AMOUNT)) continue;
    const entries = byDate.get(end) ?? new Map<string, ReportRow>();
    if (entries.has(row.STD_ITEM_CODE)) throw new Error('报表包含重复科目');
    entries.set(row.STD_ITEM_CODE, row);
    byDate.set(end, entries);
  }
  if (!byDate.size || (table === 'INCOME' && ![...byDate.values()].some((entries) => entries.has(incomeCodes.revenue)))) {
    throw new Error('报表为空');
  }
  return { byDate, latency: Math.round(performance.now() - start) };
}

type Report = Awaited<ReturnType<typeof loadReport>>;

export function quarterlyStatements(income: Report, balance?: Report): FinancialStatement | null {
  const ends = [...income.byDate.keys()].filter((day) => income.byDate.get(day)?.has(incomeCodes.revenue))
    .sort().reverse().slice(0, 8);
  if (!ends.length) return null;
  const item = (day: string, code: string) => income.byDate.get(day)?.get(code);
  const values = (code: string) => ends.map((day) => item(day, code)?.AMOUNT ?? null);
  const periods = ends.map((day) => item(day, incomeCodes.revenue)!.REPORT.replace('/', ' '));
  const revenue = values(incomeCodes.revenue);
  const gross = values(incomeCodes.gross_profit);
  const net = values(incomeCodes.net_income);
  const margins = (numbers: (number | null)[]) => numbers.map((amount, i) => {
    const sales = revenue[i];
    return amount != null && sales ? amount / sales * 100 : null;
  });
  const yoy = Object.fromEntries(Object.entries(incomeCodes).map(([name, code]) => [name, ends.map((day) => {
    const change = item(day, code)?.YOY_RATIO;
    return change != null && Number.isFinite(change) ? change / 100 : null;
  })]));
  // 资产负债表的半年、三季、年度编号不同，按报告截止日对齐。
  const balances = (code: string) => ends.map((day) => balance?.byDate.get(day)?.get(code)?.AMOUNT ?? null);
  const assets = balances(balanceCodes.total_assets);
  const liabilities = balances(balanceCodes.total_liabilities);
  const equity = balances(balanceCodes.equity)[0];
  return {
    periods, period_ends: ends, frequency: 'quarterly', currency: 'USD', yoy, revenue, gross_profit: gross,
    operating_income: values(incomeCodes.operating_income), net_income: net, eps: values(incomeCodes.eps),
    gross_margin: margins(gross), net_margin: margins(net), total_assets: assets, total_liabilities: liabilities,
    balance_summary: assets[0] != null ? {
      period: ends[0], total_assets: assets[0], total_liabilities: liabilities[0], equity,
      de_ratio: liabilities[0] != null && equity ? liabilities[0] / equity : null,
    } : null,
    operating_cash_flow: ends.map(() => null), free_cash_flow: ends.map(() => null),
  };
}
