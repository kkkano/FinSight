"""原生研究专用的美股日线后备源。报价、历史和指标共用同一份已收盘行情。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from datetime import date, datetime, timedelta
from functools import lru_cache
import re
from threading import Lock
from time import monotonic
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from backend.services.market_data_gateway import (
    MarketDataGateway, MarketDataValidationError, _quote_from_kline_provider, validate_quote_payload,
)
from backend.services.market_history_view import clip_history_period
from backend.services.market_hours import filter_open_daily_bars
from backend.tools.http import _http_get_no_retry
from ..envelope import provider_facts
from .normalize import rate_limited


def _tencent_daily(symbol: str, period: str, interval: str) -> dict:
    code = f"{symbol}.OQ"
    bars_count = 1260 if period in {"5y", "max"} else 520
    # 与看板保持一致，只允许同一标的按交易所后缀纠正一次。
    for _ in range(2):
        key = f"us{code}"
        response = _http_get_no_retry(
            f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={key},day,,,{bars_count},", timeout=4,
        )
        response.raise_for_status()
        payload = response.json()
        item = payload["data"][key]
        quote = item["qt"][key]
        if payload.get("code") != 0 or not isinstance(quote, list) or len(quote) < 36 or quote[35] != "USD":
            raise MarketDataValidationError("备用日线缺少美元报价")
        if quote[2] not in {f"{symbol}.{suffix}" for suffix in ("OQ", "N", "AM")}:
            raise MarketDataValidationError("备用日线标的不符")
        if quote[2] == code:
            break
        code = quote[2]
    else:
        raise MarketDataValidationError("备用日线交易所不符")

    bars = []
    for row in item["day"]:
        if not isinstance(row, list) or len(row) < 6 or date.fromisoformat(row[0]).isoformat() != row[0]:
            raise MarketDataValidationError("备用日线格式无效")
        bars.append(dict(zip(("time", "open", "close", "high", "low", "volume"), row)))
    bars = filter_open_daily_bars(bars, symbol=symbol)
    today = datetime.now(ZoneInfo("America/New_York")).date()
    if len(bars) < 2 or date.fromisoformat(bars[-1]["time"]) < today - timedelta(days=7):
        raise MarketDataValidationError("备用日线缺失或过期")
    return {"kline_data": bars, "interval": "1d", "currency": "USD", "price_basis": "unknown",
            "source_timestamp": bars[-1]["time"], "source_time_precision": "date",
            "source_timezone": "America/New_York", "source_url": f"https://gu.qq.com/us{code}"}


def _nasdaq_number(value: object) -> float:
    text = str(value or "").strip().replace(",", "").replace("$", "")
    if not text or text in {"--", "N/A", "n/a"}:
        raise MarketDataValidationError("Nasdaq 日线缺少数值")
    number = float(text)
    if number < 0:
        raise MarketDataValidationError("Nasdaq 日线数值无效")
    return number


def _nasdaq_daily(symbol: str, period: str, interval: str) -> dict:
    """Nasdaq 历史接口的无密钥日线备用源，覆盖最长约十年。"""
    if interval != "1d":
        raise MarketDataValidationError("Nasdaq 备用源只支持日线")
    period_days = {
        "1mo": 31, "3mo": 92, "6mo": 184, "ytd": 366, "1y": 366,
        "2y": 731, "5y": 1827, "10y": 3652, "max": 3652,
    }
    days = period_days.get(period, 366)
    end = datetime.now(ZoneInfo("America/New_York")).date()
    start = end - timedelta(days=days)
    index_symbols = {"^IXIC": "COMP", "^NDX": "NDX"}
    query_symbol = index_symbols.get(symbol, symbol)
    headers = {
        "Accept": "application/json, text/plain, */*",
        "Referer": "https://www.nasdaq.com/",
        "User-Agent": "Mozilla/5.0",
    }
    rows = None
    asset_classes = ("index",) if symbol in index_symbols else ("etf", "stocks")
    for asset_class in asset_classes:
        query = urlencode({
            "assetclass": asset_class,
            "fromdate": start.isoformat(),
            "todate": end.isoformat(),
            "limit": 5000,
        })
        url = f"https://api.nasdaq.com/api/quote/{query_symbol}/historical?{query}"
        try:
            response = _http_get_no_retry(url, headers=headers, timeout=8)
        except Exception:
            # 共享无重试连接池偶尔会复用已被 Nasdaq 关闭的连接，换一个短生命周期
            # 客户端重试一次，不改变供应商顺序或数据校验合同。
            import requests
            response = requests.get(url, headers=headers, timeout=8)
        if response.status_code != 200:
            continue
        candidate = response.json()
        candidate_rows = ((candidate.get("data") or {}).get("tradesTable") or {}).get("rows")
        if isinstance(candidate_rows, list) and candidate_rows:
            rows = candidate_rows
            break
    if not rows:
        raise MarketDataValidationError("Nasdaq 备用源没有返回日线")

    bars = []
    for row in reversed(rows):
        if not isinstance(row, dict):
            continue
        try:
            day = datetime.strptime(str(row["date"]), "%m/%d/%Y").date().isoformat()
            bars.append({
                "time": day,
                "open": _nasdaq_number(row["open"]),
                "high": _nasdaq_number(row["high"]),
                "low": _nasdaq_number(row["low"]),
                "close": _nasdaq_number(row["close"]),
                "volume": 0.0 if str(row.get("volume") or "").strip() in {"", "--", "N/A", "n/a"}
                else _nasdaq_number(row["volume"]),
            })
        except (KeyError, TypeError, ValueError):
            continue
    if len(bars) < 2:
        raise MarketDataValidationError("Nasdaq 备用源日线格式无效")
    return {
        "kline_data": bars,
        "period": period,
        "interval": "1d",
        "currency": "USD",
        "price_basis": "unknown",
        "source_timestamp": bars[-1]["time"],
        "source_time_precision": "date",
        "source_timezone": "America/New_York",
        "source_url": f"https://www.nasdaq.com/market-activity/{query_symbol.lower()}/historical",
    }


_daily = MarketDataGateway(providers={"tencent": _tencent_daily}, primary_provider="tencent")
_primary_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="research-prices")
_BACKUP_AFTER_SECONDS = 2.0


@lru_cache(maxsize=128)
def _symbol_lock(symbol: str):
    # 同一标的并发查询报价、历史和指标时，只由首个调用填充日线缓存。
    return Lock()


def _primary(ticker: str, period: str | None, interval: str) -> dict:
    if period is None:
        from backend.services.market_data_gateway import get_market_data_gateway
        return get_market_data_gateway().get_quote(ticker)
    from backend.tools.price import get_stock_historical_data
    return get_stock_historical_data(ticker, period=period, interval=interval)


def _query_primary(ticker: str, period: str | None, interval: str) -> dict:
    try:
        result = _primary(ticker, period, interval)
    except Exception as exc:
        if not rate_limited(exc):
            raise
        result = {"status": "error", "error_code": "provider_rate_limited", "attempted_providers": ["yfinance"]}
    if rate_limited(result) and (result.get("error_code") or result.get("status") == "error" or not result.get("provider")):
        return {**result, "status": "error", "error_code": "market_data_unavailable", "provider": None,
                "fallback_used": False, "partial": False, "missing_sources": [],
                "attempted_providers": result.get("attempted_providers") or ["yfinance"],
                "provider_failures": result.get("provider_failures") or ["provider_rate_limited"]}
    if "provider" in result:
        primary = [result["provider"]] if result["provider"] else []
        return {**result, **provider_facts(result, "quote" if period is None else "series"),
                "attempted_providers": result.get("attempted_providers") or primary}
    return result


def _widened_period_for_warmup(period: str | None, warmup_bars: int, as_of: datetime | None = None) -> str | None:
    if period is None or (warmup_bars <= 0 and as_of is None):
        return period
    period_days = {"1mo": 31, "3mo": 92, "6mo": 184, "ytd": 366, "1y": 366,
                   "2y": 731, "5y": 1827, "10y": 3652, "max": 3652}
    if period not in period_days:
        return period
    history_lag_days = 0
    if as_of is not None:
        today = datetime.now(ZoneInfo("America/New_York")).date()
        anchor_date = as_of.date() if isinstance(as_of, datetime) else as_of
        history_lag_days = max(0, (today - anchor_date).days)
    warmup_days = int(warmup_bars * 1.6) + 15 if warmup_bars > 0 else 0
    total_days = history_lag_days + period_days[period] + warmup_days
    # 腾讯接口的 5 年窗口已经是固定的 1260 根日线，继续放大请求只会触发
    # 更慢的长窗口源，并不会增加同一备用源能返回的历史长度。
    if period in {"5y", "10y", "max"} and history_lag_days == 0:
        return period
    if total_days <= 31:
        return "1mo"
    if total_days <= 92:
        return "3mo"
    if total_days <= 184:
        return "6mo"
    if total_days <= 366:
        return "1y"
    if total_days <= 731:
        return "2y"
    if total_days <= 1827:
        return "5y"
    if total_days <= 3652:
        return "10y"
    return "max"


def research_prices(
    ticker: str,
    *,
    period: str | None = None,
    interval: str = "1d",
    warmup_bars: int = 0,
    as_of: datetime | None = None,
) -> dict:
    """主网关慢时提前查询日线。未指定区间时返回最近收盘报价；支持历史截至日与预热交易日。"""
    symbol = ticker.strip().upper()
    warmup = max(0, min(250, int(warmup_bars or 0)))
    fetch_period = _widened_period_for_warmup(period, warmup, as_of=as_of)
    is_us_symbol = bool(re.fullmatch(r"[A-Z]{1,5}", symbol))
    is_nasdaq_index = symbol in {"^IXIC", "^NDX"}
    if (not (is_us_symbol or is_nasdaq_index) or interval != "1d"
            or period not in {None, "1mo", "3mo", "6mo", "ytd", "1y", "2y", "5y", "10y", "max"}):
        raw = _query_primary(ticker, fetch_period, interval)
        return clip_history_period(raw, period, now=as_of, warmup_bars=warmup) if period and not raw.get("error_code") else raw
    started = monotonic()
    primary = _primary_pool.submit(copy_context().run, _query_primary, ticker, fetch_period, interval)
    try:
        result = primary.result(timeout=_BACKUP_AFTER_SECONDS)
    except TimeoutError:
        result = None
    if result is not None and result.get("error_code") != "market_data_unavailable":
        return clip_history_period(result, period, now=as_of, warmup_bars=warmup) if period else result
    backup_period = "5y" if fetch_period in {"5y", "max"} else ("2y" if (warmup > 0 or as_of is not None) else "1y")
    # 腾讯财经覆盖近五年，十年窗口优先使用 Nasdaq 历史接口，避免把半截数据误当完整窗口。
    if is_nasdaq_index or period in {"10y", "max"} or fetch_period in {"10y", "max"}:
        try:
            backup = _nasdaq_daily(symbol, period or fetch_period or "10y", interval)
            backup = {**backup, "status": "degraded", "provider": "nasdaq", "source": "nasdaq",
                      "attempted_providers": ["nasdaq"], "provider_failures": []}
        except Exception:
            backup = {"error_code": "market_data_unavailable", "attempted_providers": ["nasdaq"],
                      "provider_failures": ["provider_request_failed"]}
    else:
        with _symbol_lock(symbol):
            backup = _daily.get_kline(symbol, period=backup_period, interval="1d")
    if result is None:
        # 慢请求可能在备用源取数期间完成。备用源也失败时，给主网关留出恢复时间。
        remaining = max(0, 10 - (monotonic() - started)) if backup.get("error_code") else 0
        try:
            result = primary.result(timeout=remaining)
        except TimeoutError:
            primary.cancel()
            result = {"status": "error", "error_code": "market_data_unavailable", "error": "market_data_unavailable",
                      "attempted_providers": ["market_data_gateway"], "provider_failures": ["provider_timeout"]}
        if result.get("error_code") != "market_data_unavailable":
            return clip_history_period(result, period, now=as_of, warmup_bars=warmup) if period else result
    attempts = {"partial": False, "missing_sources": [],
                "attempted_providers": [*(result.get("attempted_providers") or ["market_data_gateway"]),
                                        *(backup.get("attempted_providers") or ["tencent"])],
                "provider_failures": [*result.get("provider_failures", []), *backup.get("provider_failures", [])]}
    if backup.get("error_code"):
        return {**result, **attempts, "provider": None, "fallback_used": False}
    backup_provider = backup.get("provider") or backup.get("source") or "tencent"
    provider_label = "Nasdaq" if backup_provider == "nasdaq" else "腾讯财经"
    notes = [f"已切换至{provider_label}，使用已收盘的美元日线。"]
    if rate_limited(result):
        notes.insert(0, "Yahoo 财经暂时限制了请求。")
    backup = {**backup, "provider": backup_provider, "source": backup_provider,
              "fallback_used": True, "degraded_quality": True}
    if period is None:
        # 只用最近两根已收盘日线计算涨跌，沿用主网关的交易日与报价校验。
        recent = {**backup, "kline_data": backup["kline_data"][-2:]}
        try:
            raw = _quote_from_kline_provider(lambda *_: recent)(symbol)
            quote, _ = validate_quote_payload(raw)
        except MarketDataValidationError:
            return {**result, **attempts, "provider": None, "fallback_used": False,
                    "provider_failures": [*attempts["provider_failures"], "invalid_provider_data"]}
        backup = {key: value for key, value in backup.items() if key not in {"period", "interval", "kline_data"}}
        return {**backup, **attempts, "capability": "quote", "data": quote, "quote": quote,
                "data_kind": quote["data_kind"], "notes": notes}
    return clip_history_period({**backup, **attempts, "notes": notes}, period, now=as_of, warmup_bars=warmup)
