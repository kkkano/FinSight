"""Phase 3 & 4：三区间指标预热、移动均线首日完整性、扩展金融数学与 ToolSpec 分层参数预算测试。"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import pandas as pd
import pytest

from backend.analysis_worker import finsight
from backend.agent_runtime.tool_spec import ToolSpec, schema
from backend.services.market_history_view import clip_history_period


def _make_business_bars(total_days: int, end_day: date = date(2026, 12, 22)) -> list[dict]:
    bars = []
    cur = end_day - timedelta(days=int(total_days * 1.5))
    price = 400.0
    while cur <= end_day:
        if cur.weekday() < 5:
            price += 0.5
            bars.append({"time": cur.isoformat(), "open": price - 1, "high": price + 2, "low": price - 2, "close": round(price, 2), "volume": 10_000_000})
        cur += timedelta(days=1)
    return bars[-total_days:]


def test_clip_history_period_preserves_warmup_bars_and_first_display_ma50_is_non_null():
    bars = _make_business_bars(360)
    raw = {"kline_data": bars, "data": bars, "asset": {"timezone": "America/New_York"}}
    now = datetime(2026, 12, 22, 21, 0, tzinfo=timezone.utc)

    clipped = clip_history_period(raw, "1y", now=now, warmup_bars=60)
    assert clipped["warmup_bars_requested"] == 60
    assert clipped["warmup_bars_actual"] == 60
    assert clipped["data_start"] < clipped["display_start"]
    assert clipped["data_end"] == "2026-12-22"

    frame = pd.DataFrame(clipped["data"]).rename(columns={"time": "date"})
    ma_out = finsight.moving_averages(frame, windows=(20, 50), display_start=clipped["display_start"])
    assert ma_out["method"]["warmup_satisfied"] == {"ma20": True, "ma50": True}
    assert ma_out["method"]["display_start"] == clipped["display_start"]

    first_display = next(row for row in ma_out["rows"] if row["date"][:10] >= clipped["display_start"])
    assert first_display["ma20"] is not None
    assert first_display["ma50"] is not None

    # 无预热时窗口不足保持 None，绝不补零
    no_warmup = clip_history_period(raw, "1y", now=now, warmup_bars=0)
    ma_no_warmup = finsight.moving_averages(
        pd.DataFrame(no_warmup["data"]).rename(columns={"time": "date"}),
        windows=(20, 50),
        display_start=no_warmup["display_start"],
    )
    assert ma_no_warmup["method"]["warmup_satisfied"] == {"ma20": False, "ma50": False}
    assert ma_no_warmup["rows"][0]["ma20"] is None
    assert ma_no_warmup["rows"][0]["ma50"] is None


def test_return_distribution_and_option_payoff():
    bars = _make_business_bars(80)
    frame = pd.DataFrame(bars).rename(columns={"time": "date"})
    dist = finsight.return_distribution(frame, bins=10)
    assert len(dist["rows"]) == 10
    assert sum(row["count"] for row in dist["rows"]) == dist["stats"]["observations"]
    assert dist["stats"]["observations"] == 79

    payoff = finsight.option_payoff(strike=100, premium=5, option_type="call", side="long", steps=21)
    assert payoff["breakeven"] == 105.0
    low_row = payoff["rows"][0]
    high_row = payoff["rows"][-1]
    assert low_row["payoff_per_share"] == -5.0
    assert high_row["payoff_per_share"] == pytest.approx(25.0)


def test_tool_spec_max_args_bytes_supports_tiered_utf8_budgets():
    normal = ToolSpec("normal", "d", schema({"text": {"type": "string"}}, ["text"]), lambda x: x)
    visual = ToolSpec("render_svg", "d", schema({"svg": {"type": "string"}}, ["svg"]), lambda x: x, max_args_bytes=80_000)

    # 30,000 UTF-8 bytes exceeds default 24,000 but fits inside render_svg's 80,000 budget
    payload_30k = "a" * 30_000
    with pytest.raises(ValueError, match="tool_arguments_too_large"):
        normal.validate({"text": payload_30k})
    assert visual.validate({"svg": payload_30k})["svg"] == payload_30k

    # 85,000 UTF-8 bytes exceeds render_svg's 80,000 budget
    with pytest.raises(ValueError, match="tool_arguments_too_large"):
        visual.validate({"svg": "a" * 85_000})


def test_chart_range_extend_endpoint_honors_as_of_and_recomputes_warmed_ma(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.api.execution_router import ExecutionRouterDeps, create_execution_router

    bars = _make_business_bars(420, end_day=date(2026, 12, 22))
    monkeypatch.setattr(
        "backend.agent_runtime.adapters.daily_prices.research_prices",
        lambda ticker, *, period=None, interval="1d", warmup_bars=0, as_of=None: {
            "kline_data": bars,
            "data": bars,
            "provider": "tencent",
            "source": "tencent",
            "price_basis": "split_adjusted_close",
            "asset": {"timezone": "America/New_York"},
        },
    )

    app = FastAPI()
    app.include_router(create_execution_router(ExecutionRouterDeps(
        resolve_thread_id=lambda sid: sid or "s1",
        update_session_context=lambda *a, **k: None,
    )))
    with TestClient(app) as client:
        resp = client.post(
            "/api/execute/chart-range",
            json={
                "ticker": "QQQ",
                "period": "1y",
                "as_of": "2026-12-10",
                "source": "tencent",
                "price_basis": "split_adjusted_close",
                "indicators": ["ma20", "ma50"],
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["rows"][-1]["date"] <= "2026-12-10"
        assert body["rows"][0]["ma20"] is not None
        assert body["rows"][0]["ma50"] is not None

        # 口径冲突返回 409 保护原快照
        mismatch = client.post(
            "/api/execute/chart-range",
            json={
                "ticker": "QQQ",
                "period": "1y",
                "as_of": "2026-12-10",
                "price_basis": "unadjusted_close",
                "indicators": ["ma20"],
            },
        )
        assert mismatch.status_code == 409


def test_chart_range_extend_preserves_historical_as_of_window_and_ma50_warmup(monkeypatch):
    """P0-3 回归：对历史截至日请求 1y 扩展，research_prices 不得先按今天裁剪导致丢行情或首日 MA50 为空。"""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.api.execution_router import ExecutionRouterDeps, create_execution_router

    bars = _make_business_bars(560, end_day=date(2026, 12, 22))
    fetched_periods: list[str | None] = []

    def fake_primary(ticker, period, interval):
        fetched_periods.append(period)
        return {
            "kline_data": bars,
            "data": bars,
            "provider": "yfinance",
            "source": "yfinance",
            "price_basis": "split_adjusted_close",
            "asset": {"timezone": "America/New_York"},
        }

    monkeypatch.setattr("backend.agent_runtime.adapters.daily_prices._primary", fake_primary)

    app = FastAPI()
    app.include_router(create_execution_router(ExecutionRouterDeps(
        resolve_thread_id=lambda sid: sid or "s1",
        update_session_context=lambda *a, **k: None,
    )))
    with TestClient(app) as client:
        recent = client.post(
            "/api/execute/chart-range",
            json={
                "ticker": "QQQ",
                "period": "1y",
                "as_of": "2026-12-22",
                "price_basis": "split_adjusted_close",
                "indicators": ["ma20", "ma50"],
            },
        )
        historical = client.post(
            "/api/execute/chart-range",
            json={
                "ticker": "QQQ",
                "period": "1y",
                "as_of": "2026-06-26",
                "price_basis": "split_adjusted_close",
                "indicators": ["ma20", "ma50"],
            },
        )
    assert recent.status_code == 200
    assert historical.status_code == 200
    recent_rows = recent.json()["rows"]
    hist_rows = historical.json()["rows"]
    assert len(recent_rows) >= 250
    assert len(hist_rows) >= 250
    assert hist_rows[-1]["date"] <= "2026-06-26"
    assert hist_rows[0]["date"] <= "2025-07-01"
    assert hist_rows[0]["ma20"] is not None
    assert hist_rows[0]["ma50"] is not None
    assert any(p in {"2y", "5y", "max"} for p in fetched_periods)


def test_historical_tool_supports_deterministic_warmed_indicators(monkeypatch):
    from backend.agent_runtime.financial_tools import _historical

    bars = _make_business_bars(420, end_day=date(2026, 12, 22))
    monkeypatch.setattr(
        "backend.agent_runtime.adapters.daily_prices.research_prices",
        lambda ticker, *, period=None, interval="1d", warmup_bars=0, as_of=None: clip_history_period(
            {
                "kline_data": bars,
                "data": bars,
                "provider": "tencent",
                "source": "tencent",
                "asset": {"timezone": "America/New_York"},
            },
            period or "1y",
            now=datetime(2026, 12, 22, 21, 0, tzinfo=timezone.utc),
            warmup_bars=warmup_bars,
        ),
    )

    out = _historical({"ticker": "QQQ", "period": "3mo", "interval": "1d", "indicators": ["ma20", "ma50"]})
    assert out["warmup_bars_requested"] >= 60
    assert out["warmup_satisfied"] == {"ma20": True, "ma50": True}
    display_rows = [r for r in out["data"] if str(r.get("time") or r.get("date"))[:10] >= out["display_start"]]
    assert display_rows[0]["ma20"] is not None
    assert display_rows[0]["ma50"] is not None



