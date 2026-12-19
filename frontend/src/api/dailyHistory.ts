import { apiClient } from './client';
import type { KlineData, KlineResponse } from '../types';

export type DailyPoint = Pick<KlineData, 'time' | 'close'> & Partial<KlineData>;
export function isCandle(point: DailyPoint): point is KlineData {
  return point.low != null && point.low > 0 && point.high != null && point.open != null
    && [point.open, point.high, point.low, point.close].every(Number.isFinite)
    && point.low <= Math.min(point.open, point.close) && point.high >= Math.max(point.open, point.close);
}

export interface DailyHistory {
  points: DailyPoint[];
  meta: Pick<KlineResponse['data'], 'as_of' | 'provider' | 'currency'>
    & Partial<Pick<KlineResponse['data'], 'quality' | 'degraded' | 'source' | 'error_code'>>;
  company?: { name: string; exchange: string };
  marketCap?: number;
  cached?: boolean;
}

function validDay(day: string) {
  const time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}

async function gatewayHistory(symbol: string, signal: AbortSignal): Promise<DailyHistory> {
  const { ticker, data } = await apiClient.fetchKline(symbol, '1y', '1d', signal);
  const bars = data.kline_data?.length ? data.kline_data : data.data;
  if (ticker?.toUpperCase() !== symbol || ['error', 'empty', 'missing'].includes(data.status ?? '') || !Array.isArray(bars) || !bars.length) {
    throw new Error('未取得日线');
  }
  const points = bars.map(({ time, open, high, low, close, volume }) => ({ time: time.slice(0, 10), open, high, low, close, volume }));
  if (points.some(({ time, close }, i) => !validDay(time) || !Number.isFinite(close) || close <= 0
      || (i > 0 && points[i - 1].time >= time))) throw new Error('日线数据无效');
  const { as_of, currency, source, provider, quality, degraded, error_code } = data;
  if (/^[A-Z]{1,5}$/.test(symbol)) {
    const end = lastCompletedDay(new Date());
    if (currency && currency !== 'USD') throw new Error('日线币种不符');
    if (points.at(-1)!.time > new Date().toISOString().slice(0, 10)) throw new Error('日线日期无效');
    if (points.at(-1)!.time > end) points.pop();
    const latest = points.at(-1);
    if (!latest || Date.parse(end) - Date.parse(latest.time) > 7 * 86400000) throw new Error('日线未更新');
  }
  if (points.some((row) => ((row.open != null || row.high != null || row.low != null) && !isCandle(row))
      || (row.volume != null && (!Number.isFinite(row.volume) || row.volume < 0)))) {
    throw new Error('日线开高低收无效');
  }
  return { points, meta: {
    as_of: points.length === bars.length ? as_of : points.at(-1)!.time,
    currency, source, provider: provider || source, quality, degraded, error_code,
  } };
}

// 只取美股已结束交易日。美东 16 点前保守沿用上一交易日，避免把盘中价格标成收盘价。
function lastCompletedDay(now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const day = new Date(`${fields.year}-${fields.month}-${fields.day}T00:00:00Z`);
  if (Number(fields.hour) < 16) day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

// 仅缓存这一标签页验证过的备用日线，刷新后先显示上次的收盘日期，再请求更新。
export function cachedDailyHistory(symbol: string): DailyHistory | undefined {
  try {
    const raw = sessionStorage.getItem(`fs:daily:v1:${symbol}`);
    if (!raw) return;
    const saved = JSON.parse(raw);
    const points: DailyPoint[] = saved.points;
    const end = lastCompletedDay(new Date());
    if (saved.symbol !== symbol || !Number.isFinite(saved.at) || saved.at > Date.now() || Date.now() - saved.at > 86400000
        || !Array.isArray(points) || points.length < 2 || points.length > 260
        || points.some((row, i) => !isCandle(row) || !Number.isFinite(row.volume) || row.volume! < 0
          || !validDay(row.time) || row.time > end || (i > 0 && row.time <= points[i - 1].time))) return;
    const asOf = points.at(-1)!.time;
    if (Date.parse(end) - Date.parse(asOf) > 7 * 86400000) return;
    return { points, meta: { provider: 'tencent', as_of: asOf, currency: 'USD', degraded: true }, cached: true };
  } catch {
    return undefined;
  }
}

async function tencentHistory(symbol: string, signal: AbortSignal): Promise<DailyHistory> {
  // 腾讯用带交易所后缀的代码查整段历史。按返回的报价标识确认交易所，最多再请求一次。
  let code = `${symbol}.OQ`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const key = `us${code}`;
    const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${key},day,,,260,`;
    const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('备用行情请求失败');
    const payload = await response.json();
    const values = payload?.data?.[key];
    const quote = values?.qt?.[key];
    const returned = quote?.[2];
    if (payload?.code !== 0 || !Array.isArray(quote) || (quote[35] && quote[35] !== 'USD') || !['OQ', 'N', 'AM'].some((suffix) => returned === `${symbol}.${suffix}`)) {
      throw new Error('备用行情代码不符');
    }
    if (returned !== code) {
      code = returned;
      continue;
    }
    const days: unknown = values.day;
    if (!Array.isArray(days)) throw new Error('备用行情缺少日线');
    const end = lastCompletedDay(new Date());
    const points: DailyPoint[] = [];
    for (const row of days) {
      if (!Array.isArray(row)) throw new Error('备用行情格式无效');
      const [time, open, close, high, low, volume] = row;
      if (typeof time !== 'string' || !validDay(time) || time <= (points.at(-1)?.time ?? '')) {
        throw new Error('备用行情日期无效');
      }
      if (time > end) continue;
      // 原始日线的字段顺序为日期、开、收、高、低、量，部分日期还带有分红说明。
      const prices = [open, close, high, low, volume];
      if (prices.some((value) => typeof value !== 'string' || !value.trim() || !Number.isFinite(Number(value)))
        || Number(low) <= 0 || Number(volume) < 0 || Number(high) < Math.max(Number(open), Number(close))
        || Number(low) > Math.min(Number(open), Number(close))) throw new Error('备用行情价格无效');
      points.push({ time, open: Number(open), close: Number(close), high: Number(high), low: Number(low), volume: Number(volume) });
    }
    const latest = points.at(-1);
    if (!latest || points.length < 2 || Date.parse(end) - Date.parse(latest.time) > 7 * 86400000) {
      throw new Error('备用行情未更新');
    }
    const exchange = code.endsWith('.OQ') ? 'NASDAQ' : code.endsWith('.N') ? 'NYSE' : 'ASE';
    const name = typeof quote[1] === 'string' ? quote[1].trim() : '';
    // 用同一收盘日的股数和股价交叉检查市值（原始单位为亿美元）。
    const cap = Number(quote[45]) * 1e8;
    const shares = Number(quote[62]);
    const validCap = String(quote[30]).slice(0, 10) === latest.time && Number(quote[3]) === latest.close
      && Number.isFinite(cap) && cap > 0 && Math.abs(shares * latest.close / cap - 1) < 0.001;
    return {
      points, company: name ? { name, exchange } : undefined, marketCap: validCap ? cap : undefined,
      meta: { provider: 'tencent', currency: 'USD', as_of: latest.time, quality: 'degraded', degraded: true },
    };
  }
  throw new Error('无法确认上市交易所');
}

export const PRIMARY_KLINE_WAIT_MS = 2500;

export async function loadDailyHistory(symbol: string, signal: AbortSignal): Promise<DailyHistory> {
  const ticker = symbol.trim().toUpperCase();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  const deadline = setTimeout(cancel, 8000);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const primary = gatewayHistory(ticker, controller.signal);
    if (!/^[A-Z]{1,5}$/.test(ticker)) return await primary;
    // 快速返回时只访问本站。慢请求仍可在备用源失败时完成。
    const first = await Promise.race([
      primary.catch(() => null),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PRIMARY_KLINE_WAIT_MS); }),
    ]);
    if (first) return first;
    controller.signal.throwIfAborted();
    const history = await Promise.any([primary, tencentHistory(ticker, controller.signal)]);
    controller.signal.throwIfAborted();
    if (history.meta.provider === 'tencent') {
      try {
        sessionStorage.setItem(`fs:daily:v1:${ticker}`, JSON.stringify({ symbol: ticker, at: Date.now(), points: history.points }));
      } catch { /* 存储空间不足时仍可显示本次数据。 */ }
    }
    return history;
  } finally {
    clearTimeout(timer);
    clearTimeout(deadline);
    signal.removeEventListener('abort', cancel);
    controller.abort();
  }
}

export function periodRows(points: DailyPoint[], months: number) {
  if (!points.length) return [];
  const end = new Date(points.at(-1)!.time.slice(0, 10));
  const day = end.getUTCDate();
  end.setUTCMonth(end.getUTCMonth() - months + 1, 0);
  end.setUTCDate(Math.min(day, end.getUTCDate()));
  const start = end.toISOString().slice(0, 10);
  return points.filter((point) => point.time.slice(0, 10) >= start);
}
