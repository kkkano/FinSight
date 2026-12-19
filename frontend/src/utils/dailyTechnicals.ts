import type { DailyPoint } from '../api/dailyHistory';
import type { IndicatorSeries, TechnicalData } from '../types/dashboard';

function average(values: number[], count: number) {
  if (values.length < count) return null;
  return values.slice(-count).reduce((sum, value) => sum + value, 0) / count;
}

/** 与服务端日线序列对齐，使用简单滚动 RSI、递推 EMA 和样本标准差。 */
export function dailyTechnicals(points: DailyPoint[]) {
  if (points.length < 20) return null;
  const closes = points.map((point) => point.close);
  const series: IndicatorSeries = {
    dates: [], rsi: [], macd: [], macd_signal: [], macd_histogram: [], bb_upper: [], bb_middle: [], bb_lower: [],
  };
  let fast = closes[0];
  let slow = closes[0];
  let signal = 0;
  for (const [i, close] of closes.entries()) {
    fast += (close - fast) * 2 / 13;
    slow += (close - slow) * 2 / 27;
    const macd = fast - slow;
    signal += (macd - signal) * 2 / 10;
    if (i < closes.length - 120) continue;
    series.dates.push(points[i].time);
    series.macd.push(i >= 25 ? macd : null);
    series.macd_signal.push(i >= 33 ? signal : null);
    series.macd_histogram.push(i >= 33 ? macd - signal : null);
    let gain = 0;
    let loss = 0;
    for (let j = Math.max(1, i - 13); j <= i; j++) {
      const delta = closes[j] - closes[j - 1];
      gain += Math.max(delta, 0);
      loss += Math.max(-delta, 0);
    }
    series.rsi.push(i >= 14 && gain + loss > 0 ? 100 * gain / (gain + loss) : null);
    const window = closes.slice(Math.max(0, i - 19), i + 1);
    const mean = average(window, 20);
    const width = mean == null ? 0 : 2 * Math.sqrt(window.reduce((total, v) => total + (v - mean) ** 2, 0) / 19);
    series.bb_middle.push(mean);
    series.bb_upper.push(mean == null ? null : mean + width);
    series.bb_lower.push(mean == null ? null : mean - width);
  }
  const volume = points.slice(-20).flatMap(({ volume }) => volume == null ? [] : [volume]);
  const technicals: TechnicalData = {
    close: closes.at(-1), ma5: average(closes, 5), ma10: average(closes, 10), ma20: average(closes, 20),
    ma50: average(closes, 50), ma100: average(closes, 100), ma200: average(closes, 200),
    ema12: fast, ema26: closes.length >= 26 ? slow : null, rsi: series.rsi.at(-1),
    macd: series.macd.at(-1), macd_signal: series.macd_signal.at(-1), macd_hist: series.macd_histogram.at(-1),
    bollinger_lower: series.bb_lower.at(-1), bollinger_middle: series.bb_middle.at(-1),
    bollinger_upper: series.bb_upper.at(-1), avg_volume: average(volume, 20), support_levels: [], resistance_levels: [],
  };
  const { close, ma20, ma50, macd, macd_signal: signalLine } = technicals;
  if (close != null && ma20 != null && ma50 != null) {
    technicals.trend = close > ma20 && ma20 > ma50 ? 'bullish' : close < ma20 && ma20 < ma50 ? 'bearish' : 'neutral';
  }
  if (macd != null && signalLine != null) technicals.momentum = macd > signalLine ? 'bullish' : 'bearish';
  return { technicals, series };
}
