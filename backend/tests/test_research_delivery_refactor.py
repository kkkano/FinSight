"""2026-12-13 研究交付与运行时重构全批次单元测试。"""
from __future__ import annotations

import json
import time
from types import SimpleNamespace

import pytest

from backend.agent_runtime import loop, verifier
from backend.agent_runtime.actions import ActionStore
from backend.agent_runtime.compactor import ContextBudgetExceeded
from backend.agent_runtime.data import RunData
from backend.agent_runtime.envelope import ToolResult
from backend.agent_runtime.finalize import _report_id, build_report, initial_answer
from backend.agent_runtime.limits import CapacityExceeded, TokenReservations
from backend.agent_runtime.registry import ToolRegistry, ToolSpec, schema
from backend.api.conversation_router import ConversationRouterDeps, create_conversation_router
from backend.api.report_router import _public_shared_report
from backend.api.schemas import ChatContext, ChatRequest
from backend.api.session_context import _build_ui_context
from backend.services.run_context import RunContext
from backend.tests.test_runtime_event_contract import make_pipeline
from backend.tests.test_runtime_loop_contract import ScriptedModel, runtime_environment, text_turn, tool_turn


def _quote_tool():
    return ToolSpec(
        "get_stock_price",
        "合成报价",
        schema({"ticker": {"type": "string"}}, ["ticker"]),
        lambda args: ToolResult(
            status="ok",
            kind="quote",
            data={"ticker": args["ticker"], "price": 123.45},
            sources=[{"title": "合成行情", "url": "https://example.test/quote"}],
        ),
        financial=True,
        enveloped=True,
    )


def test_report_id_is_deterministic_per_owner_and_isolated_across_tenants():
    first = _report_id("user-a", "same-run-id")
    second = _report_id("user-a", "same-run-id")
    other = _report_id("user-b", "same-run-id")
    assert first == second
    assert first != other
    assert first.startswith("rpt_") and len(first) == 28


@pytest.mark.asyncio
async def test_report_quality_blocks_missing_coverage_and_missing_citations(make_pipeline):
    # 空 coverage 必须阻断报告发布（missing_coverage）
    empty_cov = {"verdict": "pass", "findings": [], "coverage": []}
    run_cov = make_pipeline(
        [tool_turn(("q", "get_stock_price", {"ticker": "AAPL"})),
         text_turn("价格为 123.45 美元。[1]"),
         tool_turn(("r", "submit_review", empty_cov))],
        output_mode="investment_report",
        tools={"get_stock_price": _quote_tool()},
    )
    final_cov = [event async for event in run_cov.stream][-1]
    assert final_cov["publishable"] is False and final_cov["report"] is None
    assert any(item["code"] == "missing_coverage" for item in final_cov["quality"]["reasons"])

    # 无任何有效引用必须阻断报告发布（missing_citations）
    full_cov = {"verdict": "pass", "findings": [], "coverage": [{"requirement": "说明结论", "met": True}]}
    run_cite = make_pipeline(
        [text_turn("无引用正文。"), tool_turn(("r", "submit_review", full_cov))],
        output_mode="investment_report",
    )
    final_cite = [event async for event in run_cite.stream][-1]
    assert final_cite["publishable"] is False and final_cite["report"] is None
    assert any(item["code"] == "missing_citations" for item in final_cite["quality"]["reasons"])


def test_public_shared_report_sanitizes_artifacts_without_leaking_meta():
    raw = {
        "report_id": "rpt_123",
        "ticker": "NVDA",
        "title": "NVDA 研究报告",
        "summary": "摘要",
        "generated_at": "2026-12-13T00:00:00Z",
        "synthesis_report": "正文",
        "sections": [],
        "citations": [],
        "meta": {
            "run_id": "secret-run",
            "session_id": "public:alice:secret",
            "reviews": [{"review_id": "r1"}],
            "report_revision": {"original": "draft"},
            "artifacts": [
                {
                    "artifact_id": "chart_1",
                    "kind": "chart",
                    "title": "股价走势",
                    "spec": {"chart_type": "line"},
                    "data": {"rows": [{"x": "2026-12-01", "y": 100}]},
                    "source_refs": ["1"],
                    "limitations": ["延迟数据"],
                    "dataset_refs": ["h_internal_secret"],
                    "method": {"code": "internal"},
                },
                {"artifact_id": "internal_1", "kind": "internal_debug", "title": "忽略"},
            ],
        },
    }
    shared = _public_shared_report(raw)
    assert "meta" not in shared
    assert "session_id" not in shared
    assert len(shared["artifacts"]) == 1
    artifact = shared["artifacts"][0]
    assert artifact["artifact_id"] == "chart_1"
    assert set(artifact.keys()) == {"artifact_id", "kind", "title", "spec", "data", "source_refs", "limitations"}


@pytest.mark.asyncio
async def test_initial_answer_catches_token_budget_exhaustion_and_keeps_streamed_text(tmp_path):
    events = []

    async def emit(kind, payload, agent_id="root"):
        events.append((kind, payload, agent_id))

    class ExhaustingModel(ScriptedModel):
        async def stream(self, messages, tools, **kwargs):
            raise CapacityExceeded("run_token_budget_exhausted")
            yield  # pragma: no cover

    ctx = RunContext.create(owner="alice", entry="chat", budget_seconds=60)
    rt = loop.AgentRuntime(context=ctx, session_id="s1", query="分析", model=ExhaustingModel([]), emit=emit, tools={})
    rt.data.storage_dir = tmp_path
    rt._stream_text = "已流出的半段回答"
    result = await initial_answer(rt)
    assert result["stopped"] == "token_budget"
    assert result["summary"] == "已流出的半段回答"
    assert rt.root_content == "已流出的半段回答"
    assert rt._answer_parts == [("已流出的半段回答", "length")]
    assert rt.transcripts["root"][-1] == {"role": "assistant", "content": "已流出的半段回答"}


@pytest.mark.asyncio
async def test_loop_projects_expanded_ui_context_preserving_zero_and_false_without_user_id(tmp_path, monkeypatch):
    monkeypatch.setenv("FINSIGHT_AGENT_MIN_REQUEST_INTERVAL_SECONDS", "0")
    monkeypatch.setenv("FINSIGHT_AGENT_TOKEN_BUDGET", "300000")
    model = ScriptedModel([text_turn("ok")])
    ctx = RunContext.create(owner="alice", entry="chat", budget_seconds=60)
    rt = loop.AgentRuntime(
        context=ctx,
        session_id="s1",
        query="看指标",
        model=model,
        emit=lambda *_args: None,
        tools={},
        ui_context={
            "__user_id": "alice",
            "view": "dashboard",
            "source_view": "dashboard",
            "source_tab": "financials",
            "active_symbol": "AAPL",
            "strict_selection": False,
            "selected_metric": {"id": "pe", "value": 0, "unit": "x"},
            "time_range": {"period": "1y"},
            "data_refs": ["ref_1"],
            "skill_ids": [],
        },
    )
    rt.data.storage_dir = tmp_path
    async def noop(*_args, **_kwargs):
        return None
    rt._emit = noop
    await rt.run_agent("root", "research_lead", "看指标")
    context_msg = json.loads(model.inputs[0]["messages"][1]["content"])
    ui = context_msg["ui_context"]
    assert "__user_id" not in ui
    assert ui["source_view"] == "dashboard"
    assert ui["source_tab"] == "financials"
    assert ui["strict_selection"] is False
    assert ui["selected_metric"] == {"id": "pe", "value": 0, "unit": "x"}
    assert ui["time_range"] == {"period": "1y"}
    assert ui["data_refs"] == ["ref_1"]
    assert "skill_ids" not in ui


def test_build_ui_context_forwards_metric_time_range_and_data_refs():
    req = ChatRequest(
        query="解释毛利率",
        context=ChatContext(
            active_symbol="MSFT",
            source_view="dashboard",
            source_tab="overview",
            selected_metric={"id": "gross_margin", "value": 0, "unit": "%"},
            time_range={"period": "3y"},
            data_refs=["d1"],
        ),
    )
    ui = _build_ui_context(req)
    assert ui["selected_metric"]["value"] == 0
    assert ui["time_range"] == {"period": "3y"}
    assert ui["data_refs"] == ["d1"]


@pytest.mark.asyncio
async def test_verifier_strips_artifact_data_and_maps_budget_and_context_errors(tmp_path, monkeypatch):
    monkeypatch.setenv("FINSIGHT_AGENT_MIN_REQUEST_INTERVAL_SECONDS", "0")
    monkeypatch.setenv("FINSIGHT_AGENT_TOKEN_BUDGET", "300000")
    captured_tasks = []

    async def fake_run(_reviewer, _spec, task, handles=None):
        captured_tasks.append(json.loads(task))
        raise CapacityExceeded("run_token_budget_exhausted")

    monkeypatch.setattr(verifier, "run", fake_run)
    ctx = RunContext.create(owner="alice", entry="chat", budget_seconds=60)
    model = ScriptedModel([])
    async def noop(*_args, **_kwargs):
        return None
    rt = loop.AgentRuntime(context=ctx, session_id="s1", query="分析", model=model, emit=noop, tools={})
    rt.data.storage_dir = tmp_path
    rt.data.add_artifact({
        "artifact_id": "chart_big",
        "kind": "chart",
        "title": "大表",
        "dataset_refs": ["h_1"],
        "source_refs": ["1"],
        "spec": {"chart_type": "line"},
        "data": {"rows": [{"x": i, "y": i * 2} for i in range(500)]},
    }, lifecycle="published")
    res_budget = await verifier.review_answer(rt, "回答正文")
    assert res_budget["status"] == "unavailable"
    assert res_budget["error_code"] == "review_budget_exhausted"
    assert "data" not in captured_tasks[0]["artifacts"][0]
    assert captured_tasks[0]["artifacts"][0]["artifact_id"] == "chart_big"

    async def fake_ctx_err(_reviewer, _spec, _task, handles=None):
        raise ContextBudgetExceeded(120000, 64000)

    monkeypatch.setattr(verifier, "run", fake_ctx_err)
    res_ctx = await verifier.review_answer(rt, "回答正文")
    assert res_ctx["error_code"] == "review_context_exceeded"


@pytest.mark.asyncio
async def test_loop_root_reserves_budget_for_review(tmp_path, monkeypatch):
    monkeypatch.setenv("FINSIGHT_AGENT_MIN_REQUEST_INTERVAL_SECONDS", "0")
    # budget=40000 -> review_reserve = max(4000, int(40000*0.12)) = 4800
    # 预先占掉 35500 -> remaining=4500 <= review_reserve -> 首轮即收尾不暴露普通工具
    model = ScriptedModel([text_turn("按预算收尾回答。")])
    ctx = RunContext.create(owner="alice", entry="chat", budget_seconds=60)
    async def noop(*_args, **_kwargs):
        return None
    rt = loop.AgentRuntime(context=ctx, session_id="s1", query="分析", model=model, emit=noop,
                           tools={"get_stock_price": _quote_tool()})
    rt.data.storage_dir = tmp_path
    rt.budget = TokenReservations(maximum=40000)
    await rt.budget.reserve(35500)
    await rt.run_agent("root", "research_lead", "分析")
    assert model.inputs[0]["tools"] == []


def test_rundata_ttl_corruption_safety_and_dirty_save_skip(tmp_path, monkeypatch):
    data = RunData("alice", "sess-1", "run-1", "分析")
    data.storage_dir = tmp_path
    assert data.needs_save is False
    quote_ref = data.record("get_stock_price", {"ticker": "AAPL"}, {"price": 100}, kind="quote")
    news_ref = data.record("get_company_news", {"ticker": "AAPL"}, {"articles": [{"title": "x"}]}, kind="news")
    table_ref = data.record("get_company_info", {"ticker": "AAPL"}, {"name": "Apple"}, kind="table")
    now = time.time()
    assert 850 <= data.record_expires_at[quote_ref] - now <= 910
    assert 1750 <= data.record_expires_at[news_ref] - now <= 1810
    assert 43150 <= data.record_expires_at[table_ref] - now <= 43210
    assert data.needs_save is True
    data.save()
    assert data.needs_save is False
    path = data._path("run-1")
    mtime_first = path.stat().st_mtime_ns
    # 无新变更时 save() 直接跳过写盘
    data.save()
    assert path.stat().st_mtime_ns == mtime_first

    # 手动把 quote 改成已过期，验证 restore() 只恢复未过期的 table/news
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["record_expires_at"][quote_ref] = time.time() - 10
    path.write_text(json.dumps(payload), encoding="utf-8")
    restored = RunData("alice", "sess-1", "run-2", "追问")
    restored.storage_dir = tmp_path
    assert restored.restore("run-1") is True
    assert quote_ref not in restored.records
    assert table_ref in restored.records and news_ref in restored.records
    assert restored.needs_save is True

    # 损坏 JSON 文件时 restore() 必须安全返回 False 而不是抛异常
    path.write_text("{corrupted-json", encoding="utf-8")
    corrupted = RunData("alice", "sess-1", "run-3", "追问")
    corrupted.storage_dir = tmp_path
    assert corrupted.restore("run-1") is False


@pytest.mark.asyncio
async def test_strict_selection_filters_unselected_handles_across_context_read_python_and_artifact(tmp_path, monkeypatch):
    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_URL", "http://worker.invalid")
    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_TOKEN", "fixture-worker-token-0123456789abcdef")
    ctx = RunContext.create(owner="alice", entry="chat", budget_seconds=60)
    async def noop(*_args, **_kwargs):
        return None
    rt = loop.AgentRuntime(
        context=ctx,
        session_id="s1",
        query="基于选中研报分析",
        model=ScriptedModel([]),
        emit=noop,
        tools={},
        ui_context={
            "strict_selection": True,
            "selection": {"type": "url", "id": "sel-1", "title": "选中文章", "url": "https://sec.example/10k"},
        },
    )
    rt.data.storage_dir = tmp_path
    selected_ref = rt.data.record(
        "fetch_url_content",
        {"url": "https://sec.example/10k"},
        {"rows": [{"year": "2026", "rev": 100}]},
        kind="document",
    )
    unrelated_ref = rt.data.record(
        "get_stock_price",
        {"ticker": "MSFT"},
        {"rows": [{"date": "2026-12-01", "close": 400}]},
        kind="quote",
    )
    registry = ToolRegistry(rt)
    visible_handles = [item["handle"] for item in registry.context_index()]
    assert visible_handles == [selected_ref]

    def call(name, arguments):
        return {"id": "c1", "type": "function", "function": {"name": name, "arguments": json.dumps(arguments)}}

    read_bad = await registry.execute(call("read_data", {"handle": unrelated_ref}), "root", "research_lead")
    assert read_bad.status == "error" and read_bad.error.code == "selection_scope_violation"
    py_bad = await registry.execute(call("run_python", {"code": "result=1", "handles": [unrelated_ref]}), "root", "research_lead")
    assert py_bad.status == "error" and py_bad.error.code == "selection_scope_violation"
    tbl_bad = await registry.execute(
        call("render_table", {"handle": unrelated_ref, "columns": ["close"], "title": "越界表"}),
        "root",
        "research_lead",
    )
    assert tbl_bad.status == "error" and tbl_bad.error.code == "selection_scope_violation"

    read_ok = await registry.execute(call("read_data", {"handle": selected_ref}), "root", "research_lead")
    assert read_ok.status == "ok"
    tbl_ok = await registry.execute(
        call("render_table", {"handle": selected_ref, "columns": ["year", "rev"], "title": "选中表"}),
        "root",
        "research_lead",
    )
    assert tbl_ok.status == "ok"


def test_action_store_list_for_run_and_get(tmp_path):
    store = ActionStore(path=tmp_path / "actions.sqlite")
    a1 = {"action_id": "act_1", "action": "watchlist.add", "ticker": "AAPL", "payload_hash": "a" * 64, "status": "proposed", "expires_at": time.time() + 600}
    a2 = {"action_id": "act_2", "action": "watchlist.remove", "ticker": "TSLA", "payload_hash": "b" * 64, "status": "proposed", "expires_at": time.time() + 600}
    store.propose("alice", "run-1", a1)
    store.propose("alice", "run-1", a2)
    store.propose("bob", "run-1", a1)
    listed = store.list_for_run("alice", "run-1")
    assert [item["action_id"] for item in listed] == ["act_1", "act_2"]
    assert store.get("alice", "run-1", "act_2")["ticker"] == "TSLA"
    assert store.get("bob", "run-1", "act_2") is None


def test_conversation_router_uses_sql_summary_fast_path():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    full_called = False
    summary_called = False

    def full_list(_user_id):
        nonlocal full_called
        full_called = True
        return []

    def summary_list(user_id):
        nonlocal summary_called
        summary_called = True
        return [{
            "session_id": f"public:{user_id}:t1",
            "title": "NVDA 研究",
            "message_count": 4,
            "last_message_preview": "摘要",
            "created_at": 100.0,
            "updated_at": 200.0,
            "run_status": "completed",
            "answer_status": "answered",
        }]

    app = FastAPI()
    @app.middleware("http")
    async def inject_user(request, call_next):
        request.state.user_id = "alice"
        return await call_next(request)

    app.include_router(create_conversation_router(ConversationRouterDeps(
        resolve_thread_id=lambda sid: sid or "public:alice:new",
        get_session_context=lambda _sid: SimpleNamespace(get_state=lambda: {}),
        list_session_contexts=lambda: [{"session_id": "public:alice:t1", "current_focus": "NVDA"}],
        clear_session_context=lambda _sid, _uid: {},
        list_conversation_records=full_list,
        list_conversation_summaries=summary_list,
    )))
    resp = TestClient(app).get("/api/conversations?summary_only=true")
    assert resp.status_code == 200
    assert summary_called is True and full_called is False
    data = resp.json()
    assert data["count"] == 1
    assert data["items"][0]["current_focus"] == "NVDA"
    assert data["items"][0]["message_count"] == 4
