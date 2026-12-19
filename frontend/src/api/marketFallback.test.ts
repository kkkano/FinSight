import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRIMARY_KLINE_WAIT_MS, cachedDailyHistory, loadDailyHistory } from './dailyHistory';
import { loadNewsLeads } from './newsLeads';
import { loadReport, quarterlyStatements } from './quarterlyReports';
import { supplementDashboard } from '../utils/supplementDashboard';
import { currentNewsSamples, filterBreakingNews } from '../utils/news';

const { fetchKline } = vi.hoisted(() => ({ fetchKline: vi.fn() }));
vi.mock('./client', () => ({ apiClient: { fetchKline } }));
const remote = vi.fn();
const signal = new AbortController().signal;
const bars = [
  ['2026-12-17', '100', '105', '110', '98', '200'],
  ['2026-12-18', '105', '107', '112', '99', '300'],
];
function reply(code = 'AAPL.OQ', day = bars) {
  return Response.json({ code: 0, data: { 'usAAPL.OQ': { day, qt: { 'usAAPL.OQ': ['delay', '苹果', code] } } } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime('2026-12-19T11:00:00Z');
  const storage = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.get(key), setItem: (k: string, v: string) => storage.set(k, v) });
  vi.stubGlobal('fetch', remote);
  fetchKline.mockResolvedValue({ ticker: 'AAPL', data: { status: 'error', kline_data: [] } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.useRealTimers(); });

describe('行情和看板分区兜底', () => {
  it('主源超时后采用最先可用的完整日线，跨标的隔离缓存', async () => {
    fetchKline.mockImplementation((_s, _p, _i, request: AbortSignal) => new Promise((_resolve, reject) => {
      request.addEventListener('abort', () => reject(new Error('已取消')));
    }));
    remote.mockResolvedValue(reply());
    const pending = loadDailyHistory('AAPL', signal);
    await vi.advanceTimersByTimeAsync(PRIMARY_KLINE_WAIT_MS - 1);
    expect(remote).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.points[1]).toMatchObject({ open: 105, close: 107, high: 112, low: 99, volume: 300 });
    expect(cachedDailyHistory('AAPL')?.points).toEqual(result.points);
    expect(cachedDailyHistory('GOOGL')).toBeUndefined();
    expect(fetchKline.mock.calls[0][3].aborted).toBe(true);
    vi.setSystemTime('2026-12-21T11:00:00Z');
    expect(cachedDailyHistory('AAPL')).toBeUndefined();
  });
  it('错误代码、过期日线、无效价格和未结束交易日均不能写入缓存', async () => {
    for (const response of [reply('MSFT.OQ'), reply('AAPL.OQ', bars.map((row) => [row[0].replace('12-', '11-'), ...row.slice(1)])),
      reply('AAPL.OQ', [bars[0], ['2026-12-18', '22', '55', '12', '11', '15']])]) {
      remote.mockResolvedValueOnce(response);
      await expect(loadDailyHistory('AAPL', signal)).rejects.toThrow();
    }
    expect(cachedDailyHistory('AAPL')).toBeUndefined();
    vi.setSystemTime('2026-12-18T18:00:00Z');
    remote.mockResolvedValue(reply('AAPL.OQ', [['2026-12-16', ...bars[0].slice(1)], ...bars]));
    expect((await loadDailyHistory('AAPL', signal)).points.at(-1)?.time).toBe('2026-12-17');
  });
  it('快速返回的过期主源触发备用源，主源盘中行不能充当收盘价', async () => {
    fetchKline.mockResolvedValueOnce({ ticker: 'AAPL', data: { kline_data: [{ time: '2026-11-01', close: 75 }] } });
    remote.mockResolvedValueOnce(reply());
    expect((await loadDailyHistory('AAPL', signal)).points.at(-1)?.close).toBe(107);
    vi.setSystemTime('2026-12-18T18:00:00Z');
    fetchKline.mockResolvedValueOnce({ ticker: 'AAPL', data: { kline_data: [
      { time: '2026-12-17', close: 105 }, { time: '2026-12-18', close: 107 },
    ] } });
    const result = await loadDailyHistory('AAPL', signal);
    expect(result.points.at(-1)?.close).toBe(105);
    expect(result.meta.as_of).toBe('2026-12-17');
    expect(remote).toHaveBeenCalledTimes(1);
  });
  it('仅有收盘价的主源仍可计算均线，不填造开高低或成交量', async () => {
    const points = Array.from({ length: 40 }, (_, i) => ({ time: new Date(Date.UTC(2026, 10, i + 9)).toISOString().slice(0, 10), close: i + 1 }));
    fetchKline.mockResolvedValue({ ticker: 'AAPL', data: { kline_data: points, provider: 'main' } });
    const history = await loadDailyHistory('AAPL', signal);
    const data = supplementDashboard(undefined, { history });
    expect(remote).not.toHaveBeenCalled();
    expect(data?.technicals).toMatchObject({ ma20: 30.5, ma50: null, avg_volume: null, rsi: 100 });
    expect(data?.charts.market_chart).toBeUndefined();
    expect(data?.indicator_series?.bb_middle.at(-1)).toBe(30.5);
  });
  it('按财报截止日匹配不同报表，保护币种、毛利率和缺失值', async () => {
    const row = { SECURITY_CODE: 'AAPL', SECUCODE: 'AAPL.O', REPORT_DATE: '2026-09-26 00:00:00',
      REPORT_TYPE: '单季报', REPORT: '2026/Q4', CURRENCY_ABBR: 'USD', AMOUNT: 200, STD_ITEM_CODE: '004001999' };
    const send = (data: unknown[]) => remote.mockResolvedValueOnce(Response.json({ success: true, result: { data } }));
    send([row, { ...row, STD_ITEM_CODE: '004005999', AMOUNT: 80 }]);
    const income = await loadReport('AAPL', 'INCOME', signal);
    send([{ ...row, REPORT_DATE: '2026-06-27', STD_ITEM_CODE: '004005999' }]);
    const balance = await loadReport('AAPL', 'BALANCE', signal);
    const financials = quarterlyStatements(income, balance);
    expect(financials).toMatchObject({ gross_margin: [40], net_margin: [null], total_assets: [null], balance_summary: null });
    const data = supplementDashboard(undefined, { financials });
    expect(data?.snapshot.gross_margin).toBe(0.4);
    send([{ ...row, CURRENCY_ABBR: 'CNY' }]);
    await expect(loadReport('AAPL', 'INCOME', signal)).rejects.toThrow();
    send([{ ...row, SECURITY_CODE: 'MSFT' }]);
    await expect(loadReport('AAPL', 'INCOME', signal)).rejects.toThrow();
  });
  it('拒绝跨标的、未来及重复文章，检索线索不参与情绪或重大事件判断', async () => {
    const story = { title: 'AAPL', url: 'https://example.org/a', time: Date.now() - 1000, tickers: ['aapl'] };
    remote.mockResolvedValue(Response.json({ stories: [story, story, { ...story, url: 'https://example.org/b', tickers: ['other'] },
      { ...story, url: 'https://example.org/c', time: Date.now() + 1000 }, { ...story, url: 'file:///tmp/item' }] }));
    const { items } = await loadNewsLeads('AAPL', signal);
    expect(items).toHaveLength(1);
    expect(currentNewsSamples(items)).toHaveLength(0);
    expect(filterBreakingNews(items)).toHaveLength(0);
  });
});
