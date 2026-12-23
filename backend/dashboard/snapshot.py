"""Dashboard 聚合快照服务。"""
import asyncio
import logging
import os
import time
from datetime import datetime, timezone
from functools import partial
from typing import Any, Awaitable, Callable, Optional

from fastapi import Query

from backend.dashboard.asset_resolver import is_valid_symbol, resolve_asset
from backend.dashboard.cache import dashboard_cache
from backend.dashboard.data_service import (
    fetch_analyst_targets,
    fetch_earnings_history,
    fetch_financial_statements,
    fetch_holdings,
    fetch_indicator_series,
    fetch_macro_snapshot,
    fetch_market_chart,
    fetch_news,
    fetch_recommendations,
    fetch_revenue_trend,
    fetch_sector_weights,
    fetch_segment_mix,
    fetch_snapshot,
    fetch_technical_indicators,
    fetch_top_constituents,
    fetch_valuation,
)
from backend.dashboard.errors import symbol_not_found
from backend.dashboard.peer_service import fetch_peer_comparison
from backend.dashboard.schemas import (
    AnalystTargets,
    Capabilities,
    DashboardData,
    DashboardResponse,
    DashboardState,
    EarningsHistoryEntry,
    FinancialStatement,
    IndicatorSeries,
    LayoutPrefs,
    MacroSnapshotData,
    NewsModeConfig,
    PeerComparisonData,
    RecommendationsSummary,
    TechnicalData,
    ValuationData,
    WatchItem,
)
from backend.dashboard.widget_selector import select_capabilities
from backend.services.data_contract import DataResult

logger = logging.getLogger(__name__)

_DASHBOARD_FETCH_TIMEOUT_SECONDS = 15.0
_DASHBOARD_NEWS_FETCH_TIMEOUT_SECONDS = float(os.getenv("FINSIGHT_DASHBOARD_NEWS_TIMEOUT", "45"))
_DASHBOARD_FAILURE_TTL_SECONDS = max(5, int(os.getenv("FINSIGHT_DASHBOARD_FAILURE_TTL", "30")))
_DASHBOARD_FAILURE_MARKER = "__dashboard_failure__"
_DASHBOARD_FAILURE_REASON_KEY = "reason"
_singleflight_tasks: dict[str, asyncio.Task[Any]] = {}
_singleflight_lock: asyncio.Lock | None = None


async def _run_blocking(
    name: str,
    fn,
    *args,
    timeout: float = _DASHBOARD_FETCH_TIMEOUT_SECONDS,
    **kwargs,
):
    bound = partial(fn, *args, **kwargs)
    try:
        return await asyncio.wait_for(asyncio.to_thread(bound), timeout=timeout)
    except asyncio.TimeoutError:
        logger.warning("[Dashboard] %s timed out (%.1fs)", name, timeout)
    except Exception as exc:
        logger.warning("[Dashboard] %s failed: %s", name, exc)
    return None


def _get_singleflight_lock() -> asyncio.Lock:
    global _singleflight_lock
    if _singleflight_lock is None:
        _singleflight_lock = asyncio.Lock()
    return _singleflight_lock


async def _singleflight_call(
    key: str,
    coro_factory: Callable[[], Awaitable[Any]],
) -> Any:
    lock = _get_singleflight_lock()
    async with lock:
        task = _singleflight_tasks.get(key)
        if task is None or task.done():
            task = asyncio.create_task(coro_factory())
            _singleflight_tasks[key] = task

            def release(done: asyncio.Task[Any]) -> None:
                if _singleflight_tasks.get(key) is done:
                    _singleflight_tasks.pop(key, None)

            task.add_done_callback(release)

    # 同一分区可能还有其他请求在等待，单个页面取消时保留共享取数。
    return await asyncio.shield(task)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _make_failure_marker(reason: str) -> dict[str, object]:
    return {
        _DASHBOARD_FAILURE_MARKER: True,
        _DASHBOARD_FAILURE_REASON_KEY: reason,
        "observed_at": _utc_now_iso(),
    }


def _is_failure_marker(payload: object) -> bool:
    return isinstance(payload, dict) and payload.get(_DASHBOARD_FAILURE_MARKER) is True


def _failure_reason_from_marker(payload: object) -> str | None:
    if not _is_failure_marker(payload):
        return None
    reason = payload.get(_DASHBOARD_FAILURE_REASON_KEY) if isinstance(payload, dict) else None
    if isinstance(reason, str) and reason.strip():
        return reason.strip()
    return "upstream_unavailable"


def _as_iso(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(float(value), tz=timezone.utc).isoformat()
        except Exception:
            return ""
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return ""
        try:
            return datetime.fromisoformat(text.replace("Z", "+00:00")).isoformat()
        except Exception:
            return ""
    return ""


def _extract_as_of(payload: object) -> str:
    if isinstance(payload, dict):
        for key in ("as_of", "updated_at", "timestamp", "ts"):
            iso = _as_iso(payload.get(key))
            if iso:
                return iso
        return ""

    if isinstance(payload, list) and payload:
        latest = ""
        for item in payload:
            if not isinstance(item, dict):
                continue
            for key in ("as_of", "updated_at", "timestamp", "ts", "time"):
                iso = _as_iso(item.get(key))
                if iso and (not latest or iso > latest):
                    latest = iso
        return latest
    return ""


def _build_meta(
    *,
    provider: str,
    source_type: str,
    started_at: float,
    payload: object,
    fallback_reason: str | None,
    currency: str = "",
    calc_window: str = "",
) -> dict[str, object]:
    latency_ms = int((time.perf_counter() - started_at) * 1000)
    result = DataResult.from_payload(payload)
    details = payload if isinstance(payload, dict) else next((item for item in reversed(payload) if isinstance(item, dict)), {}) if isinstance(payload, list) else {}
    fallback_reason = fallback_reason or result.error_code
    fallback_used = bool(fallback_reason) or result.status == "degraded"
    status = "error" if fallback_reason else result.status
    as_of = _extract_as_of(payload)
    confidence = 0.0 if status in {"error", "empty", "missing"} else 0.35 if fallback_used else 0.85 if details.get("quality") == "trusted" else 0.5
    return {
        "provider": details.get("provider") or details.get("source") or provider,
        "source_type": source_type,
        "as_of": as_of,
        "observed_at": result.observed_at,
        "status": status,
        "error_code": result.error_code or fallback_reason,
        "latency_ms": latency_ms,
        "fallback_used": fallback_used,
        "confidence": confidence,
        "currency": result.currency or details.get("currency") or currency,
        "frequency": result.frequency or details.get("frequency"),
        "calc_window": details.get("frequency") or calc_window,
        "fallback_reason": fallback_reason,
    }


DEFAULT_WATCHLIST = [
    WatchItem(symbol="AAPL", type="equity", name="Apple Inc."),
    WatchItem(symbol="TSLA", type="equity", name="Tesla Inc."),
    WatchItem(symbol="^GSPC", type="index", name="S&P 500"),
    WatchItem(symbol="SPY", type="etf", name="SPDR S&P 500"),
    WatchItem(symbol="BTC-USD", type="crypto", name="Bitcoin"),
]


def _filter_charts_by_capabilities(raw_charts: dict, capabilities: Capabilities) -> dict:
    cap_chart_map = {
        "revenue_trend": capabilities.revenue_trend,
        "segment_mix": capabilities.segment_mix,
        "sector_weights": capabilities.sector_weights,
        "top_constituents": capabilities.top_constituents,
        "holdings": capabilities.holdings,
        "market_chart": capabilities.market_chart,
    }
    return {
        chart_key: raw_charts[chart_key]
        for chart_key, enabled in cap_chart_map.items()
        if enabled and chart_key in raw_charts
    }


async def get_dashboard(
    symbol: str = Query(..., min_length=1, description="资产代码"),
    type: str = Query(None, description="资产类型覆盖（可选）"),
):
    if not is_valid_symbol(symbol):
        raise symbol_not_found(symbol)

    active_asset = resolve_asset(symbol)
    logger.info("[Dashboard] Resolved %s -> %s", symbol, active_asset.type)
    if type and type in {"equity", "index", "etf", "crypto"}:
        active_asset.type = type

    capabilities = select_capabilities(active_asset)
    state = DashboardState(
        active_asset=active_asset,
        capabilities=capabilities,
        watchlist=DEFAULT_WATCHLIST,
        layout_prefs=LayoutPrefs(),
        news_mode=NewsModeConfig(mode="market"),
        debug={
            "mock": False,
            "resolver_type": active_asset.type,
            "data_source": "multi-source",
            "cache": {"snapshot": False, "charts": False, "news": False, "macro_snapshot": False},
        },
    )

    asset_type = active_asset.type
    sym = active_asset.symbol
    fallback_reasons: list[str] = []
    meta_map: dict[str, dict[str, object]] = {}
    retained: set[str] = set()

    def _cache_location(key: str) -> tuple[str, str]:
        if key == "macro_snapshot":
            return "__GLOBAL__", key
        if key in {"news_market", "news_impact"}:
            return symbol, "news"
        if key in {"market_chart", "revenue_trend", "segment_mix", "sector_weights", "top_constituents", "holdings"}:
            return symbol, "charts"
        return symbol, key

    def _fresh(key: str):
        # 普通 get 会在刷新前丢弃过期值，保留缓存已有的有限回退窗口。
        value, stale = dashboard_cache.get_with_stale(*_cache_location(key))
        return None if stale else value

    def _retain_on_failure(key: str, value):
        if isinstance(value, dict) and value.get("status") == "empty":
            return value
        if value and not isinstance(value, BaseException) and DataResult.from_payload(value).status not in {"missing", "error"}:
            return value
        cache_symbol, cache_key = _cache_location(key)
        previous, _ = dashboard_cache.get_with_stale(cache_symbol, cache_key)
        if cache_key == "charts" and isinstance(previous, dict):
            previous = previous.get(key)
        if not previous or DataResult.from_payload(previous).status not in {"ok", "degraded"}:
            return value
        retained.add(key)
        fallback_reasons.append(f"{key}_refresh_failed")
        state.debug["cache"][cache_key] = True
        return previous

    def _set_meta(
        key: str,
        *,
        provider: str,
        source_type: str,
        payload: object,
        started_at: float,
        fallback_reason: str | None = None,
        currency: str = "",
        calc_window: str = "",
    ) -> None:
        cache_symbol, cache_key = _cache_location(key)
        # 图表逐项合并完再写缓存，不能在此提前淘汰同组其余图表。
        cached_result = None
        if key not in retained and (cache_key != "charts" or source_type == "cache"):
            cached_result = dashboard_cache.get_result(cache_symbol, cache_key)
        if source_type in {"cache", "failure_cache"} and cached_result is not None and key in cached_result.meta:
            meta_map[key] = dict(cached_result.meta[key])
            meta_map[key]["cached"] = True
            reason = meta_map[key].get("fallback_reason")
            if reason and reason not in fallback_reasons:
                fallback_reasons.append(str(reason))
            return
        meta_map[key] = _build_meta(
            provider=provider,
            source_type=source_type,
            started_at=started_at,
            payload=payload,
            fallback_reason=fallback_reason,
            currency=currency,
            calc_window=calc_window,
        )
        if cached_result is not None:
            meta_map[key]["observed_at"] = cached_result.observed_at
        meta_map[key]["cached"] = source_type in {"cache", "failure_cache"}
        if key in retained:
            observed = payload.get("observed_at") if isinstance(payload, dict) else None
            meta_map[key].update(status="degraded", cached=True, source_type="stale_cache", confidence=0.35,
                                 observed_at=observed or "", fallback_used=True, fallback_reason=f"{key}_refresh_failed")

    # 各分区独立取数，一起启动，沿用每个数据源的缓存、超时和降级策略。
    snapshot_started = time.perf_counter()
    snapshot = _fresh("snapshot")
    snapshot_source_type = "cache"
    snapshot_fallback_reason: Optional[str] = None
    if snapshot is None:
        snapshot_source_type = "snapshot"
        snapshot_task = asyncio.create_task(_singleflight_call(
            f"{sym.upper()}:{asset_type}:snapshot", lambda: _run_blocking("fetch_snapshot", fetch_snapshot, sym, asset_type)
        ))

    charts_started = time.perf_counter()
    chart_meta_info: dict[str, tuple[str, str, str]] = {
        "market_chart": ("market_data", "timeseries", "1y/1d"),
    }
    if asset_type == "equity":
        chart_meta_info["revenue_trend"] = ("yfinance", "fundamental", "8Q")
        chart_meta_info["segment_mix"] = ("fmp", "fundamental", "")
    elif asset_type == "etf":
        chart_meta_info["sector_weights"] = ("fmp", "allocation", "")
        chart_meta_info["holdings"] = ("fmp", "holdings", "top50")
    elif asset_type == "index":
        chart_meta_info["sector_weights"] = ("fmp", "allocation", "")
        chart_meta_info["top_constituents"] = ("fmp", "constituents", "top10")

    charts = _fresh("charts")
    if charts is None:
        def chart_fetch(name, fn, *args, **kwargs):
            return _singleflight_call(f"{sym.upper()}:{asset_type}:{name}", partial(_run_blocking, name, fn, *args, **kwargs))

        chart_tasks = {
            "market_chart": chart_fetch("fetch_market_chart", fetch_market_chart, sym, period="1y", interval="1d")
        }
        chart_started_map = {key: time.perf_counter() for key in chart_tasks}

        if asset_type == "equity":
            chart_tasks["revenue_trend"] = chart_fetch("fetch_revenue_trend", fetch_revenue_trend, sym)
            chart_tasks["segment_mix"] = chart_fetch("fetch_segment_mix", fetch_segment_mix, sym)
            chart_started_map["revenue_trend"] = time.perf_counter()
            chart_started_map["segment_mix"] = time.perf_counter()
        elif asset_type == "etf":
            chart_tasks["sector_weights"] = chart_fetch("fetch_sector_weights", fetch_sector_weights, sym, asset_type)
            chart_tasks["holdings"] = chart_fetch("fetch_holdings", fetch_holdings, sym, asset_type, limit=50)
            chart_started_map["sector_weights"] = time.perf_counter()
            chart_started_map["holdings"] = time.perf_counter()
        elif asset_type == "index":
            chart_tasks["sector_weights"] = chart_fetch("fetch_sector_weights", fetch_sector_weights, sym, asset_type)
            chart_tasks["top_constituents"] = chart_fetch("fetch_top_constituents", fetch_top_constituents, sym, asset_type, limit=10)
            chart_started_map["sector_weights"] = time.perf_counter()
            chart_started_map["top_constituents"] = time.perf_counter()

        chart_results = asyncio.gather(*chart_tasks.values())

    news_started = time.perf_counter()
    news = _fresh("news")
    news_source_type = "cache"
    news_fallback_reason: Optional[str] = None
    if news is None:
        news_source_type = "news"
        news_task = asyncio.create_task(_singleflight_call(f"{sym.upper()}:news", lambda: _run_blocking(
            "fetch_news",
            fetch_news,
            sym,
            limit=20,
            timeout=_DASHBOARD_NEWS_FETCH_TIMEOUT_SECONDS,
        )))

    macro_started = time.perf_counter()
    # macro_snapshot is global (not symbol-specific) — use fixed key to avoid N redundant copies
    macro_snapshot = _fresh("macro_snapshot")
    macro_source_type = "cache"
    macro_fallback_reason: Optional[str] = None
    if macro_snapshot is None:
        macro_source_type = "macro_snapshot"
        macro_task = asyncio.create_task(_singleflight_call(
            "__GLOBAL__:macro_snapshot", lambda: _run_blocking("fetch_macro_snapshot", fetch_macro_snapshot, timeout=12.0)
        ))

    v2_valuation = None
    v2_financials = None
    v2_technicals = None
    v2_peers = None
    v2_valuation_fallback: Optional[str] = None
    v2_financials_fallback: Optional[str] = None
    v2_technicals_fallback: Optional[str] = None
    v2_peers_fallback: Optional[str] = None

    # Phase G2 new data
    g2_earnings_history = None
    g2_analyst_targets = None
    g2_recommendations = None
    g2_indicator_series = None

    if asset_type == "equity":
        v2_started_map = {
            "valuation": time.perf_counter(),
            "financials": time.perf_counter(),
            "technicals": time.perf_counter(),
            "peers": time.perf_counter(),
        }
        v2_fetch_config: dict[str, dict[str, object]] = {
            "valuation": {
                "fetch_name": "fetch_valuation",
                "fn": fetch_valuation,
                "timeout": 10.0,
                "ttl": dashboard_cache.TTL_VALUATION,
            },
            "financials": {
                "fetch_name": "fetch_financials",
                "fn": fetch_financial_statements,
                "timeout": 10.0,
                "ttl": dashboard_cache.TTL_FINANCIALS,
            },
            "technicals": {
                "fetch_name": "fetch_technicals",
                "fn": fetch_technical_indicators,
                "timeout": 8.0,
                "ttl": dashboard_cache.TTL_TECHNICALS,
            },
            "peers": {
                "fetch_name": "fetch_peers",
                "fn": fetch_peer_comparison,
                "timeout": 18.0,
                "ttl": dashboard_cache.TTL_PEERS,
            },
        }
        g2_fetch_config: dict[str, dict[str, object]] = {
            "earnings_history": {
                "fetch_name": "fetch_earnings",
                "fn": fetch_earnings_history,
                "timeout": 8.0,
                "ttl": dashboard_cache.TTL_EARNINGS,
            },
            "analyst_targets": {
                "fetch_name": "fetch_analyst_targets",
                "fn": fetch_analyst_targets,
                "timeout": 6.0,
                "ttl": dashboard_cache.TTL_ANALYST,
            },
            "recommendations": {
                "fetch_name": "fetch_recommendations",
                "fn": fetch_recommendations,
                "timeout": 6.0,
                "ttl": dashboard_cache.TTL_ANALYST,
            },
            "indicator_series": {
                "fetch_name": "fetch_indicator_series",
                "fn": fetch_indicator_series,
                "timeout": 8.0,
                "ttl": dashboard_cache.TTL_TECHNICALS,
            },
        }
        v2_meta_info: dict[str, tuple[str, str, str]] = {
            "valuation": ("yfinance", "fundamental", "TTM"),
            "financials": ("yfinance", "financial_statement", "8Q"),
            "technicals": ("yfinance", "technical", "1y/1d"),
            "peers": ("peer_service", "peer_group", ""),
        }
        v2_payload_map: dict[str, object] = {}
        v2_reason_map: dict[str, str | None] = {}
        v2_source_map: dict[str, str] = {}
        v2_tasks: dict[str, asyncio.Task[Any]] = {}

        for key, cfg in v2_fetch_config.items():
            cached = _fresh(key)
            if cached is not None:
                if _is_failure_marker(cached):
                    fallback_reason = _failure_reason_from_marker(cached) or f"{key}_unavailable"
                    v2_payload_map[key] = {}
                    v2_reason_map[key] = fallback_reason
                    v2_source_map[key] = "failure_cache"
                    fallback_reasons.append(fallback_reason)
                else:
                    v2_payload_map[key] = cached
                    v2_reason_map[key] = None
                    v2_source_map[key] = "cache"
                    state.debug["cache"][key] = True
                continue

            fetch_name = str(cfg["fetch_name"])
            fetch_fn = cfg["fn"]
            timeout = float(cfg["timeout"])
            singleflight_key = f"{sym.upper()}:{key}"
            v2_tasks[key] = asyncio.create_task(
                _singleflight_call(
                    singleflight_key,
                    lambda fetch_name=fetch_name, fetch_fn=fetch_fn, timeout=timeout: _run_blocking(
                        fetch_name,
                        fetch_fn,
                        sym,
                        timeout=timeout,
                    ),
                )
            )

        g2_started_map = {key: time.perf_counter() for key in g2_fetch_config}
        g2_meta_info: dict[str, tuple[str, str, str]] = {
            "earnings_history": ("yfinance", "earnings", "latest"),
            "analyst_targets": ("yfinance", "analyst_consensus", "latest"),
            "recommendations": ("yfinance", "analyst_consensus", "latest"),
            "indicator_series": ("market_data", "technical_timeseries", "120d"),
        }
        g2_payload_map: dict[str, object] = {}
        g2_reason_map: dict[str, str | None] = {}
        g2_source_map: dict[str, str] = {}
        g2_tasks: dict[str, asyncio.Task[Any]] = {}
        for key, cfg in g2_fetch_config.items():
            cached = _fresh(key)
            if cached is not None:
                if _is_failure_marker(cached):
                    fallback_reason = _failure_reason_from_marker(cached) or f"{key}_unavailable"
                    fallback_reasons.append(fallback_reason)
                    g2_payload_map[key] = None
                    g2_reason_map[key] = fallback_reason
                    g2_source_map[key] = "failure_cache"
                else:
                    g2_payload_map[key] = cached
                    g2_reason_map[key] = None
                    g2_source_map[key] = "cache"
                    state.debug["cache"][key] = True
                continue

            fetch_name = str(cfg["fetch_name"])
            fetch_fn = cfg["fn"]
            timeout = float(cfg["timeout"])
            singleflight_key = f"{sym.upper()}:{key}"
            g2_tasks[key] = asyncio.create_task(
                _singleflight_call(
                    singleflight_key,
                    lambda fetch_name=fetch_name, fetch_fn=fetch_fn, timeout=timeout: _run_blocking(
                        fetch_name,
                        fetch_fn,
                        sym,
                        timeout=timeout,
                    ),
                )
            )

    # 请求取消时同时停止各分区的等待，共享取数由分区自身管理。
    pending = []
    if snapshot is None:
        pending.append(snapshot_task)
    if charts is None:
        pending.append(chart_results)
    if news is None:
        pending.append(news_task)
    if macro_snapshot is None:
        pending.append(macro_task)
    if asset_type == "equity":
        pending.extend(v2_tasks.values())
        pending.extend(g2_tasks.values())
    await asyncio.gather(*pending, return_exceptions=True)

    if snapshot is None:
        snapshot = _retain_on_failure("snapshot", await snapshot_task)
        if snapshot is None:
            snapshot = {}
            snapshot_fallback_reason = "snapshot_unavailable"
            fallback_reasons.append(snapshot_fallback_reason)
        if "snapshot" not in retained:
            dashboard_cache.set(symbol, "snapshot", snapshot, ttl=dashboard_cache.TTL_SNAPSHOT)
    else:
        state.debug["cache"]["snapshot"] = True
    _set_meta(
        "snapshot",
        provider="yfinance",
        source_type=snapshot_source_type,
        payload=snapshot,
        started_at=snapshot_started,
        fallback_reason=snapshot_fallback_reason,
        currency="",
    )

    if charts is None:
        results = await chart_results
        charts = {}
        has_any_failure = False
        for key, value in zip(chart_tasks.keys(), results):
            value = _retain_on_failure(key, value)
            fallback_reason = None
            if value is None:
                fallback_reason = f"{key}_unavailable"
                fallback_reasons.append(fallback_reason)
                charts[key] = []
                has_any_failure = True
            else:
                charts[key] = value

            provider, source_type, calc_window = chart_meta_info.get(key, ("dashboard", "timeseries", ""))
            _set_meta(
                key,
                provider=provider,
                source_type=source_type,
                payload=charts[key],
                started_at=chart_started_map.get(key, charts_started),
                fallback_reason=fallback_reason,
                currency="",
                calc_window=calc_window,
            )

        # 复用旧值时不延长原缓存的有效期。
        if retained.isdisjoint(charts):
            ttl = 30 if charts.get("market_chart") else 15
            dashboard_cache.set(symbol, "charts", charts, ttl=ttl if has_any_failure else dashboard_cache.TTL_CHARTS)
    else:
        state.debug["cache"]["charts"] = True
        for key, payload in charts.items():
            provider, _, calc_window = chart_meta_info.get(key, ("dashboard_cache", "cache", ""))
            _set_meta(
                key,
                provider=provider,
                source_type="cache",
                payload=payload,
                started_at=charts_started,
                currency="",
                calc_window=calc_window,
            )

    if asset_type == "equity":
        if v2_tasks:
            task_results = await asyncio.gather(*v2_tasks.values(), return_exceptions=True)
            for key, result in zip(v2_tasks.keys(), task_results):
                result = _retain_on_failure(key, result)
                if key in retained:
                    v2_payload_map[key] = result
                    continue
                cfg = v2_fetch_config[key]
                if isinstance(result, BaseException):
                    fallback_reason = f"{key}_error: {result}"
                    v2_payload_map[key] = {}
                    v2_reason_map[key] = fallback_reason
                    v2_source_map[key] = "error"
                    fallback_reasons.append(fallback_reason)
                    dashboard_cache.set(
                        symbol,
                        key,
                        _make_failure_marker(fallback_reason),
                        ttl=_DASHBOARD_FAILURE_TTL_SECONDS,
                    )
                    continue

                if result is None:
                    fallback_reason = f"{key}_unavailable"
                    v2_payload_map[key] = {}
                    v2_reason_map[key] = fallback_reason
                    v2_source_map[key] = "miss"
                    fallback_reasons.append(fallback_reason)
                    dashboard_cache.set(
                        symbol,
                        key,
                        _make_failure_marker(fallback_reason),
                        ttl=_DASHBOARD_FAILURE_TTL_SECONDS,
                    )
                    continue

                v2_payload_map[key] = result
                v2_reason_map[key] = None
                v2_source_map[key] = "live"
                dashboard_cache.set(
                    symbol,
                    key,
                    result,
                    ttl=int(cfg["ttl"]),
                )

        for key in v2_fetch_config:
            payload = v2_payload_map.get(key, {})
            fallback_reason = v2_reason_map.get(key)
            source_kind = v2_source_map.get(key, "miss")

            if key == "valuation":
                if fallback_reason:
                    v2_valuation_fallback = fallback_reason
                else:
                    v2_valuation = payload if isinstance(payload, dict) else None
            elif key == "financials":
                if fallback_reason:
                    v2_financials_fallback = fallback_reason
                else:
                    v2_financials = payload if isinstance(payload, dict) else None
            elif key == "technicals":
                if fallback_reason:
                    v2_technicals_fallback = fallback_reason
                else:
                    v2_technicals = payload if isinstance(payload, dict) else None
            elif key == "peers":
                if fallback_reason:
                    v2_peers_fallback = fallback_reason
                else:
                    v2_peers = payload if isinstance(payload, dict) else None

            provider, live_source_type, calc_window = v2_meta_info[key]
            source_type = live_source_type
            if source_kind == "cache":
                source_type = "cache"
            elif source_kind == "failure_cache":
                source_type = "failure_cache"

            _set_meta(
                key,
                provider=provider,
                source_type=source_type,
                payload=payload if isinstance(payload, (dict, list)) else {},
                started_at=v2_started_map.get(key, charts_started),
                fallback_reason=fallback_reason,
                currency="",
                calc_window=calc_window,
            )

        if g2_tasks:
            g2_results = await asyncio.gather(*g2_tasks.values(), return_exceptions=True)
            for key, result in zip(g2_tasks.keys(), g2_results):
                result = _retain_on_failure(key, result)
                if key in retained:
                    g2_payload_map[key] = result
                    continue
                cfg = g2_fetch_config[key]
                if isinstance(result, BaseException):
                    fallback_reason = f"{key}_error: {result}"
                    fallback_reasons.append(fallback_reason)
                    g2_payload_map[key] = None
                    g2_reason_map[key] = fallback_reason
                    g2_source_map[key] = "error"
                    dashboard_cache.set(
                        symbol,
                        key,
                        _make_failure_marker(fallback_reason),
                        ttl=_DASHBOARD_FAILURE_TTL_SECONDS,
                    )
                    continue

                if result is None:
                    fallback_reason = f"{key}_unavailable"
                    fallback_reasons.append(fallback_reason)
                    g2_payload_map[key] = None
                    g2_reason_map[key] = fallback_reason
                    g2_source_map[key] = "miss"
                    dashboard_cache.set(
                        symbol,
                        key,
                        _make_failure_marker(fallback_reason),
                        ttl=_DASHBOARD_FAILURE_TTL_SECONDS,
                    )
                    continue

                g2_payload_map[key] = result
                g2_reason_map[key] = None
                g2_source_map[key] = "live"
                dashboard_cache.set(
                    symbol,
                    key,
                    result,
                    ttl=int(cfg["ttl"]),
                )

        for key in g2_fetch_config:
            payload = g2_payload_map.get(key)
            fallback_reason = g2_reason_map.get(key)
            source_kind = g2_source_map.get(key, "miss")
            provider, live_source_type, calc_window = g2_meta_info[key]
            source_type = live_source_type
            if source_kind == "cache":
                source_type = "cache"
            elif source_kind == "failure_cache":
                source_type = "failure_cache"
            _set_meta(
                key,
                provider=provider,
                source_type=source_type,
                payload=payload if isinstance(payload, (dict, list)) else {},
                started_at=g2_started_map[key],
                fallback_reason=fallback_reason,
                currency="",
                calc_window=calc_window,
            )

        g2_earnings_history = g2_payload_map.get("earnings_history")
        g2_analyst_targets = g2_payload_map.get("analyst_targets")
        g2_recommendations = g2_payload_map.get("recommendations")
        g2_indicator_series = g2_payload_map.get("indicator_series")

    if news is None:
        fetched_news = _retain_on_failure("news", await news_task)
        if fetched_news is None:
            fetched_news = {"market": [], "impact": []}
            news_fallback_reason = "news_unavailable"
            fallback_reasons.append(news_fallback_reason)
        news = fetched_news
        if "news" in retained:
            retained.update(("news_market", "news_impact"))
        else:
            dashboard_cache.set(symbol, "news", news, ttl=dashboard_cache.TTL_NEWS)
    else:
        state.debug["cache"]["news"] = True

    _set_meta(
        "news_market",
        provider="hybrid_news",
        source_type=news_source_type,
        payload=(news or {}).get("market", []),
        started_at=news_started,
        fallback_reason=news_fallback_reason,
        calc_window="latest20",
    )
    _set_meta(
        "news_impact",
        provider="hybrid_news",
        source_type=news_source_type,
        payload=(news or {}).get("impact", []),
        started_at=news_started,
        fallback_reason=news_fallback_reason,
        calc_window="latest20",
    )

    if macro_snapshot is None:
        macro_snapshot = _retain_on_failure("macro_snapshot", await macro_task)
        if not isinstance(macro_snapshot, dict) or not macro_snapshot:
            macro_snapshot = {}
            macro_fallback_reason = "macro_snapshot_unavailable"
            fallback_reasons.append(macro_fallback_reason)
        if "macro_snapshot" not in retained:
            dashboard_cache.set("__GLOBAL__", "macro_snapshot", macro_snapshot, ttl=dashboard_cache.TTL_MACRO)
    else:
        state.debug["cache"]["macro_snapshot"] = True

    _set_meta(
        "macro_snapshot",
        provider="macro_tools",
        source_type=macro_source_type,
        payload=macro_snapshot,
        started_at=macro_started,
        fallback_reason=macro_fallback_reason,
        calc_window="near_real_time",
    )
    # 缺少宏观数据日期时保留未知时间，不能让该字段使整页财务数据失效。
    if isinstance(macro_snapshot, dict) and macro_snapshot.get("as_of") is None and macro_snapshot:
        macro_snapshot = {**macro_snapshot, "as_of": ""}
    macro_fallback_reason = meta_map["macro_snapshot"].get("fallback_reason")
    for key, meta in meta_map.items():
        cache_symbol, cache_key = _cache_location(key)
        if key in retained or (cache_key == "charts" and not retained.isdisjoint(charts)):
            continue
        dashboard_cache.update_meta(cache_symbol, cache_key, key, meta)

    raw_data = {
        "snapshot": snapshot or {},
        "charts": charts or {},
        "news": news or {},
        "macro_snapshot": macro_snapshot or {},
    }
    filtered_charts = _filter_charts_by_capabilities(raw_data.get("charts", {}), capabilities)
    if fallback_reasons:
        state.debug["fallback_reasons"] = fallback_reasons

    try:
        data = DashboardData(
            snapshot=raw_data.get("snapshot", {}),
            charts=filtered_charts,
            news=raw_data.get("news", {}),
            meta=meta_map,
            valuation=ValuationData(**v2_valuation) if v2_valuation else None,
            valuation_fallback_reason=v2_valuation_fallback,
            financials=FinancialStatement(**v2_financials) if v2_financials else None,
            financials_fallback_reason=v2_financials_fallback,
            technicals=TechnicalData(**v2_technicals) if v2_technicals else None,
            technicals_fallback_reason=v2_technicals_fallback,
            peers=PeerComparisonData(**v2_peers) if v2_peers else None,
            peers_fallback_reason=v2_peers_fallback,
            macro_snapshot=MacroSnapshotData(**raw_data["macro_snapshot"]) if raw_data["macro_snapshot"] else None,
            macro_snapshot_fallback_reason=macro_fallback_reason,
            # Phase G2 new data
            earnings_history=[EarningsHistoryEntry(**e) for e in g2_earnings_history] if g2_earnings_history else None,
            analyst_targets=AnalystTargets(**g2_analyst_targets) if g2_analyst_targets else None,
            recommendations=RecommendationsSummary(**g2_recommendations) if g2_recommendations else None,
            indicator_series=IndicatorSeries(**g2_indicator_series) if g2_indicator_series else None,
        )
    except Exception as exc:
        logger.warning("[Dashboard] DashboardData construction failed: %s", exc)
        data = DashboardData(
            snapshot=raw_data.get("snapshot", {}),
            charts=filtered_charts,
            news={"market": [], "impact": []},
            meta=meta_map,
        )
        state.debug["data_construction_error"] = str(exc)

    return DashboardResponse(success=True, state=state, data=data)
