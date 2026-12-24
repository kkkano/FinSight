"""针对线上快捷 query 报错的回归测试：租约清理、错误码映射、模型开关、情绪/对比/区间指标工具。"""
from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace

import pandas as pd
import pytest

from backend.agent_runtime import diagnostics, model_options
from backend.agent_runtime.adapters import invoke_adapter
from backend.agent_runtime.limits import CapacityExceeded, LeaseLimiter
from backend.config.settings import clear_settings_caches
from backend.services import model_selection as legacy


def test_lease_limiter_clear_leases_releases_stale_slots(tmp_path):
    db = tmp_path / "quota.sqlite"
    limiter = LeaseLimiter(db)
    assert limiter.clear_leases() == 0

    l1 = limiter.acquire("root", "u1", maximum=1, ttl=300)
    l2 = limiter.acquire("other", "u2", maximum=1, ttl=300)
    assert l1 is not None and l2 is not None
    assert limiter.acquire("root", "u3", maximum=1, ttl=300) is None

    assert limiter.clear_leases("other") == 1
    assert limiter.acquire("root", "u3", maximum=1, ttl=300) is None
    assert limiter.clear_leases() == 1
    assert limiter.acquire("root", "u3", maximum=1, ttl=300) is not None


def test_diagnostics_maps_root_capacity_and_model_billing_errors():
    assert diagnostics.exception_code(CapacityExceeded("root_capacity_exhausted")) == "root_capacity_exhausted"
    cap = diagnostics.error_info("root_capacity_exhausted")
    assert "已有研究正在进行" in cap["reason"]

    http402 = diagnostics.error_info("model_http_402")
    assert "额度" in http402["reason"] or "充值" in http402["reason"]

    http400 = diagnostics.error_info("model_http_400")
    assert "默认" in http400["recovery_action"]

    missing = diagnostics.error_info("analysis_result_missing")
    assert "result" in missing["reason"]


@pytest.mark.asyncio
async def test_disabled_models_env_marks_unavailable_and_blocks_selection(monkeypatch):
    monkeypatch.setenv("FINSIGHT_AGENT_MODEL", "gpt-6.1-terra")
    monkeypatch.setenv("FINSIGHT_AGENT_API_BASE", "https://existing.invalid/v1")
    monkeypatch.setenv("FINSIGHT_AGENT_API_KEY", "fixture-default-key")
    monkeypatch.setenv("STEPFUN_API_KEY", "fixture-step-plan-key")
    monkeypatch.setenv("FINSIGHT_AGENT_STEPFUN_API_KEY", "fixture-step-api-key")
    monkeypatch.setenv(
        "FINSIGHT_DISABLED_MODELS",
        f"{legacy.STEP_MODEL_ID}, {model_options.STEP_API_MODEL_ID}",
    )
    clear_settings_caches()
    try:
        catalog = {item["id"]: item for item in model_options.system_models()}
        assert catalog[legacy.SERVER_DEFAULT_MODEL_ID]["available"] is True
        assert catalog[legacy.STEP_MODEL_ID]["available"] is False
        assert catalog[model_options.STEP_API_MODEL_ID]["available"] is False

        for disabled_id in (legacy.STEP_MODEL_ID, model_options.STEP_API_MODEL_ID):
            with pytest.raises(legacy.ModelSelectionError, match="暂时不可用"):
                await model_options.resolve_selection({"source": "system", "model_id": disabled_id})

        selected = await model_options.resolve_selection(
            {"source": "system", "model_id": legacy.SERVER_DEFAULT_MODEL_ID}
        )
        assert selected.model == "gpt-6.1-terra"
    finally:
        clear_settings_caches()


def test_market_sentiment_adapter_returns_structured_table(monkeypatch):
    from backend.tools import http as tools_http

    payload = {
        "fear_and_greed": {
            "score": 42.346,
            "rating": "fear",
            "timestamp": "2026-12-23T16:00:00+00:00",
            "previous_close": 40.1,
            "previous_1_week": 38.2,
            "previous_1_month": 55.4,
            "previous_1_year": 61.0,
        }
    }
    monkeypatch.setattr(
        tools_http,
        "_http_get",
        lambda *args, **kwargs: SimpleNamespace(
            raise_for_status=lambda: None,
            json=lambda: payload,
        ),
    )

    result = invoke_adapter("get_market_sentiment", {}, lambda _args: "legacy text")
    assert result.status == "ok"
    assert result.kind == "table"
    assert result.data["score"] == pytest.approx(42.35)
    assert result.data["rating"] == "fear"
    assert len(result.data["rows"]) == 1
    assert result.sources and result.sources[0].url == "https://www.cnn.com/markets/fear-and-greed"

    def boom(*args, **kwargs):
        raise RuntimeError("network down")

    monkeypatch.setattr(tools_http, "_http_get", boom)
    failed = invoke_adapter("get_market_sentiment", {}, lambda _args: "legacy text")
    assert failed.status == "error"
    assert failed.error.code == "tool_provider_error"


def test_performance_comparison_normalizes_inverted_dict_and_falls_back(monkeypatch):
    from backend.agent_runtime.adapters import daily_prices
    from backend.tools import price

    seen = []
    closing = pd.DataFrame(
        {"Close": [100.0, 125.0]},
        index=pd.DatetimeIndex([datetime.now().replace(day=1), datetime.now()]),
    )

    def fake_ticker(symbol):
        seen.append(symbol)
        return SimpleNamespace(history=lambda **_: closing)

    monkeypatch.setattr(price, "create_ticker", fake_ticker)
    monkeypatch.setattr(price.time, "sleep", lambda _: None)

    inverted = price.get_performance_comparison_data({"AAPL": "Apple", "MSFT": "Microsoft"})
    assert inverted["status"] == "ok"
    assert seen == ["AAPL", "MSFT"]
    assert [(r["name"], r["ticker"]) for r in inverted["rows"]] == [("Apple", "AAPL"), ("Microsoft", "MSFT")]

    # 验证 yfinance 与 get_stock_historical_data 均失败时回退到 research_prices
    monkeypatch.setattr(price, "create_ticker", lambda _: SimpleNamespace(history=lambda **_: pd.DataFrame()))
    monkeypatch.setattr(price, "get_stock_historical_data", lambda *a, **k: {"error": "unavailable"})
    today = datetime.now().strftime("%Y-%m-%d")
    start_month = datetime.now().replace(day=1).strftime("%Y-%m-%d")
    monkeypatch.setattr(
        daily_prices,
        "research_prices",
        lambda symbol, **kwargs: {
            "provider": "tencent",
            "kline_data": [{"time": start_month, "close": 100.0}, {"time": today, "close": 110.0}],
        },
    )
    fallback_res = price.get_performance_comparison_data(["AAPL"])
    assert fallback_res["status"] == "ok"
    assert fallback_res["rows"][0]["current_price"] == pytest.approx(110.0)


def test_price_window_clamps_date_only_as_of_and_falls_back(monkeypatch):
    from backend.agent_runtime.adapters import daily_prices
    from backend.tools import price_window

    # 过去日期仍取当日 UTC 末尾，未来/今日日期截断到当前 UTC 时间
    past = price_window._request_time("2020-01-02")
    assert past.isoformat().startswith("2020-01-02T23:59:59")
    future = price_window._request_time("2099-12-31")
    assert future <= datetime.now(timezone.utc)

    # yfinance 抛异常时回退到 research_prices
    monkeypatch.setattr(price_window, "_completed_dates", lambda symbol, now, count: ["2026-10-01", "2026-10-02"])
    monkeypatch.setattr(
        price_window,
        "create_ticker",
        lambda symbol: SimpleNamespace(history=lambda **kwargs: (_ for _ in ()).throw(RuntimeError("yf 429"))),
    )
    monkeypatch.setattr(
        daily_prices,
        "research_prices",
        lambda symbol, **kwargs: {
            "provider": "tencent",
            "currency": "USD",
            "price_basis": "unknown",
            "source_url": "https://gu.qq.com/usNVDA.OQ",
            "kline_data": [
                {"time": "2026-10-01", "close": 100.0, "high": 102.0, "low": 99.0, "volume": 1000.0},
                {"time": "2026-10-02", "close": 110.0, "high": 112.0, "low": 101.0, "volume": 2000.0},
            ],
        },
    )
    res = price_window.get_price_window_metrics("NVDA", sessions=1, metrics=["cumulative_return"], as_of="2026-10-02")
    assert res["error"] is None
    assert res["source"] == "tencent"
    assert res["fallback_used"] is True
    assert res["metrics"]["cumulative_return"]["value"] == pytest.approx(0.10)


@pytest.mark.asyncio
async def test_render_table_supports_flat_dict_snapshot():
    from backend.agent_runtime.data import RunData
    from backend.agent_runtime.registry import ToolRegistry

    data = RunData("u1", "s1", "r1", "NVDA")
    handle = data.record(
        "get_technical_snapshot",
        {"ticker": "NVDA"},
        {"ticker": "NVDA", "close": 134.93, "ma20": 130.5, "rsi14": 58.2},
    )
    registry = ToolRegistry(SimpleNamespace(data=data, revision_stream=None, ui_context={}))
    result = await registry._artifact(
        {"handle": handle, "columns": ["close", "ma20", "rsi14"], "title": "NVDA 技术指标快照"},
        agent_id="root",
        table=True,
    )
    assert result.status == "ok"
    assert result.data["data"]["rows"] == [{"close": 134.93, "ma20": 130.5, "rsi14": 58.2}]

    with pytest.raises(ValueError, match="invalid_table_spec"):
        await registry._artifact(
            {"handle": handle, "columns": ["nonexistent_col"], "title": "坏表"},
            agent_id="root",
            table=True,
        )


@pytest.mark.asyncio
async def test_resolved_local_tool_retry_does_not_mark_partial_tool_failure(tmp_path):
    from backend.agent_runtime import finalize
    from backend.agent_runtime.data import RunData

    data = RunData("u1", "s1", "r1", "TSLA")
    data.save = lambda: None  # type: ignore[method-assign]
    rt = SimpleNamespace(
        report_title=None,
        report_revision=None,
        root_content="特斯拉最新走势已完成分析。",
        reviews=[],
        data=data,
        registry=SimpleNamespace(
            attempts=[
                {"name": "run_python", "inputs": {"code": "print(1)"}, "status": "error"},
                {"name": "run_python", "inputs": {"code": "result = 1"}, "status": "ok"},
            ]
        ),
        unknown_artifact_refs=[],
        observed_tickers=["TSLA"],
        actions={},
        tool_count=2,
        session_id="s1",
        ui_context={},
        context=SimpleNamespace(run_id="r1", owner="u1", usage=SimpleNamespace(summary=lambda: {})),
        model=SimpleNamespace(config=SimpleNamespace(model="gpt-6.1-terra")),
        accepting_instructions=True,
        drain=lambda _agent_id: [],
    )
    sink = SimpleNamespace(message_id="m1", snapshot=lambda: {"blocks": [], "artifacts": []})
    event = await finalize.completed_event(rt, {"stopped": "completed"}, sink, SimpleNamespace())
    assert event["answer_status"] == "answered"
    assert event["quality"]["reasons"] == []


@pytest.mark.asyncio
async def test_unresolved_local_compute_failure_does_not_mark_missing_sources():
    from backend.agent_runtime import finalize
    from backend.agent_runtime.data import RunData

    data = RunData("u1", "s1", "r2", "NVDA")
    data.save = lambda: None  # type: ignore[method-assign]
    rt = SimpleNamespace(
        report_title=None,
        report_revision=None,
        root_content="英伟达分析已完成。",
        reviews=[],
        data=data,
        registry=SimpleNamespace(
            attempts=[
                {"name": "get_stock_price", "inputs": {"ticker": "NVDA"}, "status": "ok"},
                {"name": "search", "tool_call_id": "s1", "turn_index": 0, "inputs": {"query": "NVDA old", "search_task_id": "nv-latest"}, "status": "error"},
                {"name": "search", "tool_call_id": "s2", "turn_index": 1, "inputs": {"query": "NVDA latest", "search_task_id": "nv-latest", "retry_of": "s1"}, "status": "ok"},
                {"name": "run_python", "inputs": {"code": "1/0"}, "status": "error"},
            ]
        ),
        unknown_artifact_refs=[],
        observed_tickers=["NVDA"],
        actions={},
        tool_count=4,
        session_id="s1",
        ui_context={},
        context=SimpleNamespace(run_id="r2", owner="u1", usage=SimpleNamespace(summary=lambda: {})),
        model=SimpleNamespace(config=SimpleNamespace(model="gpt-6.1-terra")),
        accepting_instructions=True,
        drain=lambda _agent_id: [],
    )
    sink = SimpleNamespace(message_id="m2", snapshot=lambda: {"blocks": [], "artifacts": []})
    event = await finalize.completed_event(rt, {"stopped": "completed"}, sink, SimpleNamespace())
    codes = {reason["code"] for reason in event["quality"]["reasons"]}
    assert "partial_tool_failure" not in codes
    assert codes == {"partial_compute_failure"}


@pytest.mark.asyncio
async def test_generate_answer_does_not_deduct_review_reserve_for_regular_chat():
    from backend.agent_runtime import finalize
    from backend.services.run_context import RunContext

    captured_remaining: list[float] = []

    class _FakeRuntime:
        def __init__(self, report_title=None):
            self.report_title = report_title
            self.ui_context = {}
            self.context = RunContext.create(owner="u1", entry="chat", budget_seconds=200.0)
            self.root_content = ""
            self._stream_text = ""

        async def run_agent(self):
            captured_remaining.append(self.context.remaining_seconds)
            return {"stopped": "completed", "summary": "ok"}

    chat_rt = _FakeRuntime(report_title=None)
    await finalize._generate_answer(chat_rt)
    report_rt = _FakeRuntime(report_title="深度报告")
    await finalize._generate_answer(report_rt)

    # 普通聊天不应白扣 25% 核查时间；正式报告需保留核查余量。
    assert captured_remaining[0] > 190.0
    assert captured_remaining[1] < 160.0


def test_diagnostics_maps_model_incomplete_response_and_prompt_constrains_update_plan():
    from pathlib import Path
    from backend.agent_runtime.tool_catalog import available_tools

    incomplete = diagnostics.error_info("model_incomplete_response")
    assert "提前结束" in incomplete["reason"]
    cap = diagnostics.error_info("root_capacity_exhausted")
    assert "并发已满" in cap["reason"]

    prompt = (Path(__file__).resolve().parents[1] / "agent_runtime" / "prompts" / "system.md").read_text(encoding="utf-8")
    assert "不要调用 update_plan" in prompt
    assert "completed" in prompt
    assert "只做第一步" in prompt

    fake_registry = SimpleNamespace(
        runtime=SimpleNamespace(base_tools={}, ui_context={}),
        skills=SimpleNamespace(catalog=lambda: [], guidance=lambda _id: {"content": ""}),
        _read_data=None, _search_memory=None, _run_python=None, _artifact=None, _render_svg=None,
        _spawn_agents=None, _propose_action=None, _update_plan=None, _mark_report=None,
    )
    tools = available_tools(fake_registry, "root", "research_lead", 0)
    plan_desc = tools["update_plan"].description
    assert "简单问题不要调用" in plan_desc
    assert "completed" in plan_desc


def test_same_user_can_acquire_ten_concurrent_root_leases(tmp_path):
    limiter = LeaseLimiter(tmp_path / "quota10.sqlite")
    leases = [limiter.acquire("root", "u1", maximum=10, owner_max=10, ttl=60) for _ in range(10)]
    assert all(leases)
    assert limiter.acquire("root", "u1", maximum=10, owner_max=10, ttl=60) is None
    for lease in leases:
        limiter.release(lease)



