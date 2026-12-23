"""Public technical indicator computation utilities.

Extracts and expands the indicator logic from TechnicalAgent into a
reusable, pure-function interface that operates on a standard OHLCV
pandas DataFrame.
"""

import logging
from typing import Any, Optional

import numpy as np
import pandas as pd
from backend.utils.quote import safe_float

logger = logging.getLogger(__name__)

# Minimum data points required for meaningful indicator computation
_MIN_POINTS = 30

def _calc_ma(series: pd.Series, window: int) -> Optional[float]:
    """Simple moving average of the last value."""
    if len(series) < window:
        return None
    return safe_float(series.rolling(window=window).mean().iloc[-1])


def _calc_ema(series: pd.Series, span: int) -> Optional[float]:
    """Exponential moving average of the last value."""
    if len(series) < span:
        return None
    return safe_float(series.ewm(span=span, adjust=False).mean().iloc[-1])


def _calc_rsi_series(series: pd.Series, window: int = 14) -> pd.Series:
    """Relative Strength Index series using Wilder's RMA smoothing (alpha=1/window).

    首值取前 window 个涨跌额的算术平均，后续按 Wilder 递推平滑；
    无波动（平均涨幅与平均跌幅同为 0）返回中性值 50.0。
    """
    n = len(series)
    result = pd.Series(np.nan, index=series.index, dtype=float)
    if n < window + 1:
        return result
    values = series.astype(float).to_numpy()
    diffs = np.diff(values)
    gains = np.where(diffs > 0, diffs, 0.0)
    losses = np.where(diffs < 0, -diffs, 0.0)

    avg_gain = float(np.mean(gains[:window]))
    avg_loss = float(np.mean(losses[:window]))

    def _rsi_from_avgs(g: float, l_val: float) -> float:
        if g == 0.0 and l_val == 0.0:
            return 50.0
        if l_val == 0.0:
            return 100.0
        if g == 0.0:
            return 0.0
        rs = g / l_val
        return 100.0 - (100.0 / (1.0 + rs))

    out = np.full(n, np.nan, dtype=float)
    out[window] = _rsi_from_avgs(avg_gain, avg_loss)
    for i in range(window, len(diffs)):
        avg_gain = (avg_gain * (window - 1) + gains[i]) / window
        avg_loss = (avg_loss * (window - 1) + losses[i]) / window
        out[i + 1] = _rsi_from_avgs(avg_gain, avg_loss)
    return pd.Series(out, index=series.index, dtype=float)


def _calc_rsi(series: pd.Series, window: int = 14) -> Optional[float]:
    """Relative Strength Index (Wilder smoothing)."""
    if len(series) < window + 1:
        return None
    return safe_float(_calc_rsi_series(series, window=window).iloc[-1])


def _calc_macd(
    series: pd.Series,
    fast: int = 12,
    slow: int = 26,
    signal_period: int = 9,
) -> tuple[Optional[float], Optional[float], Optional[float]]:
    """MACD line, signal line, histogram."""
    if len(series) < slow:
        return None, None, None
    ema_fast = series.ewm(span=fast, adjust=False).mean()
    ema_slow = series.ewm(span=slow, adjust=False).mean()
    macd_line = ema_fast - ema_slow
    signal_line = macd_line.ewm(span=signal_period, adjust=False).mean()
    macd_val = safe_float(macd_line.iloc[-1])
    signal_val = safe_float(signal_line.iloc[-1])
    hist_val = (macd_val - signal_val) if macd_val is not None and signal_val is not None else None
    return macd_val, signal_val, hist_val


def _calc_stochastic(
    high: pd.Series,
    low: pd.Series,
    close: pd.Series,
    k_period: int = 14,
    d_period: int = 3,
) -> tuple[Optional[float], Optional[float]]:
    """Stochastic Oscillator (%K and %D)."""
    if len(close) < k_period:
        return None, None
    lowest_low = low.rolling(window=k_period).min()
    highest_high = high.rolling(window=k_period).max()
    denom = highest_high - lowest_low
    # Avoid division by zero
    denom = denom.replace(0, np.nan)
    k_series = ((close - lowest_low) / denom) * 100
    d_series = k_series.rolling(window=d_period).mean()
    return safe_float(k_series.iloc[-1]), safe_float(d_series.iloc[-1])


def _calc_adx(
    high: pd.Series,
    low: pd.Series,
    close: pd.Series,
    period: int = 14,
) -> Optional[float]:
    """Average Directional Index."""
    if len(close) < period * 2:
        return None
    plus_dm = high.diff()
    minus_dm = -low.diff()
    plus_dm = plus_dm.where((plus_dm > minus_dm) & (plus_dm > 0), 0.0)
    minus_dm = minus_dm.where((minus_dm > plus_dm) & (minus_dm > 0), 0.0)

    tr1 = high - low
    tr2 = (high - close.shift(1)).abs()
    tr3 = (low - close.shift(1)).abs()
    tr = pd.concat([tr1, tr2, tr3], axis=1).max(axis=1)

    atr = tr.ewm(span=period, adjust=False).mean()
    plus_di = 100 * (plus_dm.ewm(span=period, adjust=False).mean() / atr)
    minus_di = 100 * (minus_dm.ewm(span=period, adjust=False).mean() / atr)
    dx_denom = (plus_di + minus_di).replace(0, np.nan)
    dx = ((plus_di - minus_di).abs() / dx_denom) * 100
    adx = dx.ewm(span=period, adjust=False).mean()
    return safe_float(adx.iloc[-1])


def _calc_cci(
    high: pd.Series,
    low: pd.Series,
    close: pd.Series,
    period: int = 20,
) -> Optional[float]:
    """Commodity Channel Index."""
    if len(close) < period:
        return None
    tp = (high + low + close) / 3
    sma_tp = tp.rolling(window=period).mean()
    mad = tp.rolling(window=period).apply(lambda x: np.abs(x - x.mean()).mean(), raw=True)
    mad = mad.replace(0, np.nan)
    cci = (tp - sma_tp) / (0.015 * mad)
    return safe_float(cci.iloc[-1])


def _calc_williams_r(
    high: pd.Series,
    low: pd.Series,
    close: pd.Series,
    period: int = 14,
) -> Optional[float]:
    """Williams %R."""
    if len(close) < period:
        return None
    highest_high = high.rolling(window=period).max()
    lowest_low = low.rolling(window=period).min()
    denom = highest_high - lowest_low
    denom = denom.replace(0, np.nan)
    wr = ((highest_high - close) / denom) * -100
    return safe_float(wr.iloc[-1])


def calculate_kdj(
    kline_data: Any,
    n: int = 9,
    m1: int = 3,
    m2: int = 3,
) -> dict[str, Any]:
    """KDJ 随机指标（A股技术分析常用）。

    计算逻辑：
    - RSV = (收盘价 - n日最低价) / (n日最高价 - n日最低价) * 100
    - K = RSV 的 m1 日移动平均（这里用经典递推 EMA：K = (2*K_prev + RSV) / 3）
    - D = K 的 m2 日移动平均（D = (2*D_prev + K) / 3）
    - J = 3*K - 2*D

    Args:
        kline_data: K线数据，可为 OHLCV DataFrame，或包含 high/low/close 键的 dict 列表。
        n: RSV 回看窗口（默认 9）。
        m1/m2: K/D 平滑参数（默认 3）。

    Returns:
        {"k": [...], "d": [...], "j": [...],
         "latest": {"k", "d", "j", "signal"}}
        signal 取值：超买(J>100) / 超卖(J<0) / 金叉 / 死叉 / 中性。
        数据不足时返回空 dict。
    """
    # 统一成 high / low / close 三条 pandas.Series
    high, low, close = _extract_hlc(kline_data)
    if high is None or low is None or close is None:
        return {}
    if len(close) < n:
        return {}

    lowest_low = low.rolling(window=n, min_periods=1).min()
    highest_high = high.rolling(window=n, min_periods=1).max()
    denom = (highest_high - lowest_low).replace(0, np.nan)
    rsv = ((close - lowest_low) / denom) * 100.0
    # 起始无波动区间用 50 兜底，避免 NaN 污染递推
    rsv = rsv.fillna(50.0)

    # 经典 KDJ 递推平滑（K/D 初值 50，K_t = ((m1-1)*K_{t-1} + RSV_t)/m1）
    k_vals: list[float] = []
    d_vals: list[float] = []
    j_vals: list[float] = []
    k_prev = 50.0
    d_prev = 50.0
    for rsv_val in rsv.to_numpy():
        k_cur = ((m1 - 1) * k_prev + float(rsv_val)) / m1
        d_cur = ((m2 - 1) * d_prev + k_cur) / m2
        j_cur = 3.0 * k_cur - 2.0 * d_cur
        k_vals.append(k_cur)
        d_vals.append(d_cur)
        j_vals.append(j_cur)
        k_prev = k_cur
        d_prev = d_cur

    k_series = pd.Series(k_vals, index=close.index, dtype=float)
    d_series = pd.Series(d_vals, index=close.index, dtype=float)
    j_series = pd.Series(j_vals, index=close.index, dtype=float)

    def _to_list(s: pd.Series) -> list[float | None]:
        return [safe_float(v) if not pd.isna(v) else None for v in s]

    k_latest = safe_float(k_series.iloc[-1])
    d_latest = safe_float(d_series.iloc[-1])
    j_latest = safe_float(j_series.iloc[-1])

    signal = _kdj_signal(k_series, d_series, j_latest)

    return {
        "k": _to_list(k_series),
        "d": _to_list(d_series),
        "j": _to_list(j_series),
        "latest": {
            "k": k_latest,
            "d": d_latest,
            "j": j_latest,
            "signal": signal,
        },
    }


def _kdj_signal(k_series: pd.Series, d_series: pd.Series, j_latest: Optional[float]) -> str:
    """根据 K/D 交叉与 J 值位置给出 KDJ 信号判断。"""
    if j_latest is not None:
        if j_latest > 100:
            return "超买"
        if j_latest < 0:
            return "超卖"
    # 金叉/死叉：比较最近两根 K 与 D 的相对位置
    if len(k_series) >= 2 and len(d_series) >= 2:
        k_now, k_prev = k_series.iloc[-1], k_series.iloc[-2]
        d_now, d_prev = d_series.iloc[-1], d_series.iloc[-2]
        if not (pd.isna(k_now) or pd.isna(k_prev) or pd.isna(d_now) or pd.isna(d_prev)):
            if k_prev <= d_prev and k_now > d_now:
                return "金叉"
            if k_prev >= d_prev and k_now < d_now:
                return "死叉"
    return "中性"


def _extract_hlc(
    kline_data: Any,
) -> tuple[Optional[pd.Series], Optional[pd.Series], Optional[pd.Series]]:
    """从 DataFrame 或 dict 列表中提取 high/low/close 三条序列。"""
    # DataFrame 路径
    if isinstance(kline_data, pd.DataFrame):
        if kline_data.empty:
            return None, None, None
        col_map = {c: c.title() for c in kline_data.columns}
        df = kline_data.rename(columns=col_map)
        if not {"High", "Low", "Close"}.issubset(set(df.columns)):
            return None, None, None
        return (
            df["High"].astype(float),
            df["Low"].astype(float),
            df["Close"].astype(float),
        )
    # dict 列表路径（technical_agent 的 kline_data 格式）
    if isinstance(kline_data, (list, tuple)):
        highs: list[float] = []
        lows: list[float] = []
        closes: list[float] = []
        for item in kline_data:
            if not isinstance(item, dict):
                continue
            h = item.get("high")
            l_val = item.get("low")
            c = item.get("close")
            if h is None or l_val is None or c is None:
                continue
            try:
                highs.append(float(h))
                lows.append(float(l_val))
                closes.append(float(c))
            except (TypeError, ValueError):
                continue
        if not closes:
            return None, None, None
        return pd.Series(highs), pd.Series(lows), pd.Series(closes)
    return None, None, None


def _calc_bollinger_bands(
    close: pd.Series,
    period: int = 20,
    num_std: float = 2.0,
) -> tuple[Optional[float], Optional[float], Optional[float]]:
    """Bollinger Bands (upper, middle, lower)."""
    if len(close) < period:
        return None, None, None
    middle = close.rolling(window=period).mean()
    std = close.rolling(window=period).std()
    upper = middle + num_std * std
    lower = middle - num_std * std
    return (
        safe_float(upper.iloc[-1]),
        safe_float(middle.iloc[-1]),
        safe_float(lower.iloc[-1]),
    )


def _calc_pivot_points(
    high: pd.Series,
    low: pd.Series,
    close: pd.Series,
) -> tuple[list[float], list[float]]:
    """Classic pivot-point support/resistance levels from the last bar."""
    h = safe_float(high.iloc[-1])
    l_val = safe_float(low.iloc[-1])
    c = safe_float(close.iloc[-1])
    if h is None or l_val is None or c is None:
        return [], []
    pivot = (h + l_val + c) / 3
    s1 = 2 * pivot - h
    s2 = pivot - (h - l_val)
    r1 = 2 * pivot - l_val
    r2 = pivot + (h - l_val)
    supports = [round(s1, 4), round(s2, 4)]
    resistances = [round(r1, 4), round(r2, 4)]
    return supports, resistances


def compute_technical_indicators(df: pd.DataFrame) -> dict[str, Any]:
    """Compute technical indicators from OHLCV DataFrame.

    Args:
        df: DataFrame with columns Open, High, Low, Close, Volume.
            Must have at least ``_MIN_POINTS`` rows.

    Returns:
        Dictionary with all computed indicator values.  Returns an empty
        dict if the input is too short.
    """
    if df is None or len(df) < _MIN_POINTS:
        return {}

    # Normalize column names to title-case
    col_map = {c: c.title() for c in df.columns}
    df = df.rename(columns=col_map)

    required = {"Open", "High", "Low", "Close"}
    if not required.issubset(set(df.columns)):
        return {}

    close = df["Close"].astype(float)
    high = df["High"].astype(float)
    low = df["Low"].astype(float)
    volume = df["Volume"].astype(float) if "Volume" in df.columns else pd.Series(dtype=float)

    last_close = safe_float(close.iloc[-1])
    if last_close is None:
        return {}

    # Moving averages
    ma5 = _calc_ma(close, 5)
    ma10 = _calc_ma(close, 10)
    ma20 = _calc_ma(close, 20)
    ma50 = _calc_ma(close, 50)
    ma100 = _calc_ma(close, 100)
    ma200 = _calc_ma(close, 200)
    ema12 = _calc_ema(close, 12)
    ema26 = _calc_ema(close, 26)

    # RSI
    rsi = _calc_rsi(close, 14)
    rsi_state = "neutral"
    if rsi is not None:
        if rsi >= 70:
            rsi_state = "overbought"
        elif rsi <= 30:
            rsi_state = "oversold"

    # MACD
    macd_val, macd_signal, macd_hist = _calc_macd(close)

    # Stochastic
    stoch_k, stoch_d = _calc_stochastic(high, low, close)

    # KDJ（A股常用随机指标）
    kdj = calculate_kdj(df)
    kdj_latest = kdj.get("latest") if isinstance(kdj, dict) else None

    # ADX
    adx = _calc_adx(high, low, close)

    # CCI
    cci = _calc_cci(high, low, close)

    # Williams %R
    williams_r = _calc_williams_r(high, low, close)

    # Bollinger Bands
    bb_upper, bb_middle, bb_lower = _calc_bollinger_bands(close)

    # Pivot support / resistance
    support_levels, resistance_levels = _calc_pivot_points(high, low, close)

    # Average volume (20-day)
    avg_volume: Optional[float] = None
    if len(volume) >= 20:
        avg_volume = safe_float(volume.tail(20).mean())

    # Trend determination
    trend = "neutral"
    if ma20 is not None and ma50 is not None:
        if last_close > ma20 > ma50:
            trend = "bullish"
        elif last_close < ma20 < ma50:
            trend = "bearish"

    # Momentum assessment
    momentum = "neutral"
    if macd_val is not None and macd_signal is not None:
        if macd_val > macd_signal:
            momentum = "bullish"
        else:
            momentum = "bearish"

    return {
        "close": last_close,
        "trend": trend,
        "momentum": momentum,
        # Moving averages
        "ma5": ma5,
        "ma10": ma10,
        "ma20": ma20,
        "ma50": ma50,
        "ma100": ma100,
        "ma200": ma200,
        "ema12": ema12,
        "ema26": ema26,
        # RSI
        "rsi": rsi,
        "rsi_state": rsi_state,
        # MACD
        "macd": macd_val,
        "macd_signal": macd_signal,
        "macd_hist": macd_hist,
        # Stochastic
        "stoch_k": stoch_k,
        "stoch_d": stoch_d,
        # KDJ（A股常用）
        "kdj_k": kdj_latest.get("k") if isinstance(kdj_latest, dict) else None,
        "kdj_d": kdj_latest.get("d") if isinstance(kdj_latest, dict) else None,
        "kdj_j": kdj_latest.get("j") if isinstance(kdj_latest, dict) else None,
        "kdj_signal": kdj_latest.get("signal") if isinstance(kdj_latest, dict) else None,
        # ADX
        "adx": adx,
        # CCI
        "cci": cci,
        # Williams %R
        "williams_r": williams_r,
        # Bollinger Bands
        "bollinger_upper": bb_upper,
        "bollinger_middle": bb_middle,
        "bollinger_lower": bb_lower,
        # Support / Resistance
        "support_levels": support_levels,
        "resistance_levels": resistance_levels,
        # Volume
        "avg_volume": avg_volume,
        # 口径元数据，供模型与前端准确标注指标定义
        "indicator_method": {
            "rsi": "wilder_rma(window=14, flat=50)",
            "macd_hist": "dif_minus_dea(12,26,9)",
            "kdj": "classic_init_50(9,3,3)",
            "bollinger_std": "sample_ddof_1(20,2)",
            "bars_used": int(len(close)),
        },
    }


def compute_indicator_series(df: pd.DataFrame, n_days: int = 120) -> dict[str, Any]:
    """Compute last *n_days* of RSI / MACD / Bollinger Band time series.

    Returns a dict matching the ``IndicatorSeries`` schema.  Returns an
    empty dict if the input is too short.
    """
    if df is None or len(df) < _MIN_POINTS:
        return {}

    col_map = {c: c.title() for c in df.columns}
    df = df.rename(columns=col_map)

    if "Close" not in df.columns:
        return {}

    close = df["Close"].astype(float)

    # --- RSI series (Wilder RMA) ---
    rsi_series = _calc_rsi_series(close, window=14)

    # --- MACD series ---
    ema_fast = close.ewm(span=12, adjust=False).mean()
    ema_slow = close.ewm(span=26, adjust=False).mean()
    macd_line = ema_fast - ema_slow
    signal_line = macd_line.ewm(span=9, adjust=False).mean()
    macd_hist = macd_line - signal_line

    # --- Bollinger Bands series ---
    bb_mid = close.rolling(window=20).mean()
    bb_std = close.rolling(window=20).std()
    bb_up = bb_mid + 2.0 * bb_std
    bb_lo = bb_mid - 2.0 * bb_std

    # Slice last n_days
    n = min(n_days, len(close))
    idx = df.index[-n:]

    def _to_list(s: pd.Series) -> list[float | None]:
        sliced = s.reindex(idx)
        return [safe_float(v) if not pd.isna(v) else None for v in sliced]

    dates: list[str] = []
    for i in idx:
        if hasattr(i, "strftime"):
            dates.append(i.strftime("%Y-%m-%d"))
        else:
            dates.append(str(i))

    return {
        "dates": dates,
        "rsi": _to_list(rsi_series),
        "macd": _to_list(macd_line),
        "macd_signal": _to_list(signal_line),
        "macd_histogram": _to_list(macd_hist),
        "bb_upper": _to_list(bb_up),
        "bb_middle": _to_list(bb_mid),
        "bb_lower": _to_list(bb_lo),
    }
