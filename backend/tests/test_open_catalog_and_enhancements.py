"""P0-P2 免 Key 能力增强验证：Wilder RSI/KDJ 口径、免 Key 开放数据目录、宽表压缩与按凭证裁剪。"""
from __future__ import annotations

from copy import deepcopy
from types import SimpleNamespace
import pandas as pd
import pytest

from backend.agent_runtime.adapters import adapt_result
from backend.agent_runtime.context import tokens
from backend.agent_runtime.data import RunData
from backend.agent_runtime.envelope import Source, ToolResult, to_model, to_ui
from backend.agent_runtime.financial_tools import financial_tools
from backend.agent_runtime.registry import ToolRegistry
from backend.tools import open_catalog
from backend.tools.technical import (
    _calc_rsi,
    _calc_rsi_series,
    calculate_kdj,
    compute_indicator_series,
    compute_technical_indicators,
)


# ---------------------------------------------------------------------------
# 1. 技术指标口径（Wilder RSI + KDJ 初值 50）
# ---------------------------------------------------------------------------

def test_wilder_rsi_matches_stockcharts_reference_and_edge_cases():
    # StockCharts 官方 Wilder RSI(14) 经典算例
    closes = [
        44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08,
        45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03, 46.41, 46.22, 45.64,
        46.21, 46.25, 45.71, 46.45, 45.78, 45.35, 44.03, 44.18, 44.22, 44.57,
        43.42, 42.66, 43.13,
    ]
    series = pd.Series(closes)
    rsi_series = _calc_rsi_series(series, window=14)
    # 第 15 根（index 14）首值为 70.46，第 16 根为 66.25，末值为 37.77
    assert rsi_series.iloc[14] == pytest.approx(70.46, abs=0.05)
    assert rsi_series.iloc[15] == pytest.approx(66.25, abs=0.05)
    assert _calc_rsi(series, window=14) == pytest.approx(37.77, abs=0.05)

    # 边界：完全无波动返回中性 50.0，纯上涨 100.0，纯下跌 0.0
    assert _calc_rsi(pd.Series([100.0] * 30), window=14) == 50.0
    assert _calc_rsi(pd.Series([float(i) for i in range(1, 35)]), window=14) == 100.0
    assert _calc_rsi(pd.Series([float(100 - i) for i in range(35)]), window=14) == 0.0


def test_indicator_series_and_snapshot_rsi_are_identical_and_include_method():
    rows = [
        {"Open": 100 + i * 0.4, "High": 102 + i * 0.4, "Low": 99 + i * 0.4, "Close": 100.5 + (i % 5) * 0.7 + i * 0.2, "Volume": 1000}
        for i in range(50)
    ]
    df = pd.DataFrame(rows)
    snap = compute_technical_indicators(df)
    series = compute_indicator_series(df, n_days=30)
    assert snap["rsi"] == pytest.approx(series["rsi"][-1], abs=1e-9)
    assert snap["indicator_method"]["rsi"].startswith("wilder_rma")
    assert snap["indicator_method"]["kdj"].startswith("classic_init_50")


def test_kdj_uses_classic_initial_50_seed():
    kline = [
        {"high": 12.0, "low": 8.0, "close": 12.0},  # RSV = 100
        {"high": 12.0, "low": 8.0, "close": 10.0},  # RSV = 50
    ] + [{"high": 12.0, "low": 8.0, "close": 10.0} for _ in range(10)]
    kdj = calculate_kdj(kline, n=9, m1=3, m2=3)
    # 第 1 根：K1 = (2*50 + 100)/3 = 66.6667，D1 = (2*50 + K1)/3 = 55.5556
    assert kdj["k"][0] == pytest.approx(200.0 / 3.0, abs=1e-6)
    assert kdj["d"][0] == pytest.approx((100.0 + 200.0 / 3.0) / 3.0, abs=1e-6)
    assert kdj["j"][0] == pytest.approx(3.0 * kdj["k"][0] - 2.0 * kdj["d"][0], abs=1e-6)


# ---------------------------------------------------------------------------
# 2. 免 Key 开放数据目录与中文 BM25 检索
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("query,expected_top", [
    ("美国国债收益率曲线和10年2年倒挂", "ustreasury.yield_curve"),
    ("美联储当前基准利率和SOFR", "nyfed.reference_rates"),
    ("中国和美国GDP增速对比", "worldbank.indicator"),
    ("美元兑人民币汇率走势", "frankfurter.rates"),
    ("比特币24小时现货行情", "binance.ticker_24h"),
    ("加密市场恐惧与贪婪指数", "alternativeme.crypto_fear_greed"),
])
def test_open_catalog_bm25_search_hits_expected_endpoint(query, expected_top, monkeypatch):
    monkeypatch.delenv("FINSIGHT_DISABLED_SOURCES", raising=False)
    monkeypatch.delenv("FINSIGHT_DISABLED_TOOLS", raising=False)
    res = open_catalog.search_open_data(query, limit=5)
    assert res["status"] == "ok"
    endpoints = [item["endpoint"] for item in res["results"]]
    assert expected_top in endpoints[:2]


def test_open_catalog_call_parses_official_payloads_and_caches(monkeypatch):
    open_catalog.clear_cache()
    calls: list[str] = []

    def fake_get(url, headers=None, timeout=12):
        calls.append(url)
        if "daily-treasury-rates.csv" in url:
            csv_text = (
                "Date,1 Mo,2 Mo,3 Mo,6 Mo,1 Yr,2 Yr,5 Yr,10 Yr,30 Yr\n"
                "12/22/2026,4.20,4.22,4.25,4.15,4.05,4.10,4.20,4.45,4.65\n"
                "12/23/2026,4.18,4.20,4.23,4.14,4.02,4.08,4.18,4.40,4.60\n"
            )
            return SimpleNamespace(text=csv_text, content=csv_text.encode(), raise_for_status=lambda: None)
        if "markets.newyorkfed.org" in url:
            payload = {"refRates": [
                {"effectiveDate": "2026-12-22", "percentRate": 4.33, "targetRateFrom": 4.25, "targetRateTo": 4.50, "volumeInBillions": 98},
                {"effectiveDate": "2026-12-23", "percentRate": 4.33, "targetRateFrom": 4.25, "targetRateTo": 4.50, "volumeInBillions": 102},
            ]}
            return SimpleNamespace(json=lambda: payload, content=b"{}", raise_for_status=lambda: None)
        if "api.worldbank.org" in url:
            payload = [{"page": 1}, [
                {"date": "2025", "countryiso3code": "CHN", "country": {"id": "CN", "value": "China"}, "indicator": {"value": "GDP growth"}, "value": 5.01234},
                {"date": "2025", "countryiso3code": "USA", "country": {"id": "US", "value": "United States"}, "indicator": {"value": "GDP growth"}, "value": 2.75432},
            ]]
            return SimpleNamespace(json=lambda: payload, content=b"{}", raise_for_status=lambda: None)
        if "api.frankfurter.dev" in url:
            payload = {"base": "USD", "date": "2026-12-23", "rates": {"CNY": 7.215, "JPY": 152.4}}
            return SimpleNamespace(json=lambda: payload, content=b"{}", raise_for_status=lambda: None)
        if "data-api.binance.vision/api/v3/ticker/24hr" in url:
            payload = {"symbol": "BTCUSDT", "lastPrice": "96500.5", "priceChange": "1200.5", "priceChangePercent": "1.26",
                       "highPrice": "97200", "lowPrice": "94800", "openPrice": "95300", "volume": "18200", "quoteVolume": "1750000000", "count": 510000, "closeTime": 1766500000000}
            return SimpleNamespace(json=lambda: payload, content=b"{}", raise_for_status=lambda: None)
        if "api.alternative.me/fng" in url:
            payload = {"data": [{"timestamp": "1766448000", "value": "68", "value_classification": "Greed"}]}
            return SimpleNamespace(json=lambda: payload, content=b"{}", raise_for_status=lambda: None)
        raise AssertionError(f"unexpected url: {url}")

    monkeypatch.setattr(open_catalog, "_http_get_no_retry", fake_get)

    yc = open_catalog.call_open_data("ustreasury.yield_curve", {"year": 2026, "limit": 5})
    assert yc["status"] == "ok" and yc["as_of"] == "2026-12-23"
    assert yc["rows"][-1]["spread_10y_2y"] == pytest.approx(0.32)
    # 缓存命中不应重复请求
    open_catalog.call_open_data("ustreasury.yield_curve", {"year": 2026, "limit": 5})
    assert sum("daily-treasury-rates.csv" in u for u in calls) == 1

    fed = open_catalog.call_open_data("nyfed.reference_rates", {"rate": "effr", "limit": 5})
    assert fed["rows"][-1]["target_from_pct"] == 4.25 and fed["rows"][-1]["target_to_pct"] == 4.50

    wb = open_catalog.call_open_data("worldbank.indicator", {"countries": ["CN", "US"], "indicator": "gdp_growth"})
    assert len(wb["rows"]) == 2 and wb["column_units"]["value"] == "%"

    fx = open_catalog.call_open_data("frankfurter.rates", {"base": "USD", "symbols": ["CNY", "JPY"]})
    assert fx["rows"][0]["CNY"] == 7.215 and fx["rows"][0]["JPY"] == 152.4

    btc = open_catalog.call_open_data("binance.ticker_24h", {"symbol": "BTC-USD"})
    assert btc["rows"][0]["symbol"] == "BTCUSDT" and btc["rows"][0]["last_price"] == 96500.5

    fng = open_catalog.call_open_data("alternativeme.crypto_fear_greed", {"limit": 5})
    assert fng["rows"][0]["value"] == 68.0 and fng["rows"][0]["classification"] == "Greed"


def test_open_catalog_disable_switch_hides_and_blocks(monkeypatch):
    monkeypatch.setenv("FINSIGHT_DISABLED_SOURCES", "binance")
    res = open_catalog.search_open_data("比特币", limit=12)
    assert all(not item["endpoint"].startswith("binance.") for item in res["results"])
    with pytest.raises(open_catalog.OpenDataError, match="open_data_source_disabled"):
        open_catalog.call_open_data("binance.ticker_24h", {"symbol": "BTCUSDT"})
    with pytest.raises(open_catalog.OpenDataError, match="open_data_endpoint_not_found"):
        open_catalog.describe_open_data("unknown.endpoint")


# ---------------------------------------------------------------------------
# 3. 宽表智能列压缩 + 按凭证动态裁剪工具面 + ToolRegistry 联调
# ---------------------------------------------------------------------------

def test_envelope_shapes_wide_table_without_mutating_original():
    rows = [
        {
            "date": f"2026-12-{day:02d}",
            "ticker": "NVDA",
            "currency": "USD",
            "empty_note": None,
            "c1": day * 1.0, "c2": day * 2.0, "c3": day * 3.0, "c4": day * 4.0,
            "c5": day * 5.0, "c6": day * 6.0, "c7": day * 7.0, "c8": day * 8.0,
            "c9": day * 9.0, "c10": day * 10.0, "c11": day * 11.0,
        }
        for day in (21, 22, 23)
    ]
    data = {"rows": rows, "column_priority": ["date", "c11", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"]}
    result = ToolResult(status="ok", kind="table", data=data, sources=[Source(title="宽表源")])
    before = deepcopy(result.model_dump())

    projected = to_model(result, 1200, handle="h_wide")
    assert "公共列：ticker=NVDA · currency=USD" in projected
    assert "c11" in projected
    assert "已省略 2 列：c9、c10" in projected
    assert "read_data(handle='h_wide'" in projected
    assert "空列：empty_note" in projected
    assert tokens(projected) <= 1200
    assert result.model_dump() == before


def test_credential_scoped_tool_trimming_and_disabled_tools(monkeypatch):
    from backend.tools import env as tool_env

    monkeypatch.delenv("FRED_API_KEY", raising=False)
    monkeypatch.setattr(tool_env, "FRED_API_KEY", "")
    monkeypatch.delenv("FINSIGHT_DISABLED_TOOLS", raising=False)
    monkeypatch.delenv("FINSIGHT_DISABLED_SOURCES", raising=False)
    no_key_tools = financial_tools()
    assert "get_fred_data" not in no_key_tools
    assert {"data_api_search", "data_api_describe", "data_api_call"}.issubset(no_key_tools)

    monkeypatch.setenv("FRED_API_KEY", "test-fred-key")
    with_key_tools = financial_tools()
    assert "get_fred_data" in with_key_tools

    monkeypatch.setenv("FINSIGHT_DISABLED_TOOLS", "get_market_sentiment,data_api_call")
    trimmed = financial_tools()
    assert "get_market_sentiment" not in trimmed
    assert "data_api_call" not in trimmed


@pytest.mark.asyncio
async def test_registry_executes_open_catalog_and_records_handle_and_source(tmp_path, monkeypatch):
    from contextlib import asynccontextmanager
    from unittest.mock import AsyncMock

    open_catalog.clear_cache()
    monkeypatch.setattr(
        open_catalog,
        "_http_get_no_retry",
        lambda url, headers=None, timeout=12: SimpleNamespace(
            json=lambda: {"base": "USD", "date": "2026-12-23", "rates": {"CNY": 7.22}},
            content=b"{}",
            raise_for_status=lambda: None,
        ),
    )

    events = []

    @asynccontextmanager
    async def slot(*args, **kwargs):
        yield

    async def emit(kind, payload, agent_id="root"):
        events.append((kind, payload, agent_id))

    data = RunData("owner", "session", "run", "美元兑人民币汇率")
    data.storage_dir = tmp_path / "data"
    rt = SimpleNamespace(
        data=data, events=events, emit=emit, session_id="session", _knowledge=None,
        context=SimpleNamespace(owner="owner", run_id="run", guard=lambda: None, timeout=lambda v: v),
        model=SimpleNamespace(config=SimpleNamespace(context_window=32768), stream=AsyncMock()),
        limiter=SimpleNamespace(slot=slot),
        base_tools=financial_tools(), history=[], ui_context={}, actions={},
        report_title=None, observed_tickers=[], children=set(), _closed=False, tool_count=0,
    )
    registry = ToolRegistry(rt)

    search_res = await registry.execute(
        {"id": "c1", "type": "function", "function": {"name": "data_api_search", "arguments": {"query": "美元人民币汇率"}}},
        "root", "research_lead",
    )
    assert search_res.status == "ok" and search_res.kind == "control"
    assert registry.metadata(search_res)["handles"] == []

    call_res = await registry.execute(
        {"id": "c2", "type": "function", "function": {"name": "data_api_call", "arguments": {"endpoint": "frankfurter.rates", "params": {"base": "USD", "symbols": ["CNY"]}}}},
        "root", "research_lead",
    )
    assert call_res.status == "ok" and call_res.kind == "table"
    meta = registry.metadata(call_res)
    assert len(meta["handles"]) == 1 and meta["source_refs"] == ["1"]
    display = to_ui(call_res, "data_api_call", {"endpoint": "frankfurter.rates"})
    assert display["target"] == "frankfurter.rates" and display["title"] == "调用开放数据接口"
