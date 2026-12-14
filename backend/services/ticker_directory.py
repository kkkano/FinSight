"""官方标的目录、模糊搜索、热门标的与官方 Logo 代理服务。"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import os
import re
import time
from typing import Any
import urllib.parse
import urllib.request

from backend.config.ticker_mapping import CN_TO_TICKER, COMPANY_MAP

_SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
_SEC_USER_AGENT = os.getenv("SEC_USER_AGENT", "FinSight-Research support@finsight-ai.chat")
_FMP_LOGO_URL = "https://financialmodelingprep.com/image-stock/{symbol}.png"
_FINNHUB_BASE = "https://finnhub.io/api/v1"

_CATALOG_TTL_SECONDS = 6 * 3600
_TRENDING_TTL_SECONDS = 10 * 60
_LOGO_OK_TTL_SECONDS = 24 * 3600
_LOGO_MISS_TTL_SECONDS = 3600
_MAX_LOGO_CACHE = 1024

_catalog_cache: tuple[float, list[dict[str, Any]]] | None = None
_catalog_lock = asyncio.Lock()
_trending_cache: tuple[float, dict[str, Any]] | None = None
_logo_cache: dict[str, tuple[float, tuple[bytes, str] | None]] = {}

# 主流高流动性标的与港股/A股/ETF/加密核心目录（优先排序并补齐非 SEC 市场）
_CURATED_LEADERS: list[dict[str, str]] = [
    {"symbol": "NVDA", "name": "NVIDIA Corporation", "name_zh": "英伟达", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "AAPL", "name": "Apple Inc.", "name_zh": "苹果", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "MSFT", "name": "Microsoft Corporation", "name_zh": "微软", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "GOOGL", "name": "Alphabet Inc.", "name_zh": "谷歌", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "AMZN", "name": "Amazon.com, Inc.", "name_zh": "亚马逊", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "META", "name": "Meta Platforms, Inc.", "name_zh": "Meta / 脸书", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "TSLA", "name": "Tesla, Inc.", "name_zh": "特斯拉", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "TSM", "name": "Taiwan Semiconductor Manufacturing", "name_zh": "台积电", "exchange": "NYSE", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "AVGO", "name": "Broadcom Inc.", "name_zh": "博通", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "AMD", "name": "Advanced Micro Devices, Inc.", "name_zh": "超威半导体", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "QQQ", "name": "Invesco QQQ Trust", "name_zh": "纳斯达克100 ETF", "exchange": "NASDAQ", "market": "US", "asset_type": "ETF"},
    {"symbol": "SPY", "name": "SPDR S&P 500 ETF Trust", "name_zh": "标普500 ETF", "exchange": "NYSE Arca", "market": "US", "asset_type": "ETF"},
    {"symbol": "VOO", "name": "Vanguard S&P 500 ETF", "name_zh": "先锋标普500 ETF", "exchange": "NYSE Arca", "market": "US", "asset_type": "ETF"},
    {"symbol": "SOXX", "name": "iShares Semiconductor ETF", "name_zh": "费城半导体 ETF", "exchange": "NASDAQ", "market": "US", "asset_type": "ETF"},
    {"symbol": "0700.HK", "name": "Tencent Holdings Limited", "name_zh": "腾讯控股", "exchange": "HKEX", "market": "HK", "asset_type": "EQUITY"},
    {"symbol": "9988.HK", "name": "Alibaba Group Holding Limited", "name_zh": "阿里巴巴-W", "exchange": "HKEX", "market": "HK", "asset_type": "EQUITY"},
    {"symbol": "3690.HK", "name": "Meituan", "name_zh": "美团-W", "exchange": "HKEX", "market": "HK", "asset_type": "EQUITY"},
    {"symbol": "1810.HK", "name": "Xiaomi Corporation", "name_zh": "小米集团-W", "exchange": "HKEX", "market": "HK", "asset_type": "EQUITY"},
    {"symbol": "9618.HK", "name": "JD.com, Inc.", "name_zh": "京东集团-SW", "exchange": "HKEX", "market": "HK", "asset_type": "EQUITY"},
    {"symbol": "1211.HK", "name": "BYD Company Limited", "name_zh": "比亚迪股份", "exchange": "HKEX", "market": "HK", "asset_type": "EQUITY"},
    {"symbol": "600519.SS", "name": "Kweichow Moutai Co., Ltd.", "name_zh": "贵州茅台", "exchange": "SSE", "market": "CN", "asset_type": "EQUITY"},
    {"symbol": "300750.SZ", "name": "Contemporary Amperex Technology", "name_zh": "宁德时代", "exchange": "SZSE", "market": "CN", "asset_type": "EQUITY"},
    {"symbol": "002594.SZ", "name": "BYD Company Limited", "name_zh": "比亚迪", "exchange": "SZSE", "market": "CN", "asset_type": "EQUITY"},
    {"symbol": "601318.SS", "name": "Ping An Insurance", "name_zh": "中国平安", "exchange": "SSE", "market": "CN", "asset_type": "EQUITY"},
    {"symbol": "BABA", "name": "Alibaba Group Holding Limited", "name_zh": "阿里巴巴", "exchange": "NYSE", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "PDD", "name": "PDD Holdings Inc.", "name_zh": "拼多多", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "NFLX", "name": "Netflix, Inc.", "name_zh": "奈飞", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "INTC", "name": "Intel Corporation", "name_zh": "英特尔", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "ORCL", "name": "Oracle Corporation", "name_zh": "甲骨文", "exchange": "NYSE", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "CRM", "name": "Salesforce, Inc.", "name_zh": "赛富时", "exchange": "NYSE", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "COST", "name": "Costco Wholesale Corporation", "name_zh": "开市客", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "JPM", "name": "JPMorgan Chase & Co.", "name_zh": "摩根大通", "exchange": "NYSE", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "BRK-B", "name": "Berkshire Hathaway Inc.", "name_zh": "伯克希尔哈撒韦", "exchange": "NYSE", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "PLTR", "name": "Palantir Technologies Inc.", "name_zh": "Palantir", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "COIN", "name": "Coinbase Global, Inc.", "name_zh": "Coinbase", "exchange": "NASDAQ", "market": "US", "asset_type": "EQUITY"},
    {"symbol": "BTC-USD", "name": "Bitcoin USD", "name_zh": "比特币", "exchange": "CRYPTO", "market": "CRYPTO", "asset_type": "CRYPTO"},
    {"symbol": "ETH-USD", "name": "Ethereum USD", "name_zh": "以太坊", "exchange": "CRYPTO", "market": "CRYPTO", "asset_type": "CRYPTO"},
]

_HK_TO_ADR_LOGO_ALIAS: dict[str, str] = {
    "0700.HK": "TCEHY",
    "9988.HK": "BABA",
    "9618.HK": "JD",
    "9999.HK": "NTES",
    "9888.HK": "BIDU",
    "1211.HK": "BYDDY",
    "1810.HK": "XIACY",
    "3690.HK": "MPNGY",
}

_SYMBOL_TO_CN: dict[str, str] = {}
for _cn_name, _sym in CN_TO_TICKER.items():
    _norm = str(_sym).strip().upper()
    if _norm and _norm not in _SYMBOL_TO_CN:
        _SYMBOL_TO_CN[_norm] = _cn_name
for _item in _CURATED_LEADERS:
    if _item.get("name_zh"):
        _SYMBOL_TO_CN[_item["symbol"]] = _item["name_zh"]


def _logo_api_url(symbol: str) -> str:
    return f"/api/market/logo/{urllib.parse.quote(symbol, safe='')}"


def _format_item(raw: dict[str, Any], *, rank: int | None = None) -> dict[str, Any]:
    symbol = str(raw.get("symbol") or "").strip().upper()
    name = str(raw.get("name") or symbol).strip()
    name_zh = raw.get("name_zh") or _SYMBOL_TO_CN.get(symbol)
    item: dict[str, Any] = {
        "symbol": symbol,
        "name": name,
        "name_zh": name_zh,
        "exchange": str(raw.get("exchange") or "US").strip(),
        "market": str(raw.get("market") or "US").strip(),
        "asset_type": str(raw.get("asset_type") or "EQUITY").strip(),
        "logo_url": _logo_api_url(symbol),
    }
    if rank is not None:
        item["hot_rank"] = rank
    return item


def _fetch_sec_catalog_sync() -> list[dict[str, Any]]:
    req = urllib.request.Request(
        _SEC_TICKERS_URL,
        headers={"User-Agent": _SEC_USER_AGENT, "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    items: list[dict[str, Any]] = []
    if isinstance(data, dict):
        for entry in data.values():
            if not isinstance(entry, dict):
                continue
            symbol = str(entry.get("ticker") or "").strip().upper()
            title = str(entry.get("title") or "").strip()
            if not symbol or not title:
                continue
            items.append({
                "symbol": symbol,
                "name": title,
                "name_zh": _SYMBOL_TO_CN.get(symbol),
                "exchange": "US",
                "market": "US",
                "asset_type": "EQUITY",
            })
    return items


def _build_merged_catalog(sec_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    merged: list[dict[str, Any]] = []
    for item in _CURATED_LEADERS:
        sym = item["symbol"].upper()
        if sym not in seen:
            seen.add(sym)
            merged.append(_format_item(item))
    for sym_key, label in COMPANY_MAP.items():
        if sym_key.isupper() and sym_key not in seen and re.fullmatch(r"[A-Z0-9.-]{1,12}", sym_key):
            seen.add(sym_key)
            merged.append(_format_item({
                "symbol": sym_key,
                "name": label,
                "exchange": "US",
                "market": "CRYPTO" if sym_key.endswith("-USD") else "US",
                "asset_type": "CRYPTO" if sym_key.endswith("-USD") else "EQUITY",
            }))
    for item in sec_items:
        sym = item["symbol"].upper()
        if sym not in seen:
            seen.add(sym)
            merged.append(_format_item(item))
    return merged


async def get_ticker_catalog() -> tuple[list[dict[str, Any]], str]:
    global _catalog_cache
    now = time.monotonic()
    if _catalog_cache and _catalog_cache[0] > now:
        return _catalog_cache[1], "sec_official"
    async with _catalog_lock:
        now = time.monotonic()
        if _catalog_cache and _catalog_cache[0] > now:
            return _catalog_cache[1], "sec_official"
        sec_items: list[dict[str, Any]] = []
        source = "curated_fallback"
        try:
            sec_items = await asyncio.wait_for(asyncio.to_thread(_fetch_sec_catalog_sync), timeout=12)
            if sec_items:
                source = "sec_official"
        except Exception:
            sec_items = []
        merged = _build_merged_catalog(sec_items)
        ttl = _CATALOG_TTL_SECONDS if sec_items else 300
        _catalog_cache = (time.monotonic() + ttl, merged)
        return merged, source


def _is_subsequence(needle: str, haystack: str) -> bool:
    idx = 0
    for ch in haystack:
        if idx < len(needle) and ch == needle[idx]:
            idx += 1
            if idx == len(needle):
                return True
    return idx == len(needle)


def _levenshtein_le2(left: str, right: str) -> int:
    if abs(len(left) - len(right)) > 2:
        return 3
    prev = list(range(len(right) + 1))
    for i, lc in enumerate(left, 1):
        curr = [i] + [0] * len(right)
        row_min = i
        for j, rc in enumerate(right, 1):
            cost = 0 if lc == rc else 1
            val = min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
            curr[j] = val
            if val < row_min:
                row_min = val
        if row_min > 2:
            return 3
        prev = curr
    return prev[-1]


def _score_ticker(item: dict[str, Any], q_raw: str, q_upper: str, q_lower: str) -> int:
    sym = item["symbol"]
    name_lower = item["name"].lower()
    name_zh = (item.get("name_zh") or "").lower()

    if sym == q_upper:
        return 1000
    if name_zh and name_zh == q_lower:
        return 960
    if sym.startswith(q_upper):
        return 900 - min(len(sym) - len(q_upper), 20)
    if name_zh and q_lower in name_zh:
        return 850 if name_zh.startswith(q_lower) else 800
    if name_lower.startswith(q_lower):
        return 760
    if f" {q_lower}" in name_lower:
        return 700
    if q_upper in sym:
        return 660
    if q_lower in name_lower:
        return 620
    if len(q_upper) >= 3 and len(sym) <= 8:
        dist = _levenshtein_le2(q_upper, sym)
        if dist == 1:
            return 560
        if dist == 2 and len(q_upper) >= 4:
            return 480
    if len(q_lower) >= 3:
        first_word = name_lower.split(" ", 1)[0]
        if len(first_word) >= 3 and _levenshtein_le2(q_lower, first_word) <= 1:
            return 520
    if len(q_upper) >= 2 and _is_subsequence(q_upper, sym):
        return 420
    return 0


def _finnhub_search_sync(query: str, limit: int) -> list[dict[str, Any]]:
    api_key = os.getenv("FINNHUB_API_KEY", "").strip()
    if not api_key:
        return []
    url = f"{_FINNHUB_BASE}/search?q={urllib.parse.quote(query)}&token={urllib.parse.quote(api_key)}"
    req = urllib.request.Request(url, headers={"User-Agent": _SEC_USER_AGENT})
    with urllib.request.urlopen(req, timeout=5) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    out: list[dict[str, Any]] = []
    for row in (data.get("result") or [])[:limit]:
        sym = str(row.get("symbol") or "").strip().upper()
        desc = str(row.get("description") or "").strip()
        if not sym or not desc or ":" in sym:
            continue
        out.append(_format_item({
            "symbol": sym,
            "name": desc,
            "exchange": "US" if "." not in sym else sym.rsplit(".", 1)[-1],
            "market": "HK" if sym.endswith(".HK") else ("CN" if sym.endswith((".SS", ".SZ")) else "US"),
            "asset_type": str(row.get("type") or "EQUITY").upper(),
        }))
    return out


async def search_tickers(query: str, *, limit: int = 20, offset: int = 0) -> dict[str, Any]:
    catalog, source = await get_ticker_catalog()
    q_raw = str(query or "").strip()
    safe_limit = max(1, min(50, int(limit)))
    safe_offset = max(0, int(offset))

    if not q_raw:
        return {
            "items": catalog[safe_offset : safe_offset + safe_limit],
            "total": len(catalog),
            "query": "",
            "source": source,
        }

    q_upper = q_raw.upper()
    q_lower = q_raw.lower()
    scored: list[tuple[int, int, dict[str, Any]]] = []
    for idx, item in enumerate(catalog):
        score = _score_ticker(item, q_raw, q_upper, q_lower)
        if score > 0:
            scored.append((score, -idx, item))
    scored.sort(key=lambda pair: (pair[0], pair[1]), reverse=True)
    matched = [pair[2] for pair in scored]

    if len(matched) < 5 and len(q_raw) >= 2:
        try:
            remote = await asyncio.wait_for(asyncio.to_thread(_finnhub_search_sync, q_raw, 10), timeout=5)
            existing = {item["symbol"] for item in matched}
            for row in remote:
                if row["symbol"] not in existing:
                    existing.add(row["symbol"])
                    matched.append(row)
        except Exception:
            pass

    return {
        "items": matched[safe_offset : safe_offset + safe_limit],
        "total": len(matched),
        "query": q_raw,
        "source": source,
    }


def _fetch_finnhub_trending_symbols_sync(limit: int) -> list[str]:
    api_key = os.getenv("FINNHUB_API_KEY", "").strip()
    if not api_key:
        return []
    url = f"{_FINNHUB_BASE}/news?category=general&token={urllib.parse.quote(api_key)}"
    req = urllib.request.Request(url, headers={"User-Agent": _SEC_USER_AGENT})
    with urllib.request.urlopen(req, timeout=5) as resp:
        articles = json.loads(resp.read().decode("utf-8"))
    counts: dict[str, int] = {}
    for art in articles[:60] if isinstance(articles, list) else []:
        related = str(art.get("related") or "")
        for token in related.split(","):
            sym = token.strip().upper()
            if sym and re.fullmatch(r"[A-Z]{1,5}", sym):
                counts[sym] = counts.get(sym, 0) + 1
    ranked = sorted(counts.items(), key=lambda pair: pair[1], reverse=True)
    return [sym for sym, _ in ranked[:limit]]


async def get_trending_tickers(*, limit: int = 12) -> dict[str, Any]:
    global _trending_cache
    safe_limit = max(1, min(30, int(limit)))
    now = time.monotonic()
    if _trending_cache and _trending_cache[0] > now:
        cached = _trending_cache[1]
        return {**cached, "items": cached["items"][:safe_limit]}

    catalog, _ = await get_ticker_catalog()
    by_symbol = {item["symbol"]: item for item in catalog}
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    source = "market_leaders"

    try:
        hot_symbols = await asyncio.wait_for(asyncio.to_thread(_fetch_finnhub_trending_symbols_sync, 16), timeout=5)
        if hot_symbols:
            source = "finnhub_live_trending"
            for sym in hot_symbols:
                if sym in by_symbol and sym not in seen:
                    seen.add(sym)
                    items.append({**by_symbol[sym], "hot_rank": len(items) + 1})
    except Exception:
        pass

    for leader in _CURATED_LEADERS:
        sym = leader["symbol"]
        if sym not in seen:
            seen.add(sym)
            items.append(_format_item(leader, rank=len(items) + 1))
        if len(items) >= 24:
            break

    payload = {
        "items": items,
        "source": source,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    _trending_cache = (time.monotonic() + _TRENDING_TTL_SECONDS, payload)
    return {**payload, "items": items[:safe_limit]}


def _download_image_sync(url: str) -> tuple[bytes, str] | None:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36", "Accept": "image/*"},
    )
    with urllib.request.urlopen(req, timeout=6) as resp:
        ct = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if not ct.startswith("image/"):
            return None
        body = resp.read(512 * 1024)
        if len(body) < 100:
            return None
        return body, ct


def _fetch_logo_sync(symbol: str) -> tuple[bytes, str] | None:
    candidates = [symbol]
    alias = _HK_TO_ADR_LOGO_ALIAS.get(symbol)
    if alias:
        candidates.insert(0, alias)
    if symbol.endswith("-USD"):
        candidates.append(symbol.replace("-USD", ""))

    for sym in candidates:
        try:
            url = _FMP_LOGO_URL.format(symbol=urllib.parse.quote(sym, safe=""))
            res = _download_image_sync(url)
            if res is not None:
                return res
        except Exception:
            continue

    api_key = os.getenv("FINNHUB_API_KEY", "").strip()
    if api_key:
        for sym in candidates:
            try:
                p_url = f"{_FINNHUB_BASE}/stock/profile2?symbol={urllib.parse.quote(sym, safe='')}&token={urllib.parse.quote(api_key)}"
                req = urllib.request.Request(p_url, headers={"User-Agent": _SEC_USER_AGENT})
                with urllib.request.urlopen(req, timeout=5) as resp:
                    profile = json.loads(resp.read().decode("utf-8"))
                logo_url = str(profile.get("logo") or "").strip()
                if logo_url.startswith("https://"):
                    res = _download_image_sync(logo_url)
                    if res is not None:
                        return res
            except Exception:
                continue
    return None


async def get_ticker_logo(symbol: str) -> tuple[bytes, str] | None:
    norm = str(symbol or "").strip().upper()
    if not norm:
        return None
    now = time.monotonic()
    cached = _logo_cache.get(norm)
    if cached and cached[0] > now:
        return cached[1]
    result = await asyncio.to_thread(_fetch_logo_sync, norm)
    if len(_logo_cache) >= _MAX_LOGO_CACHE:
        _logo_cache.pop(next(iter(_logo_cache)))
    ttl = _LOGO_OK_TTL_SECONDS if result is not None else _LOGO_MISS_TTL_SECONDS
    _logo_cache[norm] = (time.monotonic() + ttl, result)
    return result
