"""免 Key 官方与公开金融数据目录：统一检索、参数说明、缓存与只读取数。

内置 6 个无需 API Key 的公开数据源（9 个只读接口），通过 3 个目录工具暴露：
- ustreasury：美国财政部日频国债收益率曲线、每日联邦债务、存量美债平均付息利率
- nyfed：纽约联储 EFFR（含政策目标区间）、SOFR、OBFR、TGCR、BGCR
- worldbank：世界银行 WDI 跨国年度宏观指标
- frankfurter：欧洲央行每日参考汇率（约 30 种货币）
- binance：币安官方纯行情域（data-api.binance.vision）24h 现货行情与 K 线
- alternativeme：加密市场恐惧与贪婪指数
"""
from __future__ import annotations

import csv
from dataclasses import dataclass
from datetime import datetime, timezone
import io
import math
import os
import re
from threading import Lock
import time
from typing import Any, Callable
import unicodedata
from urllib.parse import urlencode

from .http import _http_get_no_retry

_DEFAULT_TIMEOUT = 12
_MAX_RESPONSE_BYTES = 2 * 1024 * 1024  # 2 MiB 安全上限
_CACHE_MAX_ENTRIES = 256
_CACHE_LOCK = Lock()
_TTL_CACHE: dict[str, tuple[float, Any]] = {}

_OPEN_HEADERS = {
    "User-Agent": "FinSight-OpenData/1.0 (+https://finsight-ai.chat)",
    "Accept": "application/json, text/csv, text/plain;q=0.9, */*;q=0.5",
}


class OpenDataError(ValueError):
    """带稳定错误码的开放数据目录异常。"""

    def __init__(self, code: str, message: str = ""):
        super().__init__(code)
        self.code = code
        self.detail = message


def disabled_items() -> frozenset[str]:
    """读取环境变量 FINSIGHT_DISABLED_TOOLS 与 FINSIGHT_DISABLED_SOURCES（逗号分隔）。"""
    raw = ",".join(
        part for part in (
            os.getenv("FINSIGHT_DISABLED_TOOLS", ""),
            os.getenv("FINSIGHT_DISABLED_SOURCES", ""),
        )
        if part
    )
    return frozenset(item.strip().lower() for item in raw.split(",") if item.strip())


def clear_cache() -> None:
    with _CACHE_LOCK:
        _TTL_CACHE.clear()


def _cached_fetch(url: str, *, ttl_seconds: int, as_text: bool = False) -> Any:
    now = time.monotonic()
    with _CACHE_LOCK:
        entry = _TTL_CACHE.get(url)
        if entry is not None and entry[0] > now:
            return entry[1]
    response = _http_get_no_retry(url, headers=_OPEN_HEADERS, timeout=_DEFAULT_TIMEOUT)
    response.raise_for_status()
    raw_bytes = getattr(response, "content", None)
    if isinstance(raw_bytes, (bytes, bytearray)) and len(raw_bytes) > _MAX_RESPONSE_BYTES:
        raise OpenDataError("tool_provider_error", "upstream_response_too_large")
    value = response.text if as_text else response.json()
    with _CACHE_LOCK:
        if len(_TTL_CACHE) >= _CACHE_MAX_ENTRIES:
            expired = [k for k, (exp, _) in _TTL_CACHE.items() if exp <= now]
            for k in expired:
                _TTL_CACHE.pop(k, None)
            if len(_TTL_CACHE) >= _CACHE_MAX_ENTRIES:
                _TTL_CACHE.clear()
        _TTL_CACHE[url] = (now + ttl_seconds, value)
    return value


def _parse_float(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(float(value)) else None
    text = str(value).strip().replace(",", "")
    if not text or text.lower() in {"n/a", "na", "null", "none", ".", "--"}:
        return None
    try:
        parsed = float(text)
    except ValueError:
        return None
    return parsed if math.isfinite(parsed) else None


def _require_int(args: dict[str, Any], key: str, default: int, minimum: int, maximum: int) -> int:
    value = args.get(key, default)
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise OpenDataError("invalid_tool_arguments", f"{key} must be an integer")
    if not (minimum <= value <= maximum):
        raise OpenDataError("invalid_tool_arguments", f"{key} must be between {minimum} and {maximum}")
    return value


def _iso_date(value: Any, field: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value.strip()):
        raise OpenDataError("invalid_tool_arguments", f"{field} must be YYYY-MM-DD")
    text = value.strip()
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError as exc:
        raise OpenDataError("invalid_tool_arguments", f"invalid date for {field}") from exc
    return text


def _normalize_binance_symbol(raw: Any) -> str:
    if not isinstance(raw, str) or not raw.strip():
        raise OpenDataError("invalid_tool_arguments", "symbol is required")
    cleaned = re.sub(r"[^A-Za-z0-9]", "", raw.strip().upper())
    if cleaned.endswith("USD") and not cleaned.endswith("USDT") and not cleaned.endswith("BUSD"):
        cleaned = cleaned + "T"
    if not re.fullmatch(r"[A-Z0-9]{5,20}", cleaned):
        raise OpenDataError("invalid_tool_arguments", "invalid crypto trading pair symbol")
    return cleaned


@dataclass(frozen=True)
class OpenEndpoint:
    source_id: str
    source_name: str
    name: str
    title: str
    summary: str
    category: str
    aliases: str
    parameters: dict[str, Any]
    example: dict[str, Any]
    runner: Callable[[dict[str, Any]], dict[str, Any]]

    @property
    def full_name(self) -> str:
        return f"{self.source_id}.{self.name}"


# ---------------------------------------------------------------------------
# 1. 美国财政部（US Treasury）
# ---------------------------------------------------------------------------
_TREASURY_FISCAL = "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od"
_TREASURY_TENORS: tuple[tuple[str, str], ...] = (
    ("10 Yr", "10y"),
    ("2 Yr", "2y"),
    ("3 Mo", "3m"),
    ("30 Yr", "30y"),
    ("5 Yr", "5y"),
    ("1 Yr", "1y"),
    ("1 Mo", "1m"),
    ("6 Mo", "6m"),
    ("7 Yr", "7y"),
    ("3 Yr", "3y"),
    ("20 Yr", "20y"),
    ("2 Mo", "2m"),
    ("4 Mo", "4m"),
    ("1.5 Month", "1.5m"),
)


def _run_treasury_yield_curve(args: dict[str, Any]) -> dict[str, Any]:
    current_year = datetime.now(timezone.utc).year
    year = _require_int(args, "year", current_year, 1990, current_year + 1)
    limit = _require_int(args, "limit", 30, 1, 260)
    query = urlencode({
        "type": "daily_treasury_yield_curve",
        "field_tdr_date_value": year,
        "_format": "csv",
    })
    url = f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{year}/all?{query}"
    text = _cached_fetch(url, ttl_seconds=3600, as_text=True)
    reader = csv.DictReader(io.StringIO(text))
    rows: list[dict[str, Any]] = []
    for raw in reader:
        raw_date = (raw.get("Date") or "").strip()
        if not re.fullmatch(r"\d{2}/\d{2}/\d{4}", raw_date):
            continue
        month, day, full_year = raw_date.split("/")
        iso = f"{full_year}-{month}-{day}"
        ten = _parse_float(raw.get("10 Yr"))
        two = _parse_float(raw.get("2 Yr"))
        row: dict[str, Any] = {
            "date": iso,
            "spread_10y_2y": round(ten - two, 2) if ten is not None and two is not None else None,
        }
        for csv_col, out_col in _TREASURY_TENORS:
            row[out_col] = _parse_float(raw.get(csv_col))
        rows.append(row)
    rows.sort(key=lambda item: item["date"])
    selected = rows[-limit:] if limit < len(rows) else rows
    units = {"spread_10y_2y": "percentage_points", **{out_col: "%" for _, out_col in _TREASURY_TENORS}}
    priority = ["date", "spread_10y_2y", "10y", "2y", "3m", "30y", "5y", "1y", "6m", "1m"]
    return {
        "status": "ok" if selected else "empty",
        "source": "U.S. Department of the Treasury",
        "source_url": f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve&field_tdr_date_value={year}",
        "title": f"{year} 年美国国债收益率曲线",
        "as_of": selected[-1]["date"] if selected else None,
        "column_units": units,
        "column_priority": priority,
        "row_count": len(selected),
        "rows": selected,
        "notes": ["美国财政部每日面值收益率曲线（公有领域）；spread_10y_2y 为负表示 10Y-2Y 收益率倒挂。"],
    }


def _run_treasury_national_debt(args: dict[str, Any]) -> dict[str, Any]:
    limit = _require_int(args, "limit", 20, 1, 500)
    url = f"{_TREASURY_FISCAL}/debt_to_penny?{urlencode({'sort': '-record_date', 'page[size]': limit})}"
    body = _cached_fetch(url, ttl_seconds=3600)
    items = body.get("data") if isinstance(body, dict) else None
    rows = []
    for item in items or []:
        if not isinstance(item, dict) or not item.get("record_date"):
            continue
        rows.append({
            "date": str(item["record_date"]),
            "total_debt": _parse_float(item.get("tot_pub_debt_out_amt")),
            "debt_held_public": _parse_float(item.get("debt_held_public_amt")),
            "intragov_holdings": _parse_float(item.get("intragov_hold_amt")),
        })
    rows.sort(key=lambda item: item["date"])
    return {
        "status": "ok" if rows else "empty",
        "source": "U.S. Treasury Fiscal Data",
        "source_url": "https://fiscaldata.treasury.gov/datasets/debt-to-the-penny/debt-to-the-penny",
        "title": "美国联邦政府未偿国债总额",
        "as_of": rows[-1]["date"] if rows else None,
        "currency": "USD",
        "column_units": {"total_debt": "USD", "debt_held_public": "USD", "intragov_holdings": "USD"},
        "row_count": len(rows),
        "rows": rows,
        "notes": ["来源：U.S. Treasury Fiscal Data (Debt to the Penny)，公有领域。"],
    }


def _run_treasury_avg_rates(args: dict[str, Any]) -> dict[str, Any]:
    limit = _require_int(args, "limit", 30, 1, 300)
    url = f"{_TREASURY_FISCAL}/avg_interest_rates?{urlencode({'sort': '-record_date', 'page[size]': limit})}"
    body = _cached_fetch(url, ttl_seconds=3600)
    items = body.get("data") if isinstance(body, dict) else None
    rows = []
    for item in items or []:
        if not isinstance(item, dict) or not item.get("record_date"):
            continue
        rows.append({
            "date": str(item["record_date"]),
            "security": str(item.get("security_desc") or ""),
            "rate_pct": _parse_float(item.get("avg_interest_rate_amt")),
            "security_type": str(item.get("security_type_desc") or ""),
        })
    return {
        "status": "ok" if rows else "empty",
        "source": "U.S. Treasury Fiscal Data",
        "source_url": "https://fiscaldata.treasury.gov/datasets/average-interest-rates-on-u-s-treasury-securities/",
        "title": "存量美国国债平均付息利率",
        "as_of": rows[0]["date"] if rows else None,
        "column_units": {"rate_pct": "%"},
        "row_count": len(rows),
        "rows": rows,
        "notes": ["来源：U.S. Treasury Fiscal Data，月度更新，反映存量美债付息成本。"],
    }


# ---------------------------------------------------------------------------
# 2. 纽约联储（Federal Reserve Bank of New York）
# ---------------------------------------------------------------------------
_NYFED_RATES: dict[str, tuple[str, str]] = {
    "effr": ("unsecured/effr", "EFFR 有效联邦基金利率与政策目标区间"),
    "sofr": ("secured/sofr", "SOFR 担保隔夜融资利率"),
    "obfr": ("unsecured/obfr", "OBFR 隔夜银行融资利率"),
    "tgcr": ("secured/tgcr", "TGCR 三方一般抵押利率"),
    "bgcr": ("secured/bgcr", "BGCR 广义一般抵押利率"),
}


def _run_nyfed_reference_rates(args: dict[str, Any]) -> dict[str, Any]:
    rate = str(args.get("rate") or "effr").strip().lower()
    if rate not in _NYFED_RATES:
        raise OpenDataError("invalid_tool_arguments", f"unsupported rate: {rate}")
    limit = _require_int(args, "limit", 20, 1, 250)
    path, title = _NYFED_RATES[rate]
    url = f"https://markets.newyorkfed.org/api/rates/{path}/last/{limit}.json"
    body = _cached_fetch(url, ttl_seconds=600)
    ref_rates = body.get("refRates") if isinstance(body, dict) else None
    rows = []
    for item in ref_rates or []:
        if not isinstance(item, dict) or not item.get("effectiveDate"):
            continue
        rows.append({
            "date": str(item["effectiveDate"]),
            "rate_pct": _parse_float(item.get("percentRate")),
            "target_from_pct": _parse_float(item.get("targetRateFrom")),
            "target_to_pct": _parse_float(item.get("targetRateTo")),
            "volume_billions_usd": _parse_float(item.get("volumeInBillions")),
            "percentile_1_pct": _parse_float(item.get("percentPercentile1")),
            "percentile_99_pct": _parse_float(item.get("percentPercentile99")),
        })
    rows.sort(key=lambda item: item["date"])
    return {
        "status": "ok" if rows else "empty",
        "source": "Federal Reserve Bank of New York",
        "source_url": f"https://www.newyorkfed.org/markets/reference-rates/{rate}",
        "title": title,
        "as_of": rows[-1]["date"] if rows else None,
        "column_units": {
            "rate_pct": "%",
            "target_from_pct": "%",
            "target_to_pct": "%",
            "volume_billions_usd": "billion USD",
            "percentile_1_pct": "%",
            "percentile_99_pct": "%",
        },
        "row_count": len(rows),
        "rows": rows,
        "notes": ["数据来自纽约联储（newyorkfed.org），受其使用条款约束；纽约联储不为本工具背书。"],
    }


# ---------------------------------------------------------------------------
# 3. 世界银行（World Bank WDI）
# ---------------------------------------------------------------------------
_WB_COMMON: dict[str, tuple[str, str, str]] = {
    "gdp": ("NY.GDP.MKTP.CD", "GDP 总量（现价美元）", "USD"),
    "gdp_growth": ("NY.GDP.MKTP.KD.ZG", "GDP 实际增速", "%"),
    "gdp_per_capita": ("NY.GDP.PCAP.CD", "人均 GDP（现价美元）", "USD"),
    "inflation": ("FP.CPI.TOTL.ZG", "CPI 通胀率", "%"),
    "unemployment": ("SL.UEM.TOTL.ZS", "失业率（ILO 估算）", "%"),
    "population": ("SP.POP.TOTL", "总人口", "persons"),
    "exports_share": ("NE.EXP.GNFS.ZS", "出口占 GDP 比重", "%"),
    "current_account": ("BN.CAB.XOKA.GD.ZS", "经常账户占 GDP 比重", "%"),
}


def _run_worldbank_indicator(args: dict[str, Any]) -> dict[str, Any]:
    raw_countries = args.get("countries")
    if isinstance(raw_countries, str):
        raw_countries = [c.strip() for c in raw_countries.split(",") if c.strip()]
    if not isinstance(raw_countries, list) or not (1 <= len(raw_countries) <= 10):
        raise OpenDataError("invalid_tool_arguments", "countries must be a list of 1 to 10 ISO codes")
    codes = []
    for item in raw_countries:
        code = str(item or "").strip().upper()
        if not re.fullmatch(r"[A-Z]{2,3}", code):
            raise OpenDataError("invalid_tool_arguments", f"invalid country code: {item}")
        if code not in codes:
            codes.append(code)
    raw_ind = str(args.get("indicator") or "").strip()
    if not raw_ind:
        raise OpenDataError("invalid_tool_arguments", "indicator is required")
    common = _WB_COMMON.get(raw_ind.lower())
    if common is not None:
        ind_code, label, unit = common
    elif re.fullmatch(r"[A-Za-z0-9]+(\.[A-Za-z0-9]+)+", raw_ind):
        ind_code, label, unit = raw_ind, raw_ind, "unknown"
    else:
        raise OpenDataError("invalid_tool_arguments", f"unsupported worldbank indicator: {raw_ind}")
    current_year = datetime.now(timezone.utc).year
    end_year = _require_int(args, "end_year", current_year, 1960, current_year + 1)
    start_year = _require_int(args, "start_year", end_year - 10, 1960, end_year)
    if start_year > end_year:
        raise OpenDataError("invalid_tool_arguments", "start_year cannot exceed end_year")
    query = urlencode({"format": "json", "per_page": 1000, "date": f"{start_year}:{end_year}"})
    url = f"https://api.worldbank.org/v2/country/{';'.join(codes)}/indicator/{ind_code}?{query}"
    body = _cached_fetch(url, ttl_seconds=12 * 3600)
    if not isinstance(body, list) or len(body) < 2 or (isinstance(body[0], dict) and body[0].get("message")):
        raise OpenDataError("invalid_tool_arguments", "worldbank rejected country or indicator code")
    rows = []
    for item in body[1] or []:
        if not isinstance(item, dict):
            continue
        val = _parse_float(item.get("value"))
        if val is None:
            continue
        country_info = item.get("country") if isinstance(item.get("country"), dict) else {}
        ind_info = item.get("indicator") if isinstance(item.get("indicator"), dict) else {}
        rounded = round(val, 4) if unit == "%" else round(val, 2)
        rows.append({
            "year": str(item.get("date") or ""),
            "country_code": str(item.get("countryiso3code") or country_info.get("id") or ""),
            "country": str(country_info.get("value") or ""),
            "value": rounded,
            "indicator": str(ind_info.get("value") or label),
        })
    rows.sort(key=lambda r: (r["year"], r["country_code"]))
    return {
        "status": "ok" if rows else "empty",
        "source": "The World Bank (WDI)",
        "source_url": f"https://data.worldbank.org/indicator/{ind_code}",
        "title": label,
        "frequency": "annual",
        "as_of": rows[-1]["year"] if rows else None,
        "column_units": {"value": unit} if unit != "unknown" else {},
        "row_count": len(rows),
        "rows": rows,
        "notes": ["来源：The World Bank: World Development Indicators (CC BY 4.0)；年度数据，最近一年可能尚未公布。"],
    }


# ---------------------------------------------------------------------------
# 4. Frankfurter（欧洲央行外汇参考汇率）
# ---------------------------------------------------------------------------
def _run_frankfurter_rates(args: dict[str, Any]) -> dict[str, Any]:
    base = str(args.get("base") or "USD").strip().upper()
    if not re.fullmatch(r"[A-Z]{3}", base):
        raise OpenDataError("invalid_tool_arguments", "base must be a 3-letter currency code")
    raw_symbols = args.get("symbols", ["CNY"])
    if isinstance(raw_symbols, str):
        raw_symbols = [s.strip() for s in raw_symbols.split(",") if s.strip()]
    if not isinstance(raw_symbols, list) or not (1 <= len(raw_symbols) <= 6):
        raise OpenDataError("invalid_tool_arguments", "symbols must contain 1 to 6 currency codes")
    symbols: list[str] = []
    for item in raw_symbols:
        code = str(item or "").strip().upper()
        if not re.fullmatch(r"[A-Z]{3}", code):
            raise OpenDataError("invalid_tool_arguments", f"invalid currency code: {item}")
        if code == base:
            raise OpenDataError("invalid_tool_arguments", "target currency cannot equal base currency")
        if code not in symbols:
            symbols.append(code)
    start_raw = args.get("start_date")
    end_raw = args.get("end_date")
    if end_raw and not start_raw:
        raise OpenDataError("invalid_tool_arguments", "start_date is required when end_date is set")
    if start_raw:
        start_s = _iso_date(start_raw, "start_date")
        end_s = _iso_date(end_raw, "end_date") if end_raw else ""
        if end_s and start_s > end_s:
            raise OpenDataError("invalid_tool_arguments", "start_date cannot be after end_date")
        path = f"{start_s}..{end_s}"
    else:
        path = "latest"
    url = f"https://api.frankfurter.dev/v1/{path}?{urlencode({'base': base, 'symbols': ','.join(symbols)})}"
    body = _cached_fetch(url, ttl_seconds=3600)
    if not isinstance(body, dict) or not body.get("rates"):
        return {
            "status": "empty",
            "source": "Frankfurter (ECB Reference Rates)",
            "source_url": "https://frankfurter.dev/",
            "title": f"{base} 外汇参考汇率",
            "rows": [],
        }
    rows: list[dict[str, Any]] = []
    if start_raw and isinstance(body.get("rates"), dict):
        for day, rate_map in sorted(body["rates"].items()):
            if not isinstance(rate_map, dict):
                continue
            rows.append({"date": str(day), **{sym: _parse_float(rate_map.get(sym)) for sym in symbols}})
    else:
        rate_map = body["rates"]
        rows.append({"date": str(body.get("date") or ""), **{sym: _parse_float(rate_map.get(sym)) for sym in symbols}})
    return {
        "status": "ok" if rows else "empty",
        "source": "Frankfurter (ECB Reference Rates)",
        "source_url": "https://frankfurter.dev/",
        "title": f"1 {base} 外汇参考汇率（ECB）",
        "as_of": rows[-1]["date"] if rows else None,
        "column_units": {sym: f"{sym} per {base}" for sym in symbols},
        "row_count": len(rows),
        "rows": rows,
        "notes": ["欧洲央行工作日参考汇率（可商用），非实时成交价，亦非中国外汇交易中心人民币中间价。"],
    }


# ---------------------------------------------------------------------------
# 5. Binance 官方纯行情域（data-api.binance.vision）
# ---------------------------------------------------------------------------
_BINANCE_HOST = "https://data-api.binance.vision"
_BINANCE_INTERVALS = ("15m", "1h", "4h", "1d", "1w", "1M")


def _run_binance_ticker_24h(args: dict[str, Any]) -> dict[str, Any]:
    symbol = _normalize_binance_symbol(args.get("symbol"))
    url = f"{_BINANCE_HOST}/api/v3/ticker/24hr?{urlencode({'symbol': symbol})}"
    body = _cached_fetch(url, ttl_seconds=30)
    if not isinstance(body, dict) or "lastPrice" not in body:
        raise OpenDataError("tool_provider_error", "unexpected_binance_ticker_payload")
    close_ms = _parse_float(body.get("closeTime"))
    as_of = datetime.fromtimestamp(close_ms / 1000.0, tz=timezone.utc).isoformat() if close_ms else None
    row = {
        "symbol": str(body.get("symbol") or symbol),
        "last_price": _parse_float(body.get("lastPrice")),
        "price_change": _parse_float(body.get("priceChange")),
        "price_change_pct": _parse_float(body.get("priceChangePercent")),
        "high_24h": _parse_float(body.get("highPrice")),
        "low_24h": _parse_float(body.get("lowPrice")),
        "open_24h": _parse_float(body.get("openPrice")),
        "volume_24h": _parse_float(body.get("volume")),
        "quote_volume_24h": _parse_float(body.get("quoteVolume")),
        "trade_count_24h": int(body["count"]) if isinstance(body.get("count"), int) else None,
    }
    return {
        "status": "ok",
        "source": "Binance Public Market Data",
        "source_url": f"https://www.binance.com/en/trade/{symbol}",
        "title": f"{symbol} 24 小时现货行情",
        "as_of": as_of,
        "column_units": {"price_change_pct": "%"},
        "row_count": 1,
        "rows": [row],
        "notes": ["来源：Binance 官方纯行情域名 data-api.binance.vision（免账号只读现货行情）。"],
    }


def _run_binance_klines(args: dict[str, Any]) -> dict[str, Any]:
    symbol = _normalize_binance_symbol(args.get("symbol"))
    interval = str(args.get("interval") or "1d").strip()
    if interval not in _BINANCE_INTERVALS:
        raise OpenDataError("invalid_tool_arguments", f"interval must be one of {_BINANCE_INTERVALS}")
    limit = _require_int(args, "limit", 90, 1, 500)
    url = f"{_BINANCE_HOST}/api/v3/klines?{urlencode({'symbol': symbol, 'interval': interval, 'limit': limit})}"
    body = _cached_fetch(url, ttl_seconds=60)
    if not isinstance(body, list):
        raise OpenDataError("tool_provider_error", "unexpected_binance_klines_payload")
    rows: list[dict[str, Any]] = []
    for item in body:
        if not isinstance(item, list) or len(item) < 8:
            continue
        open_ms = _parse_float(item[0])
        if open_ms is None:
            continue
        dt = datetime.fromtimestamp(open_ms / 1000.0, tz=timezone.utc)
        stamp = dt.strftime("%Y-%m-%d") if interval in {"1d", "1w", "1M"} else dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        rows.append({
            "date": stamp,
            "open": _parse_float(item[1]),
            "high": _parse_float(item[2]),
            "low": _parse_float(item[3]),
            "close": _parse_float(item[4]),
            "volume": _parse_float(item[5]),
            "quote_volume": _parse_float(item[7]),
        })
    return {
        "status": "ok" if rows else "empty",
        "source": "Binance Public Market Data",
        "source_url": f"https://www.binance.com/en/trade/{symbol}",
        "title": f"{symbol} 现货 K 线（{interval}）",
        "interval": interval,
        "as_of": rows[-1]["date"] if rows else None,
        "row_count": len(rows),
        "rows": rows,
        "notes": ["来源：Binance 官方纯行情域名 data-api.binance.vision；时间均为 UTC。"],
    }


# ---------------------------------------------------------------------------
# 6. Alternative.me（加密恐惧与贪婪指数）
# ---------------------------------------------------------------------------
def _run_crypto_fear_greed(args: dict[str, Any]) -> dict[str, Any]:
    limit = _require_int(args, "limit", 30, 1, 365)
    url = f"https://api.alternative.me/fng/?{urlencode({'limit': limit, 'format': 'json'})}"
    body = _cached_fetch(url, ttl_seconds=1800)
    items = body.get("data") if isinstance(body, dict) else None
    rows: list[dict[str, Any]] = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        ts = _parse_float(item.get("timestamp"))
        if ts is None:
            continue
        day = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")
        rows.append({
            "date": day,
            "value": _parse_float(item.get("value")),
            "classification": str(item.get("value_classification") or ""),
        })
    rows.sort(key=lambda item: item["date"])
    return {
        "status": "ok" if rows else "empty",
        "source": "Alternative.me",
        "source_url": "https://alternative.me/crypto/fear-and-greed-index/",
        "title": "加密市场恐惧与贪婪指数",
        "as_of": rows[-1]["date"] if rows else None,
        "column_units": {"value": "index (0-100)"},
        "row_count": len(rows),
        "rows": rows,
        "notes": ["来源：Alternative.me Crypto Fear & Greed Index（0 极度恐惧，100 极度贪婪）。"],
    }


# ---------------------------------------------------------------------------
# 端点注册表与中文 Bigram + 同义词 BM25 检索
# ---------------------------------------------------------------------------
OPEN_ENDPOINTS: tuple[OpenEndpoint, ...] = (
    OpenEndpoint(
        source_id="ustreasury",
        source_name="美国财政部",
        name="yield_curve",
        title="美国国债收益率曲线",
        summary="每日各期限美债收益率（1个月至30年），附 10Y-2Y 利差与倒挂观测",
        category="美国利率与国债",
        aliases="美债 国债 收益率 利率 十年期 10年期 两年期 倒挂 利差 期限 无风险利率 treasury yield curve 10y 2y",
        parameters={
            "type": "object",
            "properties": {
                "year": {"type": "integer", "minimum": 1990, "maximum": 2100, "description": "年份，默认今年"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 260, "description": "返回最近交易日数，默认 30"},
            },
            "required": [],
            "additionalProperties": False,
        },
        example={"limit": 20},
        runner=_run_treasury_yield_curve,
    ),
    OpenEndpoint(
        source_id="ustreasury",
        source_name="美国财政部",
        name="national_debt",
        title="美国联邦国债总额",
        summary="美国联邦政府每日未偿公债总额（公众持有与政府内部持有）",
        category="美国利率与国债",
        aliases="美债 国债 规模 债务 总额 政府负债 债务上限 us national debt fiscal",
        parameters={
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": 500, "description": "返回最近记录条数，默认 20"},
            },
            "required": [],
            "additionalProperties": False,
        },
        example={"limit": 10},
        runner=_run_treasury_national_debt,
    ),
    OpenEndpoint(
        source_id="ustreasury",
        source_name="美国财政部",
        name="average_interest_rates",
        title="存量美国国债平均付息利率",
        summary="存量美债按品种统计的平均付息利率（月度更新，反映政府利息负担）",
        category="美国利率与国债",
        aliases="美债 国债 利息 平均利率 付息成本 财政负担 treasury average interest rate",
        parameters={
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": 300, "description": "返回最近记录条数，默认 30"},
            },
            "required": [],
            "additionalProperties": False,
        },
        example={"limit": 20},
        runner=_run_treasury_avg_rates,
    ),
    OpenEndpoint(
        source_id="nyfed",
        source_name="纽约联储",
        name="reference_rates",
        title="美联储政策利率与隔夜利率",
        summary="有效联邦基金利率 EFFR（含 FOMC 政策目标区间）、SOFR、OBFR、TGCR、BGCR 每日数值",
        category="美国利率与国债",
        aliases="美联储 联邦基金利率 基准利率 目标区间 隔夜 回购 加息 降息 政策利率 sofr effr obfr fed funds rate",
        parameters={
            "type": "object",
            "properties": {
                "rate": {
                    "type": "string",
                    "enum": ["effr", "sofr", "obfr", "tgcr", "bgcr"],
                    "description": "利率品种，默认 effr（含政策目标上下限）",
                },
                "limit": {"type": "integer", "minimum": 1, "maximum": 250, "description": "返回最近交易日数，默认 20"},
            },
            "required": [],
            "additionalProperties": False,
        },
        example={"rate": "effr", "limit": 20},
        runner=_run_nyfed_reference_rates,
    ),
    OpenEndpoint(
        source_id="worldbank",
        source_name="世界银行",
        name="indicator",
        title="世界银行各国宏观年度指标",
        summary="查询中国、美国、日本、德国等全球国家年度 GDP、增速、CPI 通胀、失业率、经常账户等",
        category="全球宏观",
        aliases="世界银行 全球宏观 各国 中国 美国 日本 欧洲 gdp 经济增速 人均gdp 通胀 cpi 失业率 人口 出口 经常账户 world bank wdi macro",
        parameters={
            "type": "object",
            "properties": {
                "countries": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "2或3位国家代码列表，如 ['CN', 'US', 'JP']，最多 10 个",
                },
                "indicator": {
                    "type": "string",
                    "description": "常用指标名（gdp/gdp_growth/gdp_per_capita/inflation/unemployment/population/exports_share/current_account）或世界银行 WDI 代码",
                },
                "start_year": {"type": "integer", "minimum": 1960, "maximum": 2100, "description": "起始年份，默认近10年"},
                "end_year": {"type": "integer", "minimum": 1960, "maximum": 2100, "description": "结束年份，默认今年"},
            },
            "required": ["countries", "indicator"],
            "additionalProperties": False,
        },
        example={"countries": ["CN", "US"], "indicator": "gdp_growth", "start_year": 2018},
        runner=_run_worldbank_indicator,
    ),
    OpenEndpoint(
        source_id="frankfurter",
        source_name="Frankfurter (ECB)",
        name="rates",
        title="外汇参考汇率（欧洲央行）",
        summary="美元、人民币、欧元、日元、港元、英镑等约 30 种货币的最新或历史日汇率（1999 年起）",
        category="外汇",
        aliases="汇率 外汇 美元 人民币 欧元 日元 港币 英镑 兑换 走势 fx forex exchange rate usd cny eur jpy ecb",
        parameters={
            "type": "object",
            "properties": {
                "base": {"type": "string", "description": "基准货币 3 位代码，默认 USD"},
                "symbols": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "目标货币列表（1-6个），如 ['CNY', 'JPY']，默认 ['CNY']",
                },
                "start_date": {"type": "string", "description": "起始日期 YYYY-MM-DD；省略只返回最新工作日"},
                "end_date": {"type": "string", "description": "结束日期 YYYY-MM-DD，可选"},
            },
            "required": [],
            "additionalProperties": False,
        },
        example={"base": "USD", "symbols": ["CNY", "JPY"]},
        runner=_run_frankfurter_rates,
    ),
    OpenEndpoint(
        source_id="binance",
        source_name="Binance 现货",
        name="ticker_24h",
        title="加密资产 24 小时现货行情",
        summary="查询 BTCUSDT、ETHUSDT、SOLUSDT 等加密现货最新价、24 小时涨跌幅、高低点与成交量",
        category="加密资产",
        aliases="加密货币 虚拟货币 比特币 以太坊 现货 行情 报价 涨跌幅 crypto btc eth sol usdt binance spot ticker",
        parameters={
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "交易对，如 BTCUSDT、ETHUSDT 或 BTC-USD"},
            },
            "required": ["symbol"],
            "additionalProperties": False,
        },
        example={"symbol": "BTCUSDT"},
        runner=_run_binance_ticker_24h,
    ),
    OpenEndpoint(
        source_id="binance",
        source_name="Binance 现货",
        name="klines",
        title="加密资产现货 K 线历史",
        summary="获取 BTCUSDT、ETHUSDT 等现货 OHLCV K 线（支持 15m/1h/4h/1d/1w/1M），可直接用于绘图和计算",
        category="加密资产",
        aliases="加密货币 比特币 以太坊 k线 历史行情 走势 日线 小时线 crypto btc eth binance klines ohlcv",
        parameters={
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "交易对，如 BTCUSDT、ETHUSDT"},
                "interval": {
                    "type": "string",
                    "enum": list(_BINANCE_INTERVALS),
                    "description": "K线周期，默认 1d",
                },
                "limit": {"type": "integer", "minimum": 1, "maximum": 500, "description": "返回根数，默认 90"},
            },
            "required": ["symbol"],
            "additionalProperties": False,
        },
        example={"symbol": "BTCUSDT", "interval": "1d", "limit": 60},
        runner=_run_binance_klines,
    ),
    OpenEndpoint(
        source_id="alternativeme",
        source_name="Alternative.me",
        name="crypto_fear_greed",
        title="加密市场恐惧与贪婪指数",
        summary="每日加密市场情绪指数（0-100，极度恐惧至极度贪婪）及历史序列",
        category="加密资产",
        aliases="加密 币圈 情绪 恐惧 贪婪 恐慌 指数 比特币情绪 crypto fear greed sentiment index",
        parameters={
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": 365, "description": "返回最近天数，默认 30"},
            },
            "required": [],
            "additionalProperties": False,
        },
        example={"limit": 30},
        runner=_run_crypto_fear_greed,
    ),
)

_ENDPOINT_MAP: dict[str, OpenEndpoint] = {ep.full_name: ep for ep in OPEN_ENDPOINTS}

_SYNONYMS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"美债|国债|无风险利率|倒挂|yield|treasury", re.I), "美债 收益率 利差 国债 债务 treasury yield curve"),
    (re.compile(r"美联储|加息|降息|基准利率|政策利率|fomc|sofr|effr", re.I), "美联储 联邦基金利率 隔夜 sofr effr 目标区间"),
    (re.compile(r"汇率|外汇|美元兑|人民币|日元|欧元|fx|forex", re.I), "汇率 外汇 美元 人民币 日元 欧元 frankfurter"),
    (re.compile(r"宏观|gdp|通胀|cpi|失业率|各国|世界银行|增速", re.I), "世界银行 宏观 gdp 通胀 失业率 各国 worldbank"),
    (re.compile(r"比特币|以太坊|加密|币圈|btc|eth|sol|crypto", re.I), "加密 比特币 以太坊 binance k线 行情 恐惧 贪婪"),
)

_FIELD_WEIGHTS = {"title": 3.0, "aliases": 2.2, "category": 1.6, "summary": 1.2, "full_name": 2.0}


def _tokenize(text: str) -> list[str]:
    normalized = unicodedata.normalize("NFKC", text or "")
    normalized = re.sub(r"([a-z])([A-Z])", r"\1 \2", normalized).lower()
    tokens: list[str] = []
    for match in re.finditer(r"[abh]股|[\u3400-\u9fff]+|[a-z0-9]+", normalized):
        run = match.group(0)
        if len(run) == 1 or re.match(r"^[a-z0-9]|^[abh]股$", run):
            tokens.append(run)
        else:
            for idx in range(len(run) - 1):
                tokens.append(run[idx:idx + 2])
    return tokens


def _enabled_endpoints() -> list[OpenEndpoint]:
    disabled = disabled_items()
    return [
        ep for ep in OPEN_ENDPOINTS
        if ep.source_id not in disabled and ep.full_name.lower() not in disabled
    ]


def search_open_data(query: str, *, category: str | None = None, limit: int = 6) -> dict[str, Any]:
    """用中文/英文关键词检索可用免 Key 开放数据接口（BM25 + 同义词扩展）。"""
    enabled = _enabled_endpoints()
    if category:
        cat_norm = category.strip().lower()
        filtered = [ep for ep in enabled if cat_norm in ep.category.lower()]
        if filtered:
            enabled = filtered

    if not enabled:
        return {"status": "empty", "query": query, "results": [], "available_categories": []}

    # 构建语料索引（条目极少，实时按已启用集合计算确保禁用开关即时生效）
    docs: list[tuple[OpenEndpoint, dict[str, float], float]] = []
    df: dict[str, int] = {}
    for ep in enabled:
        tf: dict[str, float] = {}
        length = 0.0
        fields = {
            "title": ep.title,
            "aliases": ep.aliases,
            "category": ep.category,
            "summary": ep.summary,
            "full_name": ep.full_name,
        }
        for field, weight in _FIELD_WEIGHTS.items():
            for tok in _tokenize(fields[field]):
                tf[tok] = tf.get(tok, 0.0) + weight
                length += weight
        for tok in tf:
            df[tok] = df.get(tok, 0) + 1
        docs.append((ep, tf, length))

    avg_len = sum(item[2] for item in docs) / max(1, len(docs))
    q_weights: dict[str, float] = {}
    for tok in _tokenize(query):
        q_weights[tok] = max(q_weights.get(tok, 0.0), 1.0)
    for pattern, expansion in _SYNONYMS:
        if pattern.search(query or ""):
            for tok in _tokenize(expansion):
                q_weights[tok] = max(q_weights.get(tok, 0.0), 0.45)

    n_docs = len(docs)
    k1, b = 1.2, 0.75
    scored: list[tuple[float, OpenEndpoint]] = []
    for ep, tf, doc_len in docs:
        score = 0.0
        for tok, qw in q_weights.items():
            freq = tf.get(tok, 0.0)
            if freq <= 0:
                continue
            idf = math.log(1.0 + (n_docs - df.get(tok, 0) + 0.5) / (df.get(tok, 0) + 0.5))
            denom = freq + k1 * (1.0 - b + b * (doc_len / max(1.0, avg_len)))
            score += qw * idf * (freq * (k1 + 1.0) / denom)
        if score > 0 or not (query or "").strip():
            scored.append((score, ep))

    scored.sort(key=lambda item: (-item[0], item[1].full_name))
    top_n = max(1, min(int(limit or 6), 12))
    chosen = [ep for _, ep in scored[:top_n]] or enabled[:top_n]
    results = [
        {
            "endpoint": ep.full_name,
            "source": ep.source_name,
            "category": ep.category,
            "title": ep.title,
            "summary": ep.summary,
            "required": ep.parameters.get("required", []),
            "example": ep.example,
        }
        for ep in chosen
    ]
    categories = sorted({ep.category for ep in enabled})
    return {
        "status": "ok",
        "query": query,
        "available_categories": categories,
        "results": results,
    }


def describe_open_data(endpoint: str) -> dict[str, Any]:
    """查看指定开放数据接口的完整参数 JSON Schema 与调用示例。"""
    key = str(endpoint or "").strip().lower()
    ep = _ENDPOINT_MAP.get(key)
    if ep is None:
        raise OpenDataError("open_data_endpoint_not_found")
    disabled = disabled_items()
    if ep.source_id in disabled or key in disabled:
        raise OpenDataError("open_data_source_disabled")
    return {
        "status": "ok",
        "endpoint": ep.full_name,
        "source": ep.source_name,
        "category": ep.category,
        "title": ep.title,
        "summary": ep.summary,
        "parameters": ep.parameters,
        "example": ep.example,
    }


def call_open_data(endpoint: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """调用指定只读开放数据接口，返回结构化表格、单位与官方来源。"""
    key = str(endpoint or "").strip().lower()
    ep = _ENDPOINT_MAP.get(key)
    if ep is None:
        raise OpenDataError("open_data_endpoint_not_found")
    disabled = disabled_items()
    if ep.source_id in disabled or key in disabled:
        raise OpenDataError("open_data_source_disabled")
    payload = params if isinstance(params, dict) else {}
    if params is not None and not isinstance(params, dict):
        raise OpenDataError("invalid_tool_arguments", "params must be an object")
    allowed = set(ep.parameters.get("properties", {}).keys())
    unknown = set(payload.keys()) - allowed
    if unknown:
        raise OpenDataError("invalid_tool_arguments", f"unknown parameters: {sorted(unknown)}")
    for req in ep.parameters.get("required", []):
        if req not in payload or payload[req] is None:
            raise OpenDataError("invalid_tool_arguments", f"missing required parameter: {req}")
    result = ep.runner(payload)
    return {**result, "endpoint": ep.full_name}


def enabled_source_summary() -> str:
    """供工具描述动态展示当前已启用的免 Key 开放数据源范围。"""
    names = list(dict.fromkeys(ep.source_name for ep in _enabled_endpoints()))
    return "、".join(names) if names else "无可用开放源"


__all__ = [
    "OPEN_ENDPOINTS",
    "OpenDataError",
    "OpenEndpoint",
    "call_open_data",
    "clear_cache",
    "describe_open_data",
    "disabled_items",
    "enabled_source_summary",
    "search_open_data",
]
