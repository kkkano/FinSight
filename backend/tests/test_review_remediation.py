"""Codex review 全阶段修复的回归与边界单元测试。"""
from __future__ import annotations

import asyncio
from copy import deepcopy
from dataclasses import replace
from datetime import datetime, timezone
import json
from types import SimpleNamespace

import pytest

from backend.agent_runtime import model_options
from backend.agent_runtime.compactor import Compactor
from backend.agent_runtime.config import ModelConfig
from backend.agent_runtime.data import RunData
from backend.agent_runtime.envelope import ToolError, ToolResult
from backend.agent_runtime.events import EventSink
from backend.agent_runtime.finalize import completed_event
from backend.agent_runtime.history_compaction import (
    compact_conversation_history,
    compute_effective_input_budget,
    filter_valid_history,
    prepare_history_for_run,
    validate_compaction_summary,
)
from backend.agent_runtime.registry import ToolSpec, schema
from backend.services import conversation_store as conv_module
from backend.services import model_selection as legacy_model_selection
from backend.services import research_run_store as run_module
from backend.services.run_context import RunContext
from backend.tests.test_runtime_event_contract import make_pipeline
from backend.tests.test_runtime_loop_contract import (
    ScriptedModel,
    make_runtime,
    runtime_environment,
    text_turn,
    tool_turn,
)


def _err(code: str = "tool_provider_error", message: str = "工具失败") -> ToolError:
    return ToolError(code=code, user_message=message, retryable=True)


def _reason_codes(event: dict) -> set[str]:
    return {item["code"] for item in (event.get("quality") or {}).get("reasons", [])}


def _series_tool(responses_by_period: dict[str, list[ToolResult]]):
    counts: dict[str, int] = {}

    def invoke(args):
        period = str(args.get("period") or "1mo")
        seq = counts.get(period, 0)
        counts[period] = seq + 1
        bucket = responses_by_period[period]
        return bucket[min(seq, len(bucket) - 1)]

    return ToolSpec(
        "get_stock_historical_data",
        "历史行情",
        schema({"ticker": {"type": "string"}, "period": {"type": "string"}}, ["ticker"]),
        invoke,
        financial=True,
        enveloped=True,
    )


@pytest.mark.asyncio
async def test_series_tool_different_periods_and_ok_then_fail_keep_partial_tool_failure(make_pipeline):
    # 场景 1：1mo 成功 + 5y 失败，不可因同标的 1mo 成功消掉 5y 失败
    ok_1mo = ToolResult(status="ok", kind="series", data={"rows": [{"date": "2026-12-01", "close": 100}]},
                        sources=[{"title": "AAPL 1mo", "url": "https://example.test/1mo"}])
    fail_5y = ToolResult(status="error", kind="series", error=_err(message="5y 数据源超时"))
    run1 = make_pipeline(
        [
            tool_turn(("c1", "get_stock_historical_data", {"ticker": "AAPL", "period": "1mo"})),
            tool_turn(("c2", "get_stock_historical_data", {"ticker": "AAPL", "period": "5y"})),
            text_turn("已取得近 1 个月走势，5 年长周期拉取失败。[1]"),
        ],
        tools={"get_stock_historical_data": _series_tool({"1mo": [ok_1mo], "5y": [fail_5y]})},
    )
    done1 = [event async for event in run1.stream][-1]
    assert "partial_tool_failure" in _reason_codes(done1)

    # 场景 2：同一范围（AAPL 搜索）先成功再失败（第 2 次换条件明确报错），不可被前序成功抵消
    def search_ok_then_fail(args):
        q = str(args.get("query") or "")
        if "ok" in q:
            return ToolResult(status="ok", kind="news", data={"items": [{"title": "前期命中"}]},
                              sources=[{"title": "AAPL 首轮新闻", "url": "https://example.test/news-ok"}])
        return ToolResult(status="error", kind="news", error=_err(message="后续专题搜索超时"))

    run2 = make_pipeline(
        [
            tool_turn(("s1", "search", {"ticker": "AAPL", "query": "AAPL ok news"})),
            tool_turn(("s2", "search", {"ticker": "AAPL", "query": "AAPL fail guidance"})),
            text_turn("前期命中，后续专题搜索失败。[1]"),
        ],
        tools={
            "search": ToolSpec(
                "search",
                "搜索资讯",
                schema({"query": {"type": "string"}, "ticker": {"type": "string"}}, ["query"]),
                search_ok_then_fail,
                financial=True,
                enveloped=True,
            ),
        },
    )
    done2 = [event async for event in run2.stream][-1]
    assert "partial_tool_failure" in _reason_codes(done2)

    # 场景 3a：先失败、后在同一目标上重试成功 -> 仅严格后序 ok(j > i) 恢复失败
    run3_recovered = make_pipeline(
        [
            tool_turn(("c1", "get_stock_historical_data", {"ticker": "AAPL", "period": "5y"})),
            tool_turn(("c2", "get_stock_historical_data", {"ticker": "AAPL", "period": "5y"})),
            text_turn("重试后已完整取回 5y 行情。[1]"),
        ],
        tools={"get_stock_historical_data": _series_tool({"5y": [fail_5y, ok_1mo]})},
    )
    done3a = [event async for event in run3_recovered.stream][-1]
    assert "partial_tool_failure" not in _reason_codes(done3a)

    # 场景 3b：先失败、后重试仍返回 empty（非 ok）-> 不可抹去前序 error
    empty_res = ToolResult(status="empty", kind="series", data={"rows": []})
    run3_empty = make_pipeline(
        [
            tool_turn(("c1", "get_stock_historical_data", {"ticker": "AAPL", "period": "5y"})),
            tool_turn(("c2", "get_stock_historical_data", {"ticker": "AAPL", "period": "5y"})),
            text_turn("重试仍无结果。"),
        ],
        tools={"get_stock_historical_data": _series_tool({"5y": [fail_5y, empty_res]})},
    )
    done3b = [event async for event in run3_empty.stream][-1]
    assert "partial_tool_failure" in _reason_codes(done3b)


@pytest.mark.asyncio
async def test_compute_render_control_failures_are_separated_from_partial_tool_failure(make_pipeline, monkeypatch):
    from backend.agent_runtime.registry import ToolRegistry

    py_calls = 0

    async def compute_fn(_self, _args):
        nonlocal py_calls
        py_calls += 1
        if py_calls == 1:
            return ToolResult(status="ok", kind="computation", data={"result": {"val": 1}})
        return ToolResult(status="error", kind="computation", error=_err("python_exec_error", "代码执行报错"))

    from backend.agent_runtime import analysis

    # 场景 4：run_python 先成功再失败 -> partial_compute_failure，不误判为 partial_tool_failure
    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_URL", "http://worker.invalid")
    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_TOKEN", "fixture-worker-token-0123456789abcdef")
    analysis.set_analysis_worker_health_cache({"status": "ok", "ready": True})
    monkeypatch.setattr(ToolRegistry, "_run_python", compute_fn)
    run_py_fail = make_pipeline([
        tool_turn(("p1", "run_python", {"code": "result = 1", "handles": []})),
        tool_turn(("p2", "run_python", {"code": "1/0", "handles": []})),
        text_turn("计算出现失败。"),
    ])
    done_py = [event async for event in run_py_fail.stream][-1]
    assert "partial_compute_failure" in _reason_codes(done_py)
    assert "partial_tool_failure" not in _reason_codes(done_py)

    # 场景 4b：run_python 先错后改对（同 handles/scope）-> 后序成功恢复前序错误
    py_recover_calls = 0

    async def compute_recover(_self, _args):
        nonlocal py_recover_calls
        py_recover_calls += 1
        if py_recover_calls == 1:
            return ToolResult(status="error", kind="computation", error=_err("python_exec_error", "语法错误"))
        return ToolResult(status="ok", kind="computation", data={"result": {"val": 42}})

    monkeypatch.setattr(ToolRegistry, "_run_python", compute_recover)
    run_py_ok = make_pipeline([
        tool_turn(("p1", "run_python", {"code": "bad(", "handles": []})),
        tool_turn(("p2", "run_python", {"code": "result = 42", "handles": [], "retry_of": "p1"})),
        text_turn("改写代码后已得出 42。"),
    ])
    assert "partial_compute_failure" not in _reason_codes([e async for e in run_py_ok.stream][-1])

    # 场景 5 & 6：spawn_agents 失败 / propose_action 失败各自映射，不进入 partial_tool_failure
    async def fail_spawn(_self, _args):
        return ToolResult(status="error", kind="control", error=_err("subagent_timeout", "子研究超时"))

    async def fail_action(_self, _args):
        return ToolResult(status="error", kind="control", error=_err("action_failed", "动作提议失败"))

    monkeypatch.setattr(ToolRegistry, "_spawn_agents", fail_spawn)
    monkeypatch.setattr(ToolRegistry, "_propose_action", fail_action)
    run_ctrl = make_pipeline([
        tool_turn(("s1", "spawn_agents", {"tasks": [{"role": "news", "task": "查新闻", "handles": []}]})),
        tool_turn(("a1", "propose_action", {"kind": "watchlist.add", "ticker": "AAPL"})),
        text_turn("子任务与操作提议均未成功。"),
    ])
    ctrl_codes = _reason_codes([e async for e in run_ctrl.stream][-1])
    assert {"subagent_execution_failed", "action_proposal_failed"}.issubset(ctrl_codes)
    assert "partial_tool_failure" not in ctrl_codes


@pytest.mark.asyncio
async def test_search_query_retry_recovers_error_on_same_ticker(make_pipeline):
    calls = 0

    def search_fn(_args):
        nonlocal calls
        calls += 1
        if calls == 1:
            return ToolResult(status="error", kind="news", error=_err("search_timeout", "超时"))
        return ToolResult(
            status="ok",
            kind="news",
            data={"items": [{"title": "新关键词命中", "url": "https://example.test/news"}]},
            sources=[{"title": "新关键词命中", "url": "https://example.test/news"}],
        )

    from backend.agent_runtime.financial_tools import financial_tools as production_financial_tools

    run_search = make_pipeline(
        [
            tool_turn(("q1", "search", {"query": "Apple Q4", "target": "AAPL", "search_task_id": "apple-q4"})),
            tool_turn(("q2", "search", {"query": "Apple earnings release", "target": "AAPL", "search_task_id": "apple-q4", "retry_of": "q1"})),
            text_turn("换关键词重试后已取得新闻。[1]"),
        ],
        tools={
            "search": ToolSpec(
                "search",
                "搜索资讯",
                production_financial_tools()["search"].parameters,
                search_fn,
                financial=True,
                enveloped=True,
            ),
        },
    )
    done = [e async for e in run_search.stream][-1]
    assert "partial_tool_failure" not in _reason_codes(done)


@pytest.mark.asyncio
async def test_real_turn_context_measurement_uses_fitted_plus_schemas_and_provider_usage(make_runtime):
    tools = {
        "get_company_news": ToolSpec(
            "get_company_news",
            "公司新闻",
            schema({"ticker": {"type": "string"}}, ["ticker"]),
            lambda _args: ToolResult(
                status="ok",
                kind="news",
                data={"headline": "AAPL 财报超预期"},
                sources=[{"title": "新闻", "url": "https://example.test/n"}],
            ),
            financial=True,
            enveloped=True,
        ),
    }

    turns = [
        tool_turn(("t1", "get_company_news", {"ticker": "AAPL"})),
        [
            {"choices": [{"delta": {"content": "结论已给出。[1]"}, "finish_reason": "stop"}],
             "usage": {"prompt_tokens": 512, "completion_tokens": 48}},
        ],
    ]
    runtime, model, _events = make_runtime(turns, tools=tools)
    model.config = replace(model.config, context_window=32768, effort="high")
    sink = EventSink(asyncio.Queue(), run_id=runtime.context.run_id, session_id=runtime.session_id)
    sink.runtime = runtime
    await runtime.run_agent()
    done = await completed_event(
        runtime,
        {"stopped": "completed"},
        sink,
        SimpleNamespace(update_session_context=lambda **_kw: None),
    )

    cu = done["metrics"]["context_usage"]
    assert cu["context_window"] == 32768
    assert cu["measurement_source"] == "provider_usage"
    assert cu["provider_prompt_tokens"] == 512
    assert cu["provider_completion_tokens"] == 48
    assert cu["estimated_input_tokens"] == cu["used_tokens"]
    assert cu["system_tokens"] > 0
    assert "api_key" not in json.dumps(done["metrics"])
    assert done["metrics"]["model"] == model.config.model
    assert done["metrics"]["effort"] == "high"


@pytest.mark.asyncio
async def test_compacted_run_context_usage_reflects_fitted_size_instead_of_precompaction_peak(
    monkeypatch, runtime_environment, tmp_path,
):
    from backend.agent_runtime import loop
    from backend.agent_runtime.context import tokens
    from backend.agent_runtime.loop import AgentRuntime

    monkeypatch.setattr(loop, "financial_tools", lambda: {})
    # 5 轮早期对话（其中前 3 个 assistant 位于 assistants[-3] 之前，会被运行内 Compactor 压缩为 research_notes）
    # 注意按 token 精确落入 (0.85 * available, available) 区间（context_window=18000）
    heavy_body = "早期详细营收归因数据 " * 140
    long_history = [
        {"role": "user", "content": "第1问"},
        {"role": "assistant", "content": "第1答：" + heavy_body},
        {"role": "user", "content": "第2问"},
        {"role": "assistant", "content": "第2答：" + heavy_body},
        {"role": "user", "content": "第3问"},
        {"role": "assistant", "content": "第3答：" + heavy_body},
        {"role": "user", "content": "第4问"},
        {"role": "assistant", "content": "第4答：简短结论"},
        {"role": "user", "content": "第5问"},
        {"role": "assistant", "content": "第5答：简短结论"},
        {"role": "user", "content": "第6问"},
        {"role": "assistant", "content": "第6答：简短结论"},
    ]
    pre_history_tokens = tokens(long_history)
    assert pre_history_tokens > 4500

    class CompactingModel:
        def __init__(self):
            self.config = ModelConfig(
                model="compact-test",
                base_url="https://model.invalid/v1",
                api_key="secret-fixture-key",
                context_window=16000,
                max_output=512,
                effort="medium",
            )
            self.seen_inputs = []

        async def stream(self, messages, tools, **_kwargs):
            self.seen_inputs.append(deepcopy(messages))
            if not tools:
                payload = {
                    "known_facts": [{"fact": "早期详细营收归因数据已归档", "source_ids": []}],
                    "unresolved_questions": [],
                    "user_requirements": [],
                }
                yield {"choices": [{"delta": {"content": json.dumps(payload, ensure_ascii=False)}, "finish_reason": "stop"}]}
            else:
                yield {
                    "choices": [{"delta": {"content": "基于压缩历史完成答复。"}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 900, "completion_tokens": 25},
                }

    ctx = RunContext.create(owner="fixture-owner", entry="chat", budget_seconds=120)
    ctx.quota_checker = lambda _owner: None
    model = CompactingModel()
    sink = EventSink(asyncio.Queue(), run_id=ctx.run_id, session_id="public:fixture-owner:compact")
    rt = AgentRuntime(
        context=ctx,
        session_id="public:fixture-owner:compact",
        query="继续追问",
        model=model,
        emit=sink.emit,
        history=long_history,
        tools={
            "get_stock_price": ToolSpec(
                "get_stock_price",
                "股价",
                schema({"ticker": {"type": "string"}}, ["ticker"]),
                lambda _a: ToolResult(status="ok", kind="quote", data={"price": 100}),
                financial=True,
                enveloped=True,
            ),
        },
    )
    rt.data.storage_dir = tmp_path
    sink.runtime = rt
    try:
        await rt.run_agent()
        done = await completed_event(
            rt,
            {"stopped": "completed"},
            sink,
            SimpleNamespace(update_session_context=lambda **_kw: None),
        )
    finally:
        await rt.close()

    cu = done["metrics"]["context_usage"]
    # 压缩前 long_history 就已超过 8000 tokens，压缩后实际送入的 history_tokens 显著下降且小于 2000
    assert cu["compacted_in_run"] is True
    assert cu["history_tokens"] < 2000
    assert cu["estimated_input_tokens"] < pre_history_tokens
    assert cu["provider_prompt_tokens"] == 900
    assert "secret-fixture-key" not in json.dumps(done)


def test_history_compaction_budget_validation_and_idempotency():
    # 1. 1M 窗口应被 160k 运行预算收紧（160000 * 0.45 = 72000）
    budget_1m = compute_effective_input_budget(
        window=1_000_000,
        max_output=32768,
        schema_tokens=2000,
        run_budget_limit=160_000,
    )
    assert budget_1m == 72000

    # 32k 小窗口以自身可用窗口为主
    budget_32k = compute_effective_input_budget(
        window=32768,
        max_output=8192,
        schema_tokens=1500,
        run_budget_limit=160_000,
    )
    assert budget_32k == 32768 - 8192 - 1500

    # 2. 校验来源与数值防编造，同时阻止伪造 source_id ("unknown-42")
    sources = [
        {
            "id": "u1",
            "role": "user",
            "content": "查 AAPL Q4 营收",
        },
        {
            "id": "a1",
            "role": "assistant",
            "run_id": "run-1",
            "content": "AAPL Q4 营收为 949 亿美元。[1]",
            "evidence_pool": [{
                "source_id": "1",
                "title": "SEC 10-K",
                "snippet": "AAPL Q4 营收为 949 亿美元",
                "ticker": "AAPL",
                "as_of": "2026-11-01",
            }],
        },
    ]
    validated = validate_compaction_summary(
        {
            "user_constraints": ["保留美元口径"],
            "confirmed_facts": [
                {
                    "fact": "AAPL Q4 营收为 949 亿美元",
                    "ticker": "AAPL",
                    "source_refs": [{"run_id": "run-1", "source_id": "1"}],
                },
                {
                    "fact": "幻觉利润 8888 亿美元",
                    "source_refs": [{"run_id": "run-1", "source_id": "unknown-42"}],
                },
            ],
            "open_questions": [],
        },
        sources,
    )
    assert len(validated["confirmed_facts"]) == 1
    assert validated["confirmed_facts"][0]["fact"] == "AAPL Q4 营收为 949 亿美元"
    assert any("8888" in q for q in validated["open_questions"])

    # 3. 无效消息与重试边界过滤（仅取重试点之前轮次）
    raw = [
        {"id": "welcome", "role": "assistant", "content": "欢迎使用"},
        {"id": "u1", "role": "user", "content": "第一问：AAPL 2026 营收是多少？"},
        {"id": "a1", "role": "assistant", "run_id": "r1", "content": "AAPL 营收 100 亿美元。" + (" 细节" * 120),
         "evidence_pool": [{"source_id": "1", "title": "10-K", "snippet": "AAPL 营收 100 亿美元"}]},
        {"id": "a1-err", "role": "assistant", "content": "失败提示", "error": "timeout", "run_status": "failed"},
        {"id": "u2", "role": "user", "content": "第二问：看毛利率"},
        {"id": "a2", "role": "assistant", "content": "毛利率 46%。"},
        {"id": "u3", "role": "user", "content": "第三问"},
        {"id": "a3", "role": "assistant", "content": "第三答"},
        {"id": "u4", "role": "user", "content": "第四问"},
        {"id": "a4", "role": "assistant", "content": "第四答"},
    ]
    assert [m["id"] for m in filter_valid_history(raw, stop_before_message_id="u2")] == ["u1", "a1"]

    # 4. 手动压缩后重复调用走 0 LLM noop
    calls = 0

    async def fake_summarizer(**_kwargs):
        nonlocal calls
        calls += 1
        return {
            "user_constraints": ["聚焦营收"],
            "confirmed_facts": [{"fact": "AAPL 营收 100 亿美元", "source_refs": [{"run_id": "r1", "source_id": "1"}]}],
            "open_questions": [],
        }

    cfg = ModelConfig(model="test-32k", base_url="https://example.test/v1", api_key="k",
                      endpoint_name="test", context_window=32768, max_output=8192)
    first = asyncio.run(compact_conversation_history(raw, model_config=cfg, summarizer=fake_summarizer))
    assert first["status"] == "compacted" and calls == 1
    assert first["target_message_id"] == "a2"

    raw_with_cp = [
        {**msg, "compaction_checkpoint": first["compaction"]} if msg["id"] == first["target_message_id"] else msg
        for msg in raw
    ]
    second = asyncio.run(compact_conversation_history(raw_with_cp, model_config=cfg, summarizer=fake_summarizer))
    assert second["status"] == "noop" and second["reason"] == "nothing_to_compact"
    assert calls == 1


@pytest.mark.asyncio
async def test_compactor_rejects_fabricated_numbers_and_unknown_source_ids(tmp_path):
    data = RunData("u", "s", "r", "核查压缩")
    data.storage_dir = tmp_path
    data.sources["1"] = {"title": "年报", "url": "https://example.test/10k"}

    def stub_model(payload: dict):
        body = json.dumps(payload, ensure_ascii=False)

        class StubModel:
            async def stream(self, *_args, **_kwargs):
                yield {"choices": [{"delta": {"content": body}, "finish_reason": "stop"}]}

        return StubModel()

    msgs = [
        {"role": "assistant", "content": "真实营收为 100 亿。[1]"},
        {"role": "assistant", "content": "当前问题"},
    ]

    # 1. 不存在的 source_id ("unknown-42") 必须被拒绝
    bad_source_compactor = Compactor(
        data,
        stub_model({
            "known_facts": [{"fact": "真实营收为 100 亿", "source_ids": ["unknown-42"]}],
            "unresolved_questions": [],
            "user_requirements": [],
        }),
        RunContext.create(owner="u", entry="chat", run_id="r1"),
    )
    await bad_source_compactor._summarize(msgs, 1, {0}, 16000, 1024)
    assert bad_source_compactor.summary is None
    assert bad_source_compactor.summary_error == "ValueError"

    # 2. 编造不存在于原文的数字 987654 必须被拒绝
    bad_number_compactor = Compactor(
        data,
        stub_model({
            "known_facts": [{"fact": "编造净利为 987654 亿", "source_ids": ["1"]}],
            "unresolved_questions": [],
            "user_requirements": [],
        }),
        RunContext.create(owner="u", entry="chat", run_id="r2"),
    )
    await bad_number_compactor._summarize(msgs, 1, {0}, 16000, 1024)
    assert bad_number_compactor.summary is None
    assert bad_number_compactor.summary_error == "ValueError"


@pytest.mark.asyncio
async def test_service_auto_compaction_emits_context_compacted_event(monkeypatch, runtime_environment):
    _ = runtime_environment
    from backend.agent_runtime import loop, service

    monkeypatch.setattr(loop, "financial_tools", lambda: {})
    history = []
    for idx in range(5):
        history.append({"id": f"u{idx}", "role": "user", "content": f"问题 {idx}：分析数字 {100 + idx}"})
        body = (" 财务分析详述内容" * 1100) if idx < 3 else " 简短阶段结论。"
        history.append({
            "id": f"a{idx}",
            "role": "assistant",
            "run_id": f"run-{idx}",
            "content": f"回答 {idx}：指标为 {100 + idx}。" + body,
        })

    class FakeTransport:
        def __init__(self, config):
            self.config = config

        async def stream(self, prompt, tools, max_tokens=None, timeout=None):
            _ = max_tokens, timeout
            if not tools:
                payload = {
                    "user_constraints": [],
                    "confirmed_facts": [{"fact": "关键指标 100 见首轮", "source_refs": []}],
                    "open_questions": [],
                }
                yield {"choices": [{"delta": {"content": json.dumps(payload, ensure_ascii=False)}, "finish_reason": "stop"}]}
            else:
                yield {"choices": [{"delta": {"content": "继续基于摘要研究完成。"}, "finish_reason": "stop"}],
                       "usage": {"prompt_tokens": 300, "completion_tokens": 20}}

    cfg = ModelConfig(model="test-small", base_url="https://example.test/v1", api_key="k",
                      endpoint_name="test", context_window=20000, max_output=512)
    monkeypatch.setattr(service, "resolve_model", lambda: cfg)
    monkeypatch.setattr(service, "ModelTransport", FakeTransport)

    async def persist(event):
        return {**event, "persistence_status": "saved"}

    deps = SimpleNamespace(
        update_session_context=lambda **_kwargs: None,
        persist_run_event=persist,
        schedule_report_index=lambda **_kwargs: None,
    )
    ctx = RunContext.create(owner="public", entry="chat", run_id="auto-compact-run")
    events = [
        event async for event in service.run_agent_pipeline(
            deps=deps,
            query="继续分析",
            thread_id="public:anonymous:auto",
            run_id=ctx.run_id,
            run_context=ctx,
            ui_context={"session_history": history},
        )
    ]
    compacted_events = [e for e in events if e.get("type") == "context.compacted"]
    assert len(compacted_events) == 1
    assert compacted_events[0]["payload"]["target_message_id"] == "a2"
    done = events[-1]
    assert done["type"] == "done"
    assert done["compaction_checkpoint"]["covered_through_message_id"] == "a2"


def test_unified_model_catalog_includes_capabilities_and_compact_scope(monkeypatch):
    monkeypatch.setattr(model_options, "stepfun_research_model", lambda: None)
    monkeypatch.setattr(model_options, "qwen_research_model", lambda: None)
    catalog = model_options.system_models()
    assert catalog
    required_keys = {
        "model_id", "provider", "icon_url", "effort_options",
        "default_effort", "context_window", "max_output", "capability_source",
    }
    for item in catalog:
        assert required_keys.issubset(set(item.keys()))
    assert legacy_model_selection.is_model_generation_path("/api/conversations/public:u:t/compact") is False
    assert model_options.is_model_generation_path("/api/conversations/public:u:t/compact") is True


def test_conversation_store_delete_message_invalidates_stale_checkpoints(monkeypatch):
    initial_messages = [
        {"id": "u1", "role": "user", "content": "第1问", "timestamp": 1},
        {"id": "a1", "role": "assistant", "content": "第1答", "timestamp": 2},
        {"id": "u2", "role": "user", "content": "第2问", "timestamp": 3},
        {
            "id": "a2",
            "role": "assistant",
            "content": "第2答",
            "timestamp": 4,
            "compaction_checkpoint": {
                "version": 1,
                "covered_through_message_id": "a2",
                "covered_message_count": 4,
                "tokens_before": 5000,
                "tokens_after": 600,
                "summary": {"user_constraints": [], "confirmed_facts": [], "open_questions": []},
            },
        },
        {"id": "u3", "role": "user", "content": "第3问", "timestamp": 5},
        {"id": "a3", "role": "assistant", "content": "第3答", "timestamp": 6},
    ]
    row_state = {
        "user_id": "alice",
        "session_id": "public:alice:t1",
        "title": "第1问",
        "messages": deepcopy(initial_messages),
        "message_count": len(initial_messages),
        "last_message_preview": "第3答",
        "pinned": False,
        "archived": False,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
        "version": 1,
    }
    canonical_rows = {m["id"]: deepcopy(m) for m in initial_messages}
    executed_sql: list[tuple[str, dict]] = []

    class FakeResult:
        def __init__(self, *, rows=None, scalar=None, rowcount=0):
            self._rows = rows or []
            self._scalar = scalar
            self.rowcount = rowcount

        def mappings(self):
            return self

        def scalars(self):
            return self

        def first(self):
            return self._rows[0] if self._rows else None

        def one(self):
            return self._rows[0]

        def all(self):
            return list(self._rows)

        def scalar_one_or_none(self):
            return self._scalar

    class FakeConn:
        def execute(self, stmt, params=None):
            sql = str(stmt)
            params = dict(params or {})
            executed_sql.append((sql, params))
            if "set_config" in sql:
                return FakeResult()
            if "FROM conversation_threads" in sql and "FOR UPDATE" in sql:
                return FakeResult(rows=[deepcopy(row_state)])
            if sql.startswith("DELETE FROM conversation_messages"):
                mid = params["mid"]
                removed = canonical_rows.pop(mid, None)
                return FakeResult(rowcount=1 if removed else 0)
            if "FROM conversation_messages" in sql and "ORDER BY created_at,message_id" in sql:
                return FakeResult(rows=[deepcopy(v) for v in canonical_rows.values()])
            if sql.startswith("UPDATE conversation_messages SET payload"):
                canonical_rows[params["message_id"]] = json.loads(params["payload"])
                return FakeResult(rowcount=1)
            if sql.startswith("UPDATE conversation_threads SET"):
                row_state["messages"] = json.loads(params["messages"])
                row_state["message_count"] = params["count"]
                row_state["version"] += 1
                return FakeResult(rows=[deepcopy(row_state)])
            raise AssertionError(f"unexpected SQL: {sql}")

    class FakeTx:
        def __enter__(self):
            return FakeConn()

        def __exit__(self, *_args):
            return False

    store = conv_module.PostgresConversationStore(engine=SimpleNamespace(begin=lambda: FakeTx()))
    # 1. 删除位于 checkpoint 边界之后的 a3：a2 上的 checkpoint 保持完好
    after_del_latest = store.delete_message("public:alice:t1", "a3", user_id="alice")
    a2_latest = next(m for m in after_del_latest["messages"] if m["id"] == "a2")
    assert "compaction_checkpoint" in a2_latest

    # 2. 删除位于 checkpoint 覆盖范围内的 u1：a2 上的 checkpoint 必须同步失效清除
    after_del_covered = store.delete_message("public:alice:t1", "u1", user_id="alice")
    assert all("compaction_checkpoint" not in m for m in after_del_covered["messages"])
    assert all("compaction_checkpoint" not in m for m in canonical_rows.values())


def test_research_run_store_checkpoint_uses_primary_key_lookup_instead_of_full_scan(monkeypatch):
    store = object.__new__(run_module.PostgresResearchRunStore)
    queries: list[str] = []
    inserted_msgs: list[dict] = []
    written_threads: list[list[dict]] = []

    class FakeMappings:
        def __init__(self, row):
            self._row = row

        def first(self):
            return self._row

    class FakeResult:
        def __init__(self, scalar=None, mapping=None):
            self._scalar = scalar
            self._mapping = mapping

        def mappings(self):
            return FakeMappings(self._mapping)

        def scalar_one_or_none(self):
            return self._scalar

    assistant_payload = {
        "id": "a-live",
        "role": "assistant",
        "content": "正在生成",
        "runtime_snapshot": {"stream_epoch": 1, "committed_seq": 3, "blocks": []},
    }
    thread_state = {
        "session_id": "public:alice:t",
        "title": "问题",
        "messages": [
            {"id": "u-prev", "role": "user", "content": "前序问题"},
            {"id": "a-prev", "role": "assistant", "content": "前序回答"},
            {"id": "u-live", "role": "user", "content": "当前问题"},
            assistant_payload,
        ],
        "version": 1,
    }

    class FakeConn:
        def execute(self, stmt, params=None):
            sql = str(stmt)
            queries.append(sql)
            _ = params
            if "set_config" in sql:
                return FakeResult()
            if "FROM research_runs" in sql:
                return FakeResult(mapping={
                    "run_id": "r-live",
                    "session_id": "public:alice:t",
                    "user_message_id": "u-live",
                    "assistant_message_id": "a-live",
                    "sequence": 2,
                    "status": "running",
                    "worker_id": run_module.WORKER_ID,
                })
            if "FROM conversation_messages" in sql:
                if "message_id=:message_id" not in sql:
                    raise AssertionError("checkpoint must use PK single-row lookup, not full-thread scan")
                return FakeResult(scalar=assistant_payload)
            raise AssertionError(f"unexpected SQL: {sql}")

    class FakeTx:
        def __enter__(self):
            return FakeConn()

        def __exit__(self, *_args):
            return False

    monkeypatch.setattr(store, "_insert_message", lambda _c, _o, _r, m, **_kw: inserted_msgs.append(deepcopy(m)))
    monkeypatch.setattr(run_module, "_locked_thread", lambda *_a, **_kw: deepcopy(thread_state))
    monkeypatch.setattr(run_module, "_write_thread", lambda _c, _o, _s, _cur, msgs: written_threads.append(msgs) or {"version": 2})
    monkeypatch.setattr(run_module, "_canonical_messages", lambda *_a: pytest.fail("checkpoint should not full-scan _canonical_messages"))
    store._engine = SimpleNamespace(begin=lambda: FakeTx())

    # 1. 更小的 seq=2 不能倒退覆盖已提交水位 seq=3
    old = store.checkpoint("r-live", {"stream_epoch": 1, "committed_seq": 2, "response": "倒退"}, user_id="alice")
    assert old["committed_seq"] == 3 and not inserted_msgs

    # 2. 更新的 seq=5 单行更新并保留线程既有消息
    updated = store.checkpoint("r-live", {"stream_epoch": 1, "committed_seq": 5, "response": "新水位", "blocks": []}, user_id="alice")
    assert updated["committed_seq"] == 5
    assert inserted_msgs[0]["content"] == "新水位"
    assert [m["id"] for m in written_threads[0]] == ["u-prev", "a-prev", "u-live", "a-live"]

    # 3. get_checkpoint 也走主键单行查询
    snap = store.get_checkpoint("r-live", user_id="alice")
    assert snap["committed_seq"] == 3


def test_turn_context_does_not_import_history_compaction():
    import ast
    from pathlib import Path

    source = Path("backend/agent_runtime/turn_context.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    imports = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            imports.append(node.module)
        elif isinstance(node, ast.Import):
            imports.extend(alias.name for alias in node.names)
    assert all("history_compaction" not in name for name in imports)


def test_p0_1_compaction_ledger_rejects_cross_source_currency_and_restores_by_fact_id():
    from backend.agent_runtime.history_compaction import build_evidence_ledger

    messages = [
        {"id": "u1", "role": "user", "content": "苹果营收是不是 777 亿？"},
        {
            "id": "a1",
            "role": "assistant",
            "run_id": "run-apple",
            "content": "苹果营收 100 亿美元。[1]",
            "evidence_pool": [{
                "source_id": "1",
                "title": "Apple 10-K",
                "snippet": "苹果营收 100 亿美元",
                "ticker": "AAPL",
                "currency": "USD",
                "period": "FY26",
            }],
        },
        {
            "id": "a2",
            "role": "assistant",
            "run_id": "run-nvda",
            "content": "英伟达毛利率 46%。[1]",
            "evidence_pool": [{"source_id": "1", "title": "NVIDIA 10-Q", "snippet": "英伟达毛利率 46%", "ticker": "NVDA"}],
        },
    ]

    validated = validate_compaction_summary(
        {
            "user_constraints": ["核实苹果营收口径"],
            "confirmed_facts": [
                {"fact": "苹果营收 46 亿港币", "source_refs": [{"run_id": "run-apple", "source_id": "1"}]},
                {"fact": "苹果营收 777 亿", "source_refs": []},
                {"fact": "苹果已破产", "source_refs": [{"run_id": "run-apple", "source_id": "999"}]},
            ],
            "open_questions": [],
        },
        messages,
    )
    assert validated["confirmed_facts"] == []
    assert any("46 亿港币" in q for q in validated["open_questions"])
    assert any("777 亿" in q for q in validated["open_questions"])
    assert any("苹果已破产" in q for q in validated["open_questions"])

    # 模型仅通过 fact_id + run_id + source_id 勾选时，后端自动从证据账本还原真实事实与口径；若携带矛盾数字则降级。
    ledger = build_evidence_ledger(messages)
    apple_entry = ledger["by_ref"][("run-apple", "1")][0]
    restored = validate_compaction_summary(
        {
            "user_constraints": [],
            "confirmed_facts": [
                {
                    "fact_id": apple_entry["fact_id"],
                    "run_id": "run-apple",
                    "source_id": "1",
                },
                {
                    "fact_id": apple_entry["fact_id"],
                    "run_id": "run-apple",
                    "source_id": "1",
                    "fact": "模型试图篡改为 46 亿港币",
                },
            ],
            "open_questions": [],
        },
        messages,
    )
    assert len(restored["confirmed_facts"]) == 1
    assert restored["confirmed_facts"][0]["fact"] == "苹果营收 100 亿美元"
    assert restored["confirmed_facts"][0]["currency"] == "USD"
    assert restored["confirmed_facts"][0]["ticker"] == "AAPL"
    assert any("46 亿港币" in q for q in restored["open_questions"])


@pytest.mark.asyncio
async def test_p0_1_compactor_preserves_percent_and_isolates_sources(tmp_path):
    data = RunData("u", "s", "r", "核查运行内摘要")
    data.storage_dir = tmp_path
    data.sources["1"] = {"title": "Apple 10-K", "url": "https://example.test/aapl", "currency": "USD"}
    data.sources["2"] = {"title": "NVDA 10-Q", "url": "https://example.test/nvda"}

    def stub_model(payload: dict):
        body = json.dumps(payload, ensure_ascii=False)

        class StubModel:
            async def stream(self, *_args, **_kwargs):
                yield {"choices": [{"delta": {"content": body}, "finish_reason": "stop"}]}

        return StubModel()

    msgs = [
        {"role": "user", "content": "苹果营收是不是 777 亿？"},
        {"role": "assistant", "content": "苹果营收 100 亿美元。[1]"},
        {"role": "assistant", "content": "英伟达毛利率 46%。[2]"},
        {"role": "assistant", "content": "近期轮次"},
    ]

    for bad_fact in (
        {"fact": "苹果营收 46 亿港币", "source_ids": ["1"]},
        {"fact": "苹果营收 777 亿", "source_ids": []},
        {"fact": "苹果毛利率 46", "source_ids": ["2"]},
    ):
        comp = Compactor(
            data,
            stub_model({"known_facts": [bad_fact], "unresolved_questions": [], "user_requirements": []}),
            RunContext.create(owner="u", entry="chat", run_id="r-p01"),
        )
        await comp._summarize(msgs, 3, {1, 2}, 16000, 1024)
        assert comp.summary is not None
        assert comp.summary["known_facts"] == []
        assert bad_fact["fact"] in comp.summary["unresolved_questions"]


@pytest.mark.asyncio
async def test_p0_2_chunked_compaction_fits_window_records_usage_and_safe_fallback(runtime_environment):
    from backend.agent_runtime.context import tokens
    from backend.agent_runtime.history_compaction import make_compaction_model

    long_history = []
    for i in range(12):
        long_history.append({"id": f"u{i}", "role": "user", "content": f"第{i}轮问题：分析营收与利润 " + ("细节提问 " * 400)})
        long_history.append({
            "id": f"a{i}",
            "role": "assistant",
            "run_id": f"run-{i}",
            "content": f"第{i}轮回答：营收 {100 + i} 亿美元。[1] " + ("财务归因详述 " * 550),
            "evidence_pool": [{"source_id": "1", "title": f"10-K #{i}", "currency": "USD"}],
        })

    cfg = ModelConfig(
        model="test-32k-chunk",
        base_url="https://example.test/v1",
        api_key="k",
        endpoint_name="test",
        context_window=32768,
        max_output=2048,
    )
    recorded_prompts: list[int] = []

    class ChunkAwareTransport:
        def __init__(self, config):
            self.config = config

        async def stream(self, prompt, tools, max_tokens=None, timeout=None):
            _ = tools, timeout
            prompt_toks = tokens(prompt)
            recorded_prompts.append(prompt_toks + int(max_tokens or 0))
            assert prompt_toks + int(max_tokens or 0) <= cfg.context_window
            payload = {
                "user_constraints": ["保留美元口径"],
                "confirmed_facts": [],
                "open_questions": ["待继续跟踪季度环比"],
            }
            yield {
                "choices": [{"delta": {"content": json.dumps(payload, ensure_ascii=False)}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": prompt_toks, "completion_tokens": 64},
            }

    ctx = RunContext.create(owner="chunk-owner", entry="chat", run_id="chunk-run")
    ctx.quota_checker = lambda _owner: None
    comp_model = make_compaction_model(cfg, ctx, budget_limit=160000, transport_cls=ChunkAwareTransport)
    result = await compact_conversation_history(
        long_history,
        model_config=cfg,
        trigger="manual",
        run_budget_limit=160000,
        budgeted_model=comp_model,
        run_context=ctx,
    )
    assert result["status"] == "compacted"
    assert result["compaction"]["chunks_processed"] >= 2
    assert len(recorded_prompts) == result["compaction"]["chunks_processed"]
    assert ctx.usage.call_count == result["compaction"]["chunks_processed"]
    assert ctx.usage.prompt_tokens > 0
    assert result["tokens_after"] < cfg.context_window - cfg.max_output

    # 锚点缺失（仅有用户消息）时 0 次模型调用
    no_anchor_calls = 0

    async def should_not_run(**_kwargs):
        nonlocal no_anchor_calls
        no_anchor_calls += 1
        return {"user_constraints": [], "confirmed_facts": [], "open_questions": []}

    only_users = [{"role": "user", "content": f"纯提问 {i} " * 20} for i in range(4)]
    no_anchor = await compact_conversation_history(only_users, model_config=cfg, summarizer=should_not_run)
    assert no_anchor["status"] == "noop" and no_anchor["reason"] == "missing_target_message"
    assert no_anchor_calls == 0

    # 自动压缩失败时返回明确原因，且投影必须能放进硬窗口上限
    async def failing_summarizer(**_kwargs):
        raise RuntimeError("upstream_unavailable")

    prep = await prepare_history_for_run(
        long_history,
        model_config=cfg,
        run_budget_limit=160000,
        schema_tokens=1500,
        system_prompt_tokens=1000,
        current_input_tokens=500,
        summarizer=failing_summarizer,
    )
    assert prep["compacted"] is False
    assert prep["fallback_reason"] == "runtime_internal_error"
    assert prep["truncated_for_window"] is True
    assert prep["history_tokens"] <= 32768 - 2048 - 1500 - 1000 - 500 - 512


def test_p0_3_merge_messages_tombstone_and_router_consistency():
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient
    from backend.api.conversation_router import ConversationRouterDeps, create_conversation_router

    u1 = {"id": "u1", "role": "user", "content": "问题"}
    a1 = {"id": "a1", "role": "assistant", "content": "旧回答", "reply_to": "u1", "run_sequence": 1}
    a2 = {"id": "a2", "role": "assistant", "content": "新回答", "reply_to": "u1", "run_sequence": 2}
    a2_tombstone = {"id": "a2", "role": "assistant", "reply_to": "u1", "run_sequence": 2, "deleted": True}

    # 1. 正常显示最新版
    assert [m["id"] for m in conv_module._merge_messages([u1, a1], [], [u1, a1, a2])] == ["u1", "a2"]
    # 2. 删除最新版不复活旧版
    assert [m["id"] for m in conv_module._merge_messages([u1], [], [u1, a1, a2_tombstone])] == ["u1"]
    # 3. 删除后收到迟到旧快照不复活已删回答
    assert [m["id"] for m in conv_module._merge_messages([u1], [u1, a1, a2], [u1, a2_tombstone])] == ["u1"]
    # 4. 旧运行迟到 checkpoint 不产生重复回答
    assert [m["id"] for m in conv_module._merge_messages([u1, a2], [], [a1])] == ["u1", "a2"]

    # 路由级校验：不存在的消息返回 deleted: False；压缩保存返回 None 返回 HTTP 409
    app = FastAPI()

    @app.middleware("http")
    async def auth(request: Request, call_next):
        request.state.user_id = "alice"
        return await call_next(request)

    app.include_router(
        create_conversation_router(
            ConversationRouterDeps(
                resolve_thread_id=lambda sid: sid or "public:alice:default",
                get_session_context=lambda _sid: None,
                list_session_contexts=lambda: [],
                clear_session_context=lambda _sid, _uid: {},
                get_conversation_record=lambda sid, _uid: {
                    "session_id": sid,
                    "version": 3,
                    "messages": [
                        {"id": "u1", "role": "user", "content": "问题1 " * 80},
                        {"id": "a1", "role": "assistant", "content": "回答1 " * 80},
                        {"id": "u2", "role": "user", "content": "问题2"},
                        {"id": "a2", "role": "assistant", "content": "回答2"},
                        {"id": "u3", "role": "user", "content": "问题3"},
                        {"id": "a3", "role": "assistant", "content": "回答3"},
                    ],
                },
                delete_conversation_message=lambda _sid, _mid, _uid, **_kw: None,
                save_compaction_checkpoint=lambda *_a, **_kw: None,
            )
        )
    )
    client = TestClient(app)
    del_res = client.delete("/api/conversations/public:alice:t/messages/missing-id")
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] is False

    import backend.agent_runtime.history_compaction as hc
    orig_compact = hc.compact_conversation_history
    orig_resolve = __import__("backend.agent_runtime.config", fromlist=["resolve_model"]).resolve_model
    cfg = ModelConfig(model="m", base_url="https://example.test/v1", api_key="k", context_window=32768, max_output=2048)

    async def fake_compact(*_a, **_kw):
        return {
            "status": "compacted",
            "target_message_id": "a1",
            "covered_message_ids": ["u1", "a1"],
            "compaction": {"version": 1, "covered_through_message_id": "a1", "summary": {"user_constraints": [], "confirmed_facts": [], "open_questions": []}},
        }

    mp = pytest.MonkeyPatch()
    mp.setattr(hc, "compact_conversation_history", fake_compact)
    mp.setattr("backend.agent_runtime.config.resolve_model", lambda: cfg)
    try:
        compact_res = client.post("/api/conversations/public:alice:t/compact", json={})
        assert compact_res.status_code == 409
        assert compact_res.json()["detail"]["code"] == "compaction_save_failed"
    finally:
        mp.undo()


def test_p0_4_retry_early_turn_isolates_history_and_auto_restore_runs(monkeypatch):
    from collections import OrderedDict
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient
    from backend.agent_runtime import service
    from backend.api import execution_router, session_context
    from backend.api.stream_replay import ReplayBuffer
    from backend.services import conversation_store as conv_store_mod

    captured_calls: list[dict] = []

    async def fake_preflight(_ctx):
        return None

    async def fake_pipeline(**kwargs):
        captured_calls.append(kwargs)
        base = {"schema_version": "2", "run_id": kwargs["run_id"], "session_id": kwargs["thread_id"]}
        yield {**base, "seq": kwargs["initial_seq"] + 1, "type": "done", "response": "ok", "run_status": "completed", "success": True}

    thread_messages = [
        {"id": "u1", "role": "user", "content": "苹果财报"},
        {"id": "a1", "role": "assistant", "run_id": "run-1", "content": "苹果回答", "run_status": "completed"},
        {"id": "u2", "role": "user", "content": "英伟达毛利率"},
        {"id": "a2", "role": "assistant", "run_id": "run-2", "content": "英伟达回答", "run_status": "completed"},
        {"id": "u3", "role": "user", "content": "特斯拉估值"},
        {"id": "a3", "role": "assistant", "run_id": "run-3", "content": "特斯拉回答", "run_status": "completed"},
    ]

    class StubRunStore:
        def get(self, *_a, **_kw):
            return None

        def begin(self, **kwargs):
            return {
                "run_id": kwargs["run_id"],
                "session_id": kwargs["session_id"],
                "user_message_id": kwargs["user_message_id"],
                "assistant_message_id": kwargs["assistant_message_id"],
            }, True

        def recent_run_ids(self, *_a, **_kw):
            return ["run-3", "run-2", "run-1"]

        def checkpoint(self, *_a, **_kw):
            return {}

        def finish(self, _rid, event, **_kw):
            return {**event, "persistence_status": "saved"}

        def heartbeat(self, *_a, **_kw):
            return True

    monkeypatch.setattr(service, "cached_model_capability", lambda: {"tool_calling": True})
    monkeypatch.setattr(service, "preflight", fake_preflight)
    monkeypatch.setattr(service, "run_agent_pipeline", fake_pipeline)
    monkeypatch.setattr(execution_router, "_store_for_user", lambda _owner: StubRunStore())
    monkeypatch.setattr(execution_router, "_enforce_user_quota", lambda req: req.state.user_id)
    monkeypatch.setattr(execution_router, "replay_buffer", ReplayBuffer())
    monkeypatch.setattr(execution_router, "_RUN_OWNERS", OrderedDict())
    monkeypatch.setattr(execution_router, "_STREAM_TASKS_BY_RUN", {})
    monkeypatch.setattr(conv_store_mod, "get_conversation_store", lambda: SimpleNamespace(
        get=lambda _sid, **_kw: {"session_id": _sid, "version": 4, "messages": deepcopy(thread_messages)}
    ))

    app = FastAPI()

    @app.middleware("http")
    async def owner(request: Request, call_next):
        request.state.user_id = "alice"
        return await call_next(request)

    app.include_router(execution_router.create_execution_router(execution_router.ExecutionRouterDeps(
        resolve_thread_id=session_context._resolve_thread_id,
        update_session_context=lambda **_kw: None,
    )))

    with TestClient(app) as client:
        # 重试第一轮：文本历史和自动恢复都必须为空，不能带入 run-2/run-3
        r1 = client.post("/api/execute", json={
            "query": "苹果财报",
            "session_id": "public:alice:thread",
            "run_id": "retry-1",
            "client_user_message_id": "u1",
            "client_assistant_message_id": "a1-retry",
        })
        assert r1.status_code == 200
        ui1 = captured_calls[-1]["ui_context"]
        assert ui1["authoritative_history"] == []
        assert ui1["auto_restore_run_ids"] == []

        # 重试第二轮：只恢复第一轮，不恢复 run-2/run-3
        r2 = client.post("/api/execute", json={
            "query": "英伟达毛利率",
            "session_id": "public:alice:thread",
            "run_id": "retry-2",
            "client_user_message_id": "u2",
            "client_assistant_message_id": "a2-retry",
        })
        assert r2.status_code == 200
        ui2 = captured_calls[-1]["ui_context"]
        assert [m["id"] for m in ui2["authoritative_history"]] == ["u1", "a1"]
        assert ui2["auto_restore_run_ids"] == ["run-1"]


def test_p0_5_legacy_history_without_id_preserves_request_fingerprint(monkeypatch):
    from collections import OrderedDict
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient
    from backend.api import execution_router, session_context
    from backend.api.stream_replay import ReplayBuffer

    legacy_fp = run_module.request_fingerprint({
        "query": "分析 AAPL",
        "session_id": "public:alice:legacy-fp",
        "output_mode": None,
        "strict_selection": None,
        "tickers": None,
        "analysis_depth": None,
        "source": None,
        "context": None,
        "history": [{"role": "user", "content": "历史消息无id"}],
        "resume_from_run_id": None,
        "image_hashes": [],
        "model": None,
    })

    class LegacyReplayStore:
        def get(self, rid, **_kw):
            return {
                "run_id": rid,
                "session_id": "public:alice:legacy-fp",
                "request_fingerprint": legacy_fp,
                "user_message_id": "u1",
                "assistant_message_id": "a1",
                "status": "completed",
                "final_payload": {"type": "done", "response": "已完成"},
            }

    monkeypatch.setattr(execution_router, "_store_for_user", lambda _owner: LegacyReplayStore())
    monkeypatch.setattr(execution_router, "replay_buffer", ReplayBuffer())
    monkeypatch.setattr(execution_router, "_RUN_OWNERS", OrderedDict())
    monkeypatch.setattr("backend.services.model_selection.current_model", lambda: None)

    app = FastAPI()

    @app.middleware("http")
    async def owner(request: Request, call_next):
        request.state.user_id = "alice"
        return await call_next(request)

    app.include_router(execution_router.create_execution_router(execution_router.ExecutionRouterDeps(
        resolve_thread_id=session_context._resolve_thread_id,
        update_session_context=lambda **_kw: None,
    )))

    with TestClient(app) as client:
        res = client.post("/api/execute", json={
            "query": "分析 AAPL",
            "session_id": "public:alice:legacy-fp",
            "run_id": "legacy-run-1",
            "history": [{"role": "user", "content": "历史消息无id"}],
        })
        assert res.status_code == 200


@pytest.mark.asyncio
async def test_p1_2_compact_focus_idempotency_and_no_bloat():
    cfg = ModelConfig(model="test-32k", base_url="https://example.test/v1", api_key="k", context_window=32768, max_output=2048)

    # 1. 带 focus 压缩后若反而变大，拒绝保存并返回 noop
    short_raw = [
        {"id": "u1", "role": "user", "content": "AAPL 营收"},
        {"id": "a1", "role": "assistant", "run_id": "r1", "content": "100 亿美元。[1]",
         "evidence_pool": [{"source_id": "1", "title": "10-K"}]},
        {"id": "u2", "role": "user", "content": "第二问"},
        {"id": "a2", "role": "assistant", "content": "第二答"},
        {"id": "u3", "role": "user", "content": "第三问"},
        {"id": "a3", "role": "assistant", "content": "第三答"},
    ]

    async def verbose_summarizer(**_kwargs):
        return {
            "user_constraints": ["请详细保留营收与全部相关财务背景约束说明不要遗漏"],
            "confirmed_facts": [],
            "open_questions": ["待核实：需要继续跟进很多尚未提出的问题一与问题二与问题三"],
        }

    bloated = await compact_conversation_history(short_raw, model_config=cfg, focus="营收", summarizer=verbose_summarizer)
    assert bloated["status"] == "noop"
    assert bloated["reason"] == "compaction_did_not_reduce_context"
    assert bloated["tokens_after"] == bloated["tokens_before"]

    # 2. 长历史同 focus 连续两次 /compact 营收：第二次 0 次模型调用返回 noop
    long_raw = [
        {"id": "u1", "role": "user", "content": "第一问：AAPL 营收是多少？"},
        {"id": "a1", "role": "assistant", "run_id": "r1", "content": "AAPL 营收 100 亿美元。" + (" 财务分析细节" * 180),
         "evidence_pool": [{"source_id": "1", "title": "10-K", "snippet": "AAPL 营收 100 亿美元"}]},
        {"id": "u2", "role": "user", "content": "第二问"},
        {"id": "a2", "role": "assistant", "content": "第二答"},
        {"id": "u3", "role": "user", "content": "第三问"},
        {"id": "a3", "role": "assistant", "content": "第三答"},
    ]
    calls = 0

    async def concise_summarizer(**_kwargs):
        nonlocal calls
        calls += 1
        return {
            "user_constraints": ["聚焦营收"],
            "confirmed_facts": [{"fact": "AAPL 营收 100 亿美元", "source_refs": [{"run_id": "r1", "source_id": "1"}]}],
            "open_questions": [],
        }

    first = await compact_conversation_history(long_raw, model_config=cfg, focus="营收", summarizer=concise_summarizer)
    assert first["status"] == "compacted" and calls == 1
    with_cp = [
        {**m, "compaction_checkpoint": first["compaction"]} if m["id"] == first["target_message_id"] else m
        for m in long_raw
    ]
    second = await compact_conversation_history(with_cp, model_config=cfg, focus="营收", summarizer=concise_summarizer)
    assert second["status"] == "noop" and second["reason"] == "already_compacted_same_focus"
    assert calls == 1


@pytest.mark.asyncio
async def test_p1_3_search_without_ticker_does_not_mask_other_query_and_supports_retry_of(make_pipeline):
    def prod_search(args):
        q = str(args.get("query") or "")
        if "NVDA" in q:
            return ToolResult(status="error", kind="document", error=_err("search_timeout", "NVDA 超时"))
        return ToolResult(status="ok", kind="document", data={"items": [{"title": "AAPL", "url": "https://example.test/aapl"}]},
                          sources=[{"title": "AAPL", "url": "https://example.test/aapl"}])

    search_spec = ToolSpec(
        "search",
        "搜索",
        schema({"query": {"type": "string"}, "retry_of": {"type": "string"}}, ["query"]),
        prod_search,
        financial=True,
        enveloped=True,
    )

    # 1. NVDA 搜索失败后 AAPL 搜索成功：绝不互相抵消
    run_diff = make_pipeline(
        [
            tool_turn(("s_nvda", "search", {"query": "NVDA 财报"})),
            tool_turn(("s_aapl", "search", {"query": "AAPL 财报"})),
            text_turn("AAPL 已查到，NVDA 失败。[1]"),
        ],
        tools={"search": search_spec},
    )
    done_diff = [e async for e in run_diff.stream][-1]
    assert "partial_tool_failure" in _reason_codes(done_diff)

    # 2. 同轮并行调用同 query 互不视为重试
    same_turn_calls = 0

    def flaky_parallel(_args):
        nonlocal same_turn_calls
        same_turn_calls += 1
        if same_turn_calls == 1:
            return ToolResult(status="error", kind="document", error=_err("search_timeout", "超时"))
        return ToolResult(status="ok", kind="document", data={"items": []}, sources=[{"title": "命中", "url": "https://example.test/h"}])

    run_parallel = make_pipeline(
        [
            tool_turn(("p1", "search", {"query": "NVDA 营收"}), ("p2", "search", {"query": "NVDA 营收"})),
            text_turn("部分并发命中。[1]"),
        ],
        tools={"search": ToolSpec("search", "搜索", schema({"query": {"type": "string"}, "retry_of": {"type": "string"}}, ["query"]), flaky_parallel, financial=True, enveloped=True)},
    )
    done_parallel = [e async for e in run_parallel.stream][-1]
    assert "partial_tool_failure" in _reason_codes(done_parallel)

    # 3. 下一轮显式通过 retry_of 换关键词重试成功 -> 恢复失败
    retry_calls = 0

    def retry_by_id(args):
        nonlocal retry_calls
        retry_calls += 1
        assert "retry_of" not in args or args["retry_of"] == "s_err"
        if retry_calls == 1:
            return ToolResult(status="error", kind="document", error=_err("search_timeout", "超时"))
        return ToolResult(status="ok", kind="document", data={"items": []}, sources=[{"title": "NVDA 重试命中", "url": "https://example.test/nvda"}])

    from backend.agent_runtime.financial_tools import financial_tools as production_financial_tools

    run_retry = make_pipeline(
        [
            tool_turn(("s_err", "search", {"query": "NVDA Q4", "search_task_id": "nv-q4"})),
            tool_turn(("s_ok", "search", {"query": "NVIDIA Q4 earnings", "search_task_id": "nv-q4", "retry_of": "s_err"})),
            text_turn("重试后已取得 NVDA 资料。[1]"),
        ],
        tools={"search": ToolSpec("search", "搜索", production_financial_tools()["search"].parameters, retry_by_id, financial=True, enveloped=True)},
    )
    done_retry = [e async for e in run_retry.stream][-1]
    assert "partial_tool_failure" not in _reason_codes(done_retry)


def test_p1_4_model_id_not_overwritten_and_effort_observation_updates_catalog(monkeypatch):
    monkeypatch.setenv("FINSIGHT_AGENT_STEPFUN_API_KEY", "step-key-fixture")
    monkeypatch.setenv("FINSIGHT_AGENT_QWEN_API_KEY", "qwen-key-fixture")
    model_options.clear_effort_observations()
    try:
        catalog = model_options.system_models()
        step_item = next(item for item in catalog if item["id"] == model_options.STEP_API_MODEL_ID)
        qwen_item = next(item for item in catalog if item["id"] == model_options.QWEN_API_MODEL_ID)
        assert step_item["model_id"] == model_options.STEP_API_MODEL_ID
        assert qwen_item["model_id"] == model_options.QWEN_API_MODEL_ID

        model_options.record_effort_observation(
            "qwen3.8-flash", "https://api.kunyou.asia/v1", "xhigh", supported=False, reason="http_400"
        )
        model_options.record_effort_observation(
            "qwen3.8-flash", "https://api.kunyou.asia/v1", "high", supported=True
        )
        updated_caps = model_options.model_capabilities("qwen3.8-flash", "https://api.kunyou.asia/v1")
        assert "xhigh" not in updated_caps["effort_options"]
        assert "high" in updated_caps["effort_options"]
        assert updated_caps["default_effort"] != "xhigh"
        assert updated_caps["capability_source"] == "partial_runtime_verified"
        assert updated_caps["effort_statuses"]["high"]["status"] == "verified"
        assert updated_caps["effort_statuses"]["xhigh"]["status"] == "rejected"
        assert updated_caps["effort_statuses"]["medium"]["status"] == "configured"
        assert updated_caps["capability_verified_at"] is not None
    finally:
        model_options.clear_effort_observations()


def test_p0_3_save_compaction_checkpoint_enforces_version_and_coverage():
    initial_messages = [
        {"id": "u1", "role": "user", "content": "第1问", "timestamp": 1},
        {"id": "a1", "role": "assistant", "content": "第1答", "timestamp": 2},
    ]
    row_state = {
        "user_id": "alice",
        "session_id": "public:alice:t1",
        "title": "第1问",
        "messages": deepcopy(initial_messages),
        "message_count": len(initial_messages),
        "last_message_preview": "第1答",
        "pinned": False,
        "archived": False,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
        "version": 4,
    }
    canonical_rows = {m["id"]: deepcopy(m) for m in initial_messages}

    class FakeResult:
        def __init__(self, *, rows=None, rowcount=0):
            self._rows = rows or []
            self.rowcount = rowcount

        def mappings(self):
            return self

        def scalars(self):
            return self

        def first(self):
            return self._rows[0] if self._rows else None

        def one(self):
            return self._rows[0]

        def all(self):
            return list(self._rows)

    class FakeConn:
        def execute(self, stmt, params=None):
            sql = str(stmt)
            params = dict(params or {})
            if "set_config" in sql:
                return FakeResult()
            if "FROM conversation_threads" in sql and "FOR UPDATE" in sql:
                return FakeResult(rows=[deepcopy(row_state)])
            if "FROM conversation_messages" in sql and "ORDER BY created_at,message_id" in sql:
                return FakeResult(rows=[deepcopy(v) for v in canonical_rows.values()])
            if sql.startswith("UPDATE conversation_messages SET payload"):
                key = params.get("mid") or params.get("message_id")
                canonical_rows[key] = json.loads(params["payload"])
                return FakeResult(rowcount=1)
            if sql.startswith("UPDATE conversation_threads SET"):
                row_state["messages"] = json.loads(params["messages"])
                row_state["message_count"] = params["count"]
                row_state["version"] += 1
                return FakeResult(rows=[deepcopy(row_state)])
            raise AssertionError(f"unexpected SQL: {sql}")

    class FakeTx:
        def __enter__(self):
            return FakeConn()

        def __exit__(self, *_args):
            return False

    store = conv_module.PostgresConversationStore(engine=SimpleNamespace(begin=lambda: FakeTx()))
    checkpoint = {
        "version": 1,
        "covered_through_message_id": "a1",
        "covered_message_count": 2,
        "tokens_before": 1200,
        "tokens_after": 220,
        "summary": {"user_constraints": [], "confirmed_facts": [], "open_questions": []},
    }

    with pytest.raises(conv_module.ConversationVersionConflict):
        store.save_compaction_checkpoint(
            "public:alice:t1", "a1", checkpoint, user_id="alice",
            expected_version=3, expected_covered_ids=["u1", "a1"],
        )

    with pytest.raises(conv_module.ConversationVersionConflict):
        store.save_compaction_checkpoint(
            "public:alice:t1", "a1", checkpoint, user_id="alice",
            expected_version=4, expected_covered_ids=["u1"],
        )

    saved = store.save_compaction_checkpoint(
        "public:alice:t1", "a1", checkpoint, user_id="alice",
        expected_version=4, expected_covered_ids=["u1", "a1"],
    )
    assert saved is not None
    assert saved["version"] == 5
    assert next(m for m in saved["messages"] if m["id"] == "a1")["compaction_checkpoint"] == checkpoint


@pytest.mark.asyncio
async def test_p1_4_model_transport_records_effort_observations():
    import httpx
    from backend.agent_runtime.model import ModelProtocolError, ModelTransport

    model_options.clear_effort_observations()
    try:
        def reject_handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                400,
                json={"error": {"message": "Unsupported parameter: reasoning_effort='xhigh'"}},
            )

        cfg = ModelConfig(
            model="qwen3.8-flash",
            base_url="https://api.kunyou.asia/v1",
            api_key="fixture-key",
            effort="xhigh",
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(reject_handler)) as reject_client:
            transport = ModelTransport(cfg, client=reject_client)
            with pytest.raises(ModelProtocolError) as exc_info:
                async for _chunk in transport.stream([{"role": "user", "content": "hi"}], []):
                    pass
            assert exc_info.value.code == "model_http_400"

        caps_after_reject = model_options.model_capabilities("qwen3.8-flash", "https://api.kunyou.asia/v1")
        assert "xhigh" not in caps_after_reject["effort_options"]
        assert caps_after_reject["capability_verified_at"] is not None

        def accept_handler(_request: httpx.Request) -> httpx.Response:
            body = b'data: {"choices": [{"delta": {"content": "ok"}, "finish_reason": "stop"}]}\n\ndata: [DONE]\n\n'
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)

        async with httpx.AsyncClient(transport=httpx.MockTransport(accept_handler)) as ok_client:
            ok_transport = ModelTransport(cfg, client=ok_client)
            chunks = [chunk async for chunk in ok_transport.stream([{"role": "user", "content": "hi"}], [])]
        assert len(chunks) == 1
        caps_after_ok = model_options.model_capabilities("qwen3.8-flash", "https://api.kunyou.asia/v1")
        assert "xhigh" in caps_after_ok["effort_options"]
        assert caps_after_ok["capability_source"] == "partial_runtime_verified"
        assert caps_after_ok["effort_statuses"]["xhigh"]["status"] == "verified"
        assert caps_after_ok["capability_verified_at"] is not None
    finally:
        model_options.clear_effort_observations()


@pytest.mark.asyncio
async def test_p0_1_auto_compaction_reserves_main_budget_and_chunks_100_sources_within_32k_window(
    monkeypatch, runtime_environment, tmp_path
):
    from backend.agent_runtime import loop, service
    from backend.agent_runtime.context import tokens
    from backend.agent_runtime.history_compaction import make_compaction_model

    _ = runtime_environment
    monkeypatch.setattr(loop, "financial_tools", lambda: {})
    cfg_1m = ModelConfig(
        model="qwen3.8-flash",
        base_url="https://example.test/v1",
        api_key="k",
        endpoint_name="test",
        context_window=1_000_000,
        max_output=16384,
    )

    def make_turns(n_turns: int) -> list[dict]:
        msgs = []
        for i in range(n_turns):
            msgs.append({"id": f"u{i}", "role": "user", "content": f"第{i}轮问题：分析公司业绩 " + ("详细背景提问 " * 140)})
            msgs.append({
                "id": f"a{i}",
                "role": "assistant",
                "run_id": f"r-{i}",
                "content": f"第{i}轮回答：苹果营收 {100 + i} 亿美元。" + (" 财务拆解说明 " * 520),
                "evidence_pool": [{"source_id": "1", "title": "10-K", "snippet": f"苹果营收 {100 + i} 亿美元"}],
            })
        return msgs

    async def persist(event):
        return {**event, "persistence_status": "saved"}

    deps = SimpleNamespace(
        update_session_context=lambda **_kwargs: None,
        persist_run_event=persist,
        schedule_report_index=lambda **_kwargs: None,
    )

    for turn_count, expect_compacted in ((18, True), (34, False), (36, False)):
        summary_calls = 0
        answer_calls = 0

        class PipelineTransport:
            def __init__(self, config):
                self.config = config

            async def stream(self, prompt, tools, max_tokens=None, timeout=None):
                nonlocal summary_calls, answer_calls
                _ = max_tokens, timeout
                ptoks = tokens(prompt)
                if not tools and "confirmed_facts" in json.dumps(prompt, ensure_ascii=False):
                    summary_calls += 1
                    payload = {"user_constraints": [], "confirmed_facts": [], "open_questions": []}
                    yield {
                        "choices": [{"delta": {"content": json.dumps(payload, ensure_ascii=False)}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": ptoks, "completion_tokens": 64},
                    }
                else:
                    answer_calls += 1
                    yield {
                        "choices": [{"delta": {"content": f"已完成 {turn_count} 轮研究回答。"}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": ptoks, "completion_tokens": 120},
                    }

        monkeypatch.setattr(service, "resolve_model", lambda: cfg_1m)
        monkeypatch.setattr(service, "ModelTransport", PipelineTransport)
        ctx = RunContext.create(owner="public", entry="chat", run_id=f"p01-run-{turn_count}")
        events = [
            event async for event in service.run_agent_pipeline(
                deps=deps,
                query="综合结论是什么",
                thread_id=f"public:anonymous:p01-{turn_count}",
                run_id=ctx.run_id,
                run_context=ctx,
                ui_context={"session_history": make_turns(turn_count)},
            )
        ]
        done = events[-1]
        assert done["type"] == "done"
        assert done["run_status"] == "completed"
        assert done["answer_status"] == "answered"
        assert answer_calls >= 1
        if expect_compacted:
            assert summary_calls >= 1
            assert any(e.get("type") == "context.compacted" for e in events)
        else:
            assert summary_calls == 0
            assert any(
                e.get("type") == "activity.updated"
                and (e.get("payload") or {}).get("truncated_for_window") is True
                for e in events
            )
            assert done["metrics"]["context_usage"]["truncated_for_window"] is True

    # 单条消息包含 100 条来源时，32K 窗口必须切分来源批次并确保每次请求不超窗
    cfg_32k = ModelConfig(
        model="test-32k-100src",
        base_url="https://example.test/v1",
        api_key="k",
        endpoint_name="test",
        context_window=32768,
        max_output=2048,
    )
    heavy_pool = [
        {
            "source_id": str(i),
            "title": f"研报来源 #{i} " + ("标题扩展 " * 15),
            "snippet": f"公司{i} 营收 {100 + i} 亿美元；毛利率 {40 + (i % 20)}%；" + ("财务明细 " * 30),
            "ticker": f"T{i}",
            "as_of": "2026-11-01",
        }
        for i in range(1, 101)
    ]
    raw_100_sources = [
        {"id": "u1", "role": "user", "content": "第1问"},
        {"id": "a1", "role": "assistant", "run_id": "r100", "content": "第1答：" + ("详情 " * 300), "evidence_pool": heavy_pool},
        {"id": "u2", "role": "user", "content": "第2问"},
        {"id": "a2", "role": "assistant", "content": "第2答"},
        {"id": "u3", "role": "user", "content": "第3问"},
        {"id": "a3", "role": "assistant", "content": "第3答"},
    ]
    seen_totals: list[int] = []

    class SourcesChunkTransport:
        def __init__(self, config):
            self.config = config

        async def stream(self, prompt, _tools, max_tokens=None, timeout=None):
            _ = timeout
            ptok = tokens(prompt)
            seen_totals.append(ptok + int(max_tokens or 0))
            assert ptok + int(max_tokens or 0) <= cfg_32k.context_window
            payload = {"user_constraints": [], "confirmed_facts": [], "open_questions": []}
            yield {
                "choices": [{"delta": {"content": json.dumps(payload, ensure_ascii=False)}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": ptok, "completion_tokens": 40},
            }

    ctx_100 = RunContext.create(owner="public", entry="chat", run_id="run-100src")
    comp_model = make_compaction_model(cfg_32k, ctx_100, budget_limit=160000, transport_cls=SourcesChunkTransport)
    comp_100 = await compact_conversation_history(
        raw_100_sources,
        model_config=cfg_32k,
        trigger="manual",
        run_budget_limit=160000,
        budgeted_model=comp_model,
        run_context=ctx_100,
    )
    assert comp_100["status"] == "compacted"
    assert len(seen_totals) >= 2


@pytest.mark.asyncio
async def test_p0_2_financial_fact_restoration_blocks_metric_swap_prose_tampering_and_unverified_binding(tmp_path):
    from backend.agent_runtime.history_compaction import build_evidence_ledger

    # 1. 同源换指标、跨源混用、无数字臆断，全部降级到待核实
    attack_msgs = [
        {"id": "u1", "role": "user", "content": "核查苹果与英伟达"},
        {
            "id": "a1",
            "role": "assistant",
            "run_id": "r1",
            "content": "汇总完成。[1]",
            "evidence_pool": [{"source_id": "1", "title": "Apple 10-K", "snippet": "苹果营收 100 亿美元，净利润 8 亿美元"}],
        },
        {
            "id": "a2",
            "role": "assistant",
            "run_id": "r1",
            "content": "英伟达汇总。[2]",
            "evidence_pool": [{"source_id": "2", "title": "NVDA 10-Q", "snippet": "英伟达毛利率 46%"}],
        },
    ]
    res = validate_compaction_summary(
        {
            "user_constraints": [],
            "confirmed_facts": [
                {"fact": "苹果营收 8 亿美元", "source_refs": [{"run_id": "r1", "source_id": "1"}]},
                {"fact": "苹果毛利率 46%", "source_refs": [{"run_id": "r1", "source_id": "2"}]},
                {"fact": "苹果已破产", "source_refs": [{"run_id": "r1", "source_id": "1"}]},
            ],
            "open_questions": [],
        },
        attack_msgs,
    )
    assert res["confirmed_facts"] == []
    assert any("苹果营收 8 亿美元" in q for q in res["open_questions"])
    assert any("苹果毛利率 46%" in q for q in res["open_questions"])
    assert any("苹果已破产" in q for q in res["open_questions"])

    # 2. RunData 结构化 SEC 事实 + 篡改旧助手正文 999 亿 + subject_binding=unverified
    data = RunData("u", "s", "r-sec", "查苹果营收")
    data.storage_dir = tmp_path
    sec_payload = {
        "source": "sec_companyfacts",
        "ticker": "AAPL",
        "period_ends": ["2026-09-30"],
        "periods": ["FY26"],
        "revenue": [100],
        "fact_metadata": {"revenue": [{"unit": "亿美元", "period_end": "2026-09-30", "filed": "2026-11-01", "reporting_basis": "GAAP"}]},
    }
    data_ref = data.record("get_financials", {"ticker": "AAPL"}, sec_payload, envelope=ToolResult(
        status="ok", kind="table", data=sec_payload, sources=[{"title": "SEC 10-K", "url": "https://sec.example/aapl"}]
    ))
    unverified_payload = {
        "metadata": {"subject_binding": "unverified"},
        "results": [
            {
                "title": "传闻",
                "url": "https://rumor.example/1",
                "snippet": "苹果伪造传闻 555 亿",
                "metadata": {"subject_binding": "unverified"},
            }
        ],
    }
    unverified_ref = data.record("search", {"query": "rumor"}, unverified_payload)
    assert data_ref and unverified_ref
    pool = [data.sources["1"], data.sources["2"]]
    tampered_msgs = [
        {
            "id": "a1",
            "role": "assistant",
            "run_id": "r-sec",
            "content": "苹果营收 999 亿美元。[1][2]",
            "evidence_pool": pool,
        }
    ]
    ledger = build_evidence_ledger(tampered_msgs)
    assert "999" not in json.dumps(ledger["catalog_for_model"], ensure_ascii=False)
    assert "555" not in json.dumps(ledger["catalog_for_model"], ensure_ascii=False)
    sec_entry = ledger["by_ref"][("r-sec", "1")][0]
    restored = validate_compaction_summary(
        {
            "user_constraints": [],
            "confirmed_facts": [
                {"fact_id": sec_entry["fact_id"], "run_id": "r-sec", "source_id": "1"},
                {"fact_id": sec_entry["fact_id"], "run_id": "r-sec", "source_id": "1", "fact": "苹果营收 999 亿美元"},
                {"fact": "苹果伪造传闻 555 亿", "source_refs": [{"run_id": "r-sec", "source_id": "2"}]},
            ],
            "open_questions": [],
        },
        tampered_msgs,
    )
    assert len(restored["confirmed_facts"]) == 1
    cf = restored["confirmed_facts"][0]
    assert cf["subject"] == "AAPL" and cf["metric"] == "revenue" and cf["value"] == 100
    assert cf["unit"] == "亿美元" and cf["period_end"] == "2026-09-30"
    assert cf["reporting_basis"] == "GAAP" and cf["data_ref"] == data_ref
    assert any("999" in q for q in restored["open_questions"])
    assert any("555" in q for q in restored["open_questions"])

    # 3. 单轮 Compactor 同样拒绝“苹果已破产”及 unverified 来源
    class RejectStub:
        def __init__(self, payload: dict):
            self.body = json.dumps(payload, ensure_ascii=False)

        async def stream(self, *_a, **_kw):
            yield {"choices": [{"delta": {"content": self.body}, "finish_reason": "stop"}]}

    comp_bad = Compactor(
        data,
        RejectStub({"known_facts": [{"fact": "苹果已破产", "source_ids": ["1"]}], "unresolved_questions": [], "user_requirements": []}),
        RunContext.create(owner="u", entry="chat", run_id="r-comp-bad"),
    )
    await comp_bad._summarize([{"role": "assistant", "content": "已查阅"}, {"role": "assistant", "content": "当前"}], 1, {0}, 16000, 1024)
    assert comp_bad.summary is None and comp_bad.summary_error == "ValueError"


@pytest.mark.asyncio
async def test_p0_3_checkpoint_invalidates_after_regeneration_missing_id_anchor_and_read_failure_boundary(monkeypatch):
    from collections import OrderedDict
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient
    from backend.agent_runtime import service
    from backend.agent_runtime.history_compaction import project_compacted_history
    from backend.api import execution_router, session_context
    from backend.api.stream_replay import ReplayBuffer
    from backend.services import conversation_store as conv_store_mod

    cfg = ModelConfig(model="test-32k", base_url="https://example.test/v1", api_key="k", context_window=32768, max_output=2048)
    history = [
        {"id": "u1", "role": "user", "content": "苹果营收多少"},
        {"id": "a1", "role": "assistant", "run_id": "r1", "content": "苹果营收 100 亿美元。" + (" 分析" * 200),
         "evidence_pool": [{"source_id": "1", "title": "10-K", "snippet": "苹果营收 100 亿美元"}]},
        {"id": "u2", "role": "user", "content": "毛利率呢"},
        {"id": "a2", "role": "assistant", "run_id": "r2", "content": "继续分析。"},
        {"id": "u3", "role": "user", "content": "第3问"},
        {"id": "a3", "role": "assistant", "run_id": "r3", "content": "第3答"},
        {"id": "u4", "role": "user", "content": "第4问"},
        {"id": "a4", "role": "assistant", "run_id": "r4", "content": "第4答"},
    ]

    async def fake_summarizer(**_kw):
        return {
            "user_constraints": [],
            "confirmed_facts": [{"fact": "苹果营收 100 亿美元", "source_refs": [{"run_id": "r1", "source_id": "1"}]}],
            "open_questions": [],
        }

    comp = await compact_conversation_history(history, model_config=cfg, summarizer=fake_summarizer)
    assert comp["status"] == "compacted"
    with_cp = [
        {**m, "compaction_checkpoint": comp["compaction"]} if m["id"] == comp["target_message_id"] else m
        for m in history
    ]
    # 重新生成第1轮回答，营收变为 120 亿 -> coverage_digest 自动失效，模型必须看见新内容 120 亿
    regenerated = [
        {**m, "content": "苹果营收 120 亿美元。"} if m["id"] == "a1" else m
        for m in with_cp
    ]
    projected_after_regen = project_compacted_history(regenerated)
    joined_text = json.dumps(projected_after_regen, ensure_ascii=False)
    assert "120 亿美元" in joined_text and "100 亿美元" not in joined_text

    # 2. 前两轮无 ID、最近两轮有 ID：严禁把末尾 protected_recent 作为锚点
    mixed_ids = [
        {"role": "user", "content": "旧问1 " * 200},
        {"role": "assistant", "content": "旧答1 " * 200},
        {"role": "user", "content": "旧问2 " * 200},
        {"role": "assistant", "content": "旧答2 " * 200},
        {"id": "u3", "role": "user", "content": "受保护近问3"},
        {"id": "a3", "role": "assistant", "content": "受保护近答3"},
        {"id": "u4", "role": "user", "content": "受保护近问4"},
        {"id": "a4", "role": "assistant", "content": "受保护近答4"},
    ]
    no_leak = await compact_conversation_history(mixed_ids, model_config=cfg, summarizer=fake_summarizer)
    assert no_leak["status"] == "noop" and no_leak["reason"] == "missing_target_message"
    prep_mixed = await prepare_history_for_run(mixed_ids, model_config=cfg, summarizer=fake_summarizer)
    assert any(m["content"] == "受保护近答4" for m in prep_mixed["history"])

    # 3. execution_router 在权威历史读取失败时禁止自动恢复后续运行资料
    captured_calls: list[dict] = []

    async def fake_preflight(_ctx):
        return None

    async def fake_pipeline(**kwargs):
        captured_calls.append(kwargs)
        yield {"schema_version": "2", "run_id": kwargs["run_id"], "session_id": kwargs["thread_id"], "seq": 1, "type": "done", "response": "ok", "run_status": "completed", "success": True}

    class StubRunStore:
        def get(self, *_a, **_kw):
            return None

        def begin(self, **kwargs):
            return {
                "run_id": kwargs["run_id"],
                "session_id": kwargs["session_id"],
                "user_message_id": kwargs["user_message_id"],
                "assistant_message_id": kwargs["assistant_message_id"],
            }, True

        def recent_run_ids(self, *_a, **_kw):
            return ["later-future-run"]

        def checkpoint(self, *_a, **_kw):
            return {}

        def finish(self, _rid, event, **_kw):
            return {**event, "persistence_status": "saved"}

        def heartbeat(self, *_a, **_kw):
            return True

    def broken_get(*_a, **_kw):
        raise RuntimeError("pg_read_timeout")

    monkeypatch.setattr(service, "cached_model_capability", lambda: {"tool_calling": True})
    monkeypatch.setattr(service, "preflight", fake_preflight)
    monkeypatch.setattr(service, "run_agent_pipeline", fake_pipeline)
    monkeypatch.setattr(execution_router, "_store_for_user", lambda _owner: StubRunStore())
    monkeypatch.setattr(execution_router, "_enforce_user_quota", lambda req: req.state.user_id)
    monkeypatch.setattr(execution_router, "replay_buffer", ReplayBuffer())
    monkeypatch.setattr(execution_router, "_RUN_OWNERS", OrderedDict())
    monkeypatch.setattr(execution_router, "_STREAM_TASKS_BY_RUN", {})
    monkeypatch.setattr(conv_store_mod, "get_conversation_store", lambda: SimpleNamespace(get=broken_get))

    app = FastAPI()

    @app.middleware("http")
    async def owner(request: Request, call_next):
        request.state.user_id = "alice"
        return await call_next(request)

    app.include_router(execution_router.create_execution_router(execution_router.ExecutionRouterDeps(
        resolve_thread_id=session_context._resolve_thread_id,
        update_session_context=lambda **_kw: None,
    )))
    with TestClient(app) as client:
        res = client.post("/api/execute", json={
            "query": "重跑早期问题",
            "session_id": "public:alice:thread",
            "run_id": "retry-read-fail",
            "client_user_message_id": "u1",
            "client_assistant_message_id": "a1-new",
        })
        assert res.status_code == 200
        assert captured_calls[-1]["ui_context"]["auto_restore_run_ids"] == []


def test_p0_4_legacy_thread_only_delete_tombstone_prevents_resurrection():
    row_state = {
        "user_id": "alice",
        "session_id": "public:alice:legacy-t",
        "title": "旧问",
        "messages": [
            {"id": "u1", "role": "user", "content": "旧问", "timestamp": 1},
            {"id": "a1", "role": "assistant", "content": "仅存于线程 JSON 的旧答", "timestamp": 2},
        ],
        "message_count": 2,
        "last_message_preview": "仅存于线程 JSON 的旧答",
        "pinned": False,
        "archived": False,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
        "version": 1,
    }

    class FakeResult:
        def __init__(self, *, rows=None):
            self._rows = rows or []

        def mappings(self):
            return self

        def scalars(self):
            return self

        def first(self):
            return self._rows[0] if self._rows else None

        def one(self):
            return self._rows[0]

        def all(self):
            return list(self._rows)

    class FakeConn:
        def execute(self, stmt, params=None):
            sql = str(stmt)
            params = dict(params or {})
            if "set_config" in sql or "INSERT INTO conversation_threads" in sql:
                return FakeResult()
            if "FROM conversation_threads" in sql:
                return FakeResult(rows=[deepcopy(row_state)])
            if "FROM conversation_messages" in sql:
                return FakeResult(rows=[])
            if sql.startswith("UPDATE conversation_threads SET"):
                row_state["messages"] = json.loads(params["messages"])
                row_state["message_count"] = params["count"]
                row_state["version"] += 1
                return FakeResult(rows=[deepcopy(row_state)])
            raise AssertionError(f"unexpected SQL: {sql}")

    class FakeTx:
        def __enter__(self):
            return FakeConn()

        def __exit__(self, *_a):
            return False

    store = conv_module.PostgresConversationStore(
        engine=SimpleNamespace(begin=lambda: FakeTx(), connect=lambda: FakeTx())
    )
    after_del = store.delete_message("public:alice:legacy-t", "a1", user_id="alice")
    assert after_del is not None
    assert [m["id"] for m in after_del["messages"]] == ["u1"]

    # 迟到不带 expected_version 的旧快照尝试回写 a1 -> 绝不复活且对外隐藏墓碑
    after_stale_upsert = store.upsert(
        "public:alice:legacy-t",
        {
            "messages": [
                {"id": "u1", "role": "user", "content": "旧问", "timestamp": 1},
                {"id": "a1", "role": "assistant", "content": "仅存于线程 JSON 的旧答", "timestamp": 2},
            ]
        },
        user_id="alice",
    )
    assert [m["id"] for m in after_stale_upsert["messages"]] == ["u1"]
    assert all(m.get("role") != "tombstone" for m in store.get("public:alice:legacy-t", user_id="alice")["messages"])


@pytest.mark.asyncio
async def test_p1_1_2_3_4_6_budget_parity_no_bloat_persistence_effort_isolation_and_stream_completion(monkeypatch):
    import httpx
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient
    from backend.agent_runtime.model import ModelProtocolError, ModelTransport
    from backend.agent_runtime.turn_context import measure_turn_context
    from backend.api.conversation_router import ConversationRouterDeps, create_conversation_router

    # P1-1: measure_turn_context 返回统一 history_budget 与触发比例
    fake_rt = SimpleNamespace(budget=SimpleNamespace(maximum=160000), session_id="s1", context=SimpleNamespace(run_id="r1"))
    fake_model = SimpleNamespace(config=ModelConfig(model="qwen3.8-flash", base_url="https://example.test/v1", api_key="k", context_window=1_000_000, max_output=16384))
    fitted = [
        {"role": "system", "content": "系统提示 " * 50},
        {"role": "assistant", "content": "历史对话 " * 100},
        {"role": "user", "content": json.dumps({"current_date": "2026-12-23", "ui_context": {}})},
        {"role": "user", "content": "当前提问"},
    ]
    cu = measure_turn_context(fake_rt, fake_model, SimpleNamespace(archives={}, summary=None), fitted, [], 16384)
    assert cu["history_budget"] == cu["effective_input_budget"] == 72000
    assert cu["auto_compact_ratio"] == 0.75
    assert cu["auto_compact_threshold"] == 54000
    assert cu["history_budget_ratio"] == round(cu["history_tokens"] / 72000, 4)

    # P1-2: 更换重点后若 tokens_after >= tokens_before（如 205 -> 259），拒绝保存并保留前一份摘要
    cfg = ModelConfig(model="m", base_url="https://example.test/v1", api_key="k", context_window=32768, max_output=2048)
    raw = [
        {"id": "u1", "role": "user", "content": "苹果营收"},
        {"id": "a1", "role": "assistant", "run_id": "r1", "content": "营收 100 亿。" + (" 分析" * 80),
         "evidence_pool": [{"source_id": "1", "title": "10-K", "snippet": "营收 100 亿"}]},
        {"id": "u2", "role": "user", "content": "第2问"},
        {"id": "a2", "role": "assistant", "content": "第2答"},
        {"id": "u3", "role": "user", "content": "第3问"},
        {"id": "a3", "role": "assistant", "content": "第3答"},
    ]

    async def tight_sum(**_kw):
        return {"user_constraints": [], "confirmed_facts": [{"fact": "营收 100 亿", "source_refs": [{"run_id": "r1", "source_id": "1"}]}], "open_questions": []}

    c1 = await compact_conversation_history(raw, model_config=cfg, focus="营收", summarizer=tight_sum)
    assert c1["status"] == "compacted"
    raw_cp = [{**m, "compaction_checkpoint": c1["compaction"]} if m["id"] == c1["target_message_id"] else m for m in raw]

    async def bloated_refocus(**_kw):
        return {"user_constraints": ["超长约束 " * 40], "confirmed_facts": [], "open_questions": ["待核实详情 " * 40]}

    c2 = await compact_conversation_history(raw_cp, model_config=cfg, focus="利润率", summarizer=bloated_refocus)
    assert c2["status"] == "noop" and c2["reason"] == "compaction_did_not_reduce_context"
    assert c2["compaction"] == c1["compaction"]

    # P1-3: 服务端无会话记录且无法同步时 /compact 返回 409 且 0 LLM 调用
    app = FastAPI()

    @app.middleware("http")
    async def owner(request: Request, call_next):
        request.state.user_id = "alice"
        return await call_next(request)

    app.include_router(create_conversation_router(ConversationRouterDeps(
        resolve_thread_id=lambda sid: sid or "public:alice:default",
        get_session_context=lambda _sid: None,
        list_session_contexts=lambda: [],
        clear_session_context=lambda _sid, _uid: {},
        get_conversation_record=lambda _sid, _uid: None,
        save_compaction_checkpoint=lambda *_a, **_kw: None,
    )))
    with TestClient(app) as client:
        monkeypatch.setattr("backend.agent_runtime.config.resolve_model", lambda: cfg)
        res_nosync = client.post("/api/conversations/public:alice:unsynced/compact", json={
            "history": [{"id": "u1", "role": "user", "content": "q"}, {"id": "a1", "role": "assistant", "content": "a"}]
        })
        assert res_nosync.status_code == 409
        assert res_nosync.json()["detail"]["code"] == "conversation_not_synced"

    # P1-4: 端点隔离、每档独立 TTL、仅完整终态流才记录 supported=True
    model_options.clear_effort_observations()
    try:
        model_options.record_effort_observation("step-5-preview", "https://custom-proxy.invalid/v1", "medium", supported=False, reason="http_400")
        sys_cat = model_options.system_models()
        step_sys = next((m for m in sys_cat if m["model"] == "step-5-preview"), None)
        if step_sys is not None:
            assert "medium" in step_sys["effort_options"]

        # 流式首块未带 finish_reason 即断流，绝不能误标 supported=True
        def truncated_handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=b'data: {"choices": [{"delta": {"content": "hi"}}]}\n\n')

        tcfg = ModelConfig(model="qwen3.8-flash", base_url="https://api.isolated.test/v1", api_key="k", effort="medium")
        async with httpx.AsyncClient(transport=httpx.MockTransport(truncated_handler)) as cli:
            transport = ModelTransport(tcfg, client=cli)
            chunks = [c async for c in transport.stream([{"role": "user", "content": "hi"}], [])]
        assert len(chunks) == 1
        assert model_options._active_effort_observation("qwen3.8-flash", "https://api.isolated.test/v1") is None

        # 刷新 high 不延长旧 xhigh 的过期时间戳
        model_options.record_effort_observation("qwen3.8-flash", "https://api.isolated.test/v1", "xhigh", supported=False)
        old_mono = model_options._EFFORT_OBSERVATIONS[("qwen3.8-flash", "https://api.isolated.test/v1", "xhigh")]["monotonic"] - (model_options._EFFORT_OBS_TTL_SECONDS + 10)
        model_options._EFFORT_OBSERVATIONS[("qwen3.8-flash", "https://api.isolated.test/v1", "xhigh")]["monotonic"] = old_mono
        model_options.record_effort_observation("qwen3.8-flash", "https://api.isolated.test/v1", "high", supported=True)
        obs = model_options._active_effort_observation("qwen3.8-flash", "https://api.isolated.test/v1")
        assert obs is not None and "xhigh" not in obs["rejected"] and "high" in obs["verified"]
    finally:
        model_options.clear_effort_observations()


def test_p0_1_compact_middleware_selects_model_and_enforces_consent(monkeypatch):
    import base64
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient

    async def fake_resolve(payload):
        return legacy_model_selection.SelectedModel(
            payload["source"],
            payload["model"],
            payload["base_url"],
            payload["api_key"],
            "custom",
        )

    monkeypatch.setattr(legacy_model_selection, "resolve_selection", fake_resolve)

    app = FastAPI()
    app.add_middleware(
        model_options.ResearchModelSelectionMiddleware,
        authenticate=lambda _req: {"user_id": "alice"},
    )

    @app.post("/api/conversations/{session_id}/compact")
    async def echo_model(session_id: str):
        _ = session_id
        cur = legacy_model_selection.current_model()
        return {"source": cur.source, "model": cur.model, "base_url": cur.base_url}

    def encode_header(payload: dict) -> str:
        return base64.b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")

    with TestClient(app) as client:
        denied = client.post(
            "/api/conversations/public:alice:s1/compact",
            headers={"x-finsight-model": encode_header({
                "source": "custom",
                "base_url": "https://api.example.com/v1",
                "api_key": "sk-test-123",
                "model": "custom-model",
                "context_acknowledged": False,
            })},
        )
        assert denied.status_code == 400
        assert "确认" in denied.json()["detail"]

        ok_res = client.post(
            "/api/conversations/public:alice:s1/compact",
            headers={"x-finsight-model": encode_header({
                "source": "custom",
                "base_url": "https://api.example.com/v1",
                "api_key": "sk-test-123",
                "model": "custom-model",
                "context_acknowledged": True,
            })},
        )
        assert ok_res.status_code == 200
        assert ok_res.json()["source"] == "custom"
        assert ok_res.json()["model"] == "custom-model"


@pytest.mark.asyncio
async def test_p0_2_long_history_keeps_tools_and_root_slot_guards_compaction(monkeypatch, runtime_environment):
    from backend.agent_runtime import service
    from backend.agent_runtime.context import tokens
    from backend.agent_runtime.diagnostics import error_info
    from backend.agent_runtime.turn_budget import compute_hard_history_cap

    _ = runtime_environment
    assert error_info("auto_compaction_budget_insufficient")["reason"] != error_info("runtime_internal_error")["reason"]

    # 34/36 轮超长历史 + 160K 预算 + 工具定义：hard_history_cap 必须反解 _can_afford_tool_turn，保证工具可用。
    cap_chat = compute_hard_history_cap(
        window=1_000_000,
        max_output=16384,
        schema_tokens=12000,
        system_tokens=2000,
        current_input_tokens=500,
        remaining_run_budget=160_000,
        output_mode=None,
    )
    cap_report = compute_hard_history_cap(
        window=1_000_000,
        max_output=16384,
        schema_tokens=12000,
        system_tokens=2000,
        current_input_tokens=500,
        remaining_run_budget=160_000,
        output_mode="report",
    )
    assert cap_report < cap_chat
    total_with_tools = 2 * (2000 + cap_chat + 500) + 12000 + 16384 + 2048
    assert total_with_tools <= 160_000

    # root 并发槽已满时，绝不能先消耗自动摘要模型调用。
    cfg_1m = ModelConfig(
        model="qwen3.8-flash",
        base_url="https://example.test/v1",
        api_key="k",
        endpoint_name="test",
        context_window=1_000_000,
        max_output=16384,
    )
    llm_calls = 0

    class CountingTransport:
        def __init__(self, config):
            self.config = config

        async def stream(self, prompt, tools, max_tokens=None, timeout=None):
            nonlocal llm_calls
            _ = prompt, tools, max_tokens, timeout
            llm_calls += 1
            yield {"choices": [{"delta": {"content": "{}"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 10, "completion_tokens": 1}}

    monkeypatch.setattr(service, "resolve_model", lambda: cfg_1m)
    monkeypatch.setattr(service, "ModelTransport", CountingTransport)
    from backend.agent_runtime.limits import LeaseLimiter, CapacityExceeded
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def full_slot(self, *_a, **_kw):
        raise CapacityExceeded("root_capacity_exhausted")
        yield

    monkeypatch.setattr(LeaseLimiter, "slot", full_slot)
    heavy_history = []
    for i in range(20):
        heavy_history.append({"id": f"u{i}", "role": "user", "content": f"问题 {i} " + ("背景 " * 200)})
        heavy_history.append({"id": f"a{i}", "role": "assistant", "run_id": f"r-{i}", "content": f"回答 {i} " + ("详情 " * 600)})

    async def persist(event):
        return {**event, "persistence_status": "saved"}

    deps = SimpleNamespace(
        update_session_context=lambda **_kwargs: None,
        persist_run_event=persist,
        schedule_report_index=lambda **_kwargs: None,
    )
    ctx = RunContext.create(owner="public", entry="chat", run_id="slot-full-run")
    events = [
        ev async for ev in service.run_agent_pipeline(
            deps=deps,
            query="AAPL 最新股价",
            thread_id="public:anonymous:slot-full",
            run_id=ctx.run_id,
            run_context=ctx,
            ui_context={"session_history": heavy_history},
        )
    ]
    assert llm_calls == 0
    assert events[-1]["type"] == "error"
    assert events[-1]["error_code"] == "root_capacity_exhausted"


def test_p0_4_evidence_ledger_binding_units_precision_and_unverified(tmp_path):
    from backend.agent_runtime.data import RunData
    from backend.agent_runtime.envelope import Source, ToolResult
    from backend.agent_runtime.evidence_facts import build_evidence_ledger, extract_structured_facts_from_record

    data = RunData("alice", "s1", "r1", "核验测试")
    data.storage_dir = tmp_path

    # 1. 顶层 subject_binding=unverified 投影后不得丢失
    unv_ref = data.record(
        "get_stock_price",
        {"ticker": "AAPL"},
        {"price": 123.45, "currency": "USD", "subject_binding": "unverified"},
        envelope=ToolResult(
            status="ok",
            kind="quote",
            sources=[Source(title="未核验来源", url="https://unverified.invalid/q")],
        ),
    )
    unv_sid = data.source_refs(unv_ref)[0]
    assert data.sources[unv_sid]["subject_binding"] == "unverified"
    assert data.sources[unv_sid]["metadata"]["subject_binding"] == "unverified"
    assert build_evidence_ledger([], run_data=data)["catalog_for_model"] == []

    # 2. 同一 URL 先后获取 AAPL 和 NVDA 报价，source_id 与 data_ref 不互相覆盖
    shared_url = "https://quotes.invalid/api"
    ref_aapl = data.record(
        "get_stock_price",
        {"ticker": "AAPL"},
        {"ticker": "AAPL", "price": 100.123456789, "currency": "USD", "source_url": shared_url},
    )
    ref_nvda = data.record(
        "get_stock_price",
        {"ticker": "NVDA"},
        {"ticker": "NVDA", "price": 200.987654321, "currency": "USD", "source_url": shared_url},
    )
    sid_aapl = data.source_refs(ref_aapl)[0]
    sid_nvda = data.source_refs(ref_nvda)[0]
    assert sid_aapl != sid_nvda
    assert data.sources[sid_aapl]["data_ref"] == ref_aapl
    assert data.sources[sid_nvda]["data_ref"] == ref_nvda
    # 3. 浮点数保留原始精度，不提前舍入
    aapl_facts = data.sources[sid_aapl]["metadata"]["structured_facts"]
    assert aapl_facts[0]["value"] == 100.123456789

    # 4. 2025 与 2024 各自来源只绑定自身财期事实
    sec_ref = data.record(
        "get_sec_company_facts_quarterly",
        {"ticker": "AAPL"},
        {
            "source": "sec_companyfacts",
            "ticker": "AAPL",
            "currency": "USD",
            "period_ends": ["2025-09-30", "2024-09-30"],
            "periods": ["FY2025", "FY2024"],
            "revenue": [100, 80],
            "sources": [
                {"source_id": "sec25", "title": "FY25 10-K", "url": "https://sec.invalid/2025", "period_end": "2025-09-30"},
                {"source_id": "sec24", "title": "FY24 10-K", "url": "https://sec.invalid/2024", "period_end": "2024-09-30"},
            ],
        },
    )
    sec_sids = data.source_refs(sec_ref)
    by_pe = {data.sources[s]["period_end"]: data.sources[s]["metadata"]["structured_facts"] for s in sec_sids if data.sources[s].get("period_end")}
    assert all(f["value"] == 100 for f in by_pe["2025-09-30"])
    assert all(f["value"] == 80 for f in by_pe["2024-09-30"])

    # 5. 通用 rows 中成交量 volume 不得继承顶层 currency USD
    vol_facts = extract_structured_facts_from_record(
        {
            "status": "success",
            "inputs": {"ticker": "AAPL"},
            "output": {
                "ticker": "AAPL",
                "currency": "USD",
                "rows": [{"date": "2026-10-01", "close": 150.25, "volume": 523000}],
            },
        },
        data_ref="d_vol",
        run_id="r1",
        source_id="s_vol",
    )
    vol_entry = next(f for f in vol_facts if f["metric"] == "volume")
    close_entry = next(f for f in vol_facts if f["metric"] == "close")
    assert vol_entry.get("currency", "") == ""
    assert "USD" not in vol_entry["fact"]
    assert close_entry["currency"] == "USD"


def test_p0_5_legacy_thread_tombstones_exceeding_200_are_preserved():
    from backend.services import conversation_store as cs

    current = {
        "user_id": "alice",
        "session_id": "public:alice:tomb",
        "title": "旧会话",
        "messages": [{"id": f"m{i}", "role": "tombstone", "deleted": True} for i in range(205)],
        "pinned": False,
        "archived": False,
    }
    captured = {}

    class FakeConn:
        def execute(self, _stmt, params):
            captured["messages"] = json.loads(params["messages"])
            return SimpleNamespace(
                mappings=lambda: SimpleNamespace(
                    one=lambda: {
                        "user_id": "alice",
                        "session_id": "public:alice:tomb",
                        "title": "旧会话",
                        "messages": captured["messages"],
                        "message_count": 0,
                        "last_message_preview": "",
                        "pinned": False,
                        "archived": False,
                        "created_at": 0,
                        "updated_at": 0,
                        "version": 2,
                    }
                )
            )

    row = cs._write_thread(
        FakeConn(),
        "alice",
        "public:alice:tomb",
        current,
        [{"id": "live1", "role": "user", "content": "hi", "timestamp": 1}],
    )
    stored_tombs = [m for m in captured["messages"] if cs._is_thread_tombstone(m)]
    assert len(stored_tombs) == 205
    assert any(m["id"] == "m0" for m in stored_tombs)
    assert [m["id"] for m in row["messages"]] == ["live1"]


@pytest.mark.asyncio
async def test_p1_memory_classification_compute_retry_checkpoint_order_and_effort_finish(monkeypatch):
    from backend.agent_runtime.adapters.catalog import classify_tool_attempt
    from backend.agent_runtime.finalize import completed_event
    from backend.agent_runtime.history_compaction import _coverage_digest, _valid_checkpoint_info
    from backend.agent_runtime.model import ModelTransport

    # 1. search_memory 失败归类为 control（不触发补取缺失资料）；不同脚本同 handle 计算失败不互相抵消。
    assert classify_tool_attempt("search_memory") == "control"

    class FakeRuntime:
        def __init__(self, attempts):
            self.registry = SimpleNamespace(attempts=attempts)
            self.unknown_artifact_refs = []
            self.report_title = None
            self.tool_count = len(attempts)
            self.root_content = "结论正文"
            self.context = SimpleNamespace(usage=SimpleNamespace(summary=lambda: {}))
            self.data = SimpleNamespace(sources={}, save=lambda: None, artifacts=[])
            self.instructions = {}
            self.model = SimpleNamespace(config=ModelConfig(model="m", base_url="https://example.test/v1", api_key="k"))
            self.budget = SimpleNamespace(maximum=160000, spent=0, remaining=160000)
            self.accepting_instructions = True
            self.ui_context = {}
            self.reviews = []
            self.report_revision = None
            self.observed_tickers = []
            self.actions = {}
            self.history = []
            self.session_id = "s1"
            self.query = "q"
            self.context.run_id = "r1"

        def drain(self, _agent):
            return []

    from backend.agent_runtime import finalize as finalize_mod
    monkeypatch.setattr(finalize_mod, "should_review", lambda _rt: False)
    rt_mem = FakeRuntime([
        {"name": "search_memory", "status": "error", "inputs": {"query": "AAPL"}, "tool_call_id": "m1", "turn_index": 0},
        {"name": "run_python", "status": "error", "inputs": {"handles": ["d1"], "code": "mean()"}, "tool_call_id": "p1", "turn_index": 0},
        {"name": "run_python", "status": "ok", "inputs": {"handles": ["d1"], "code": "len()"}, "tool_call_id": "p2", "turn_index": 1},
    ])
    ev = await completed_event(
        rt_mem,
        {"summary": "结论正文", "stopped": "completed"},
        SimpleNamespace(snapshot=lambda: {}, message_id="m1"),
        SimpleNamespace(persist_run_event=None),
    )
    reason_codes = {r["code"] for r in ev["quality"]["reasons"]}
    assert "partial_tool_failure" not in reason_codes
    assert "partial_control_failure" in reason_codes
    assert "partial_compute_failure" in reason_codes

    # 2. 同锚点检查点按 created_at 选最新；meta.subject_binding 改变使 coverage_digest 失效。
    m_base = {"id": "a1", "role": "assistant", "content": "ok", "evidence_pool": [{"source_id": "1", "meta": {"subject_binding": "verified"}}]}
    m_unv = {"id": "a1", "role": "assistant", "content": "ok", "evidence_pool": [{"source_id": "1", "meta": {"subject_binding": "unverified"}}]}
    assert _coverage_digest([m_base]) != _coverage_digest([m_unv])

    d = _coverage_digest([{"id": "u1", "role": "user", "content": "q"}, {"id": "a1", "role": "assistant", "content": "a"}])
    old_cp = {"covered_through_message_id": "a1", "covered_message_count": 2, "coverage_digest": d, "created_at": "2026-12-01T00:00:00+00:00", "summary": {"user_constraints": ["old"], "confirmed_facts": [], "open_questions": []}}
    new_cp = {"covered_through_message_id": "a1", "covered_message_count": 2, "coverage_digest": d, "created_at": "2026-12-02T00:00:00+00:00", "summary": {"user_constraints": ["new"], "confirmed_facts": [], "open_questions": []}}
    msgs = [
        {"id": "u1", "role": "user", "content": "q"},
        {"id": "a1", "role": "assistant", "content": "a", "compaction_checkpoint": new_cp},
        {"id": "a2", "role": "assistant", "content": "later", "compaction_checkpoint": old_cp},
    ]
    picked, picked_idx = _valid_checkpoint_info(msgs)
    assert picked_idx == 1 and picked["summary"]["user_constraints"] == ["new"]

    # 3. finish_reason 为空字符串或 error 时绝不能记录 effort supported=True。
    import httpx
    model_options.clear_effort_observations()
    try:
        for bad_reason in ("", "error"):
            def bad_handler(_req, r=bad_reason):
                payload = json.dumps({"choices": [{"delta": {"content": "x"}, "finish_reason": r}]})
                return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=f"data: {payload}\n\ndata: [DONE]\n\n".encode())

            tcfg = ModelConfig(model="qwen3.8-flash", base_url="https://api.strict-finish.test/v1", api_key="k", effort="medium")
            async with httpx.AsyncClient(transport=httpx.MockTransport(bad_handler)) as cli:
                _ = [c async for c in ModelTransport(tcfg, client=cli).stream([{"role": "user", "content": "hi"}], [])]
        assert model_options._active_effort_observation("qwen3.8-flash", "https://api.strict-finish.test/v1") is None
    finally:
        model_options.clear_effort_observations()


@pytest.mark.asyncio
async def test_batch1_unified_model_finish_reason_rejects_partial_and_error_streams(monkeypatch):
    import httpx
    from backend.agent_runtime.limits import TokenReservations
    from backend.agent_runtime.loop import _stream_reply
    from backend.agent_runtime.model import BudgetedModel, ModelProtocolError, ModelTransport, verify_tool_capability
    from backend.agent_runtime import model as model_mod
    from backend.api import model_router as mr_mod
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.services import model_selection as legacy_sel

    cfg = ModelConfig(model="qwen3.8-flash", base_url="https://api.finish-check.test/v1", api_key="k", effort="medium")

    class FakeChunkModel:
        def __init__(self, chunks):
            self.config = cfg
            self._chunks = chunks

        async def stream(self, *_args, **_kwargs):
            for chunk in self._chunks:
                yield chunk

    class DummyRuntime:
        def __init__(self, target):
            self.model = target
            self.budget = TokenReservations(maximum=100000)
            self.limiter = SimpleNamespace(
                slot=lambda *_a, **_kw: _AsyncNoopCtx(),
                reserve_window=lambda *_a, **_kw: "w1",
                settle_window=lambda *_a, **_kw: None,
            )
            self.context = SimpleNamespace(
                owner="alice",
                remaining_seconds=30.0,
                guard=lambda: None,
                timeout=lambda s: s,
                usage=SimpleNamespace(add=lambda *_a: None, add_attributed_attempt=lambda **_kw: None),
            )
            self.model_duration_seconds = {}
            self.stages = {}
            self.reasoning_chars = 0

        def stream_for(self, _aid):
            return None

    class _AsyncNoopCtx:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return False

    spec = SimpleNamespace(agent_id="root", role="research_lead", model=None, emit_reasoning=False)

    # 1. BudgetedModel.stream 拒绝空串、error、content_filter 以及“先 stop 后 error”
    for bad_chunks in (
        [{"choices": [{"delta": {"content": "hi"}, "finish_reason": ""}]}],
        [{"choices": [{"delta": {"content": "hi"}, "finish_reason": "error"}]}],
        [{"choices": [{"delta": {"content": "hi"}, "finish_reason": "content_filter"}]}],
        [
            {"choices": [{"delta": {"content": "hi"}, "finish_reason": "stop"}]},
            {"choices": [{"delta": {}, "finish_reason": "error"}]},
        ],
    ):
        bm = BudgetedModel(DummyRuntime(FakeChunkModel(bad_chunks)), spec)
        with pytest.raises(ModelProtocolError, match="model_incomplete_response"):
            _ = [c async for c in bm.stream([{"role": "user", "content": "q"}], [])]

    # 2. verify_tool_capability 拒绝无效或缺失 finish_reason 的异常工具响应
    model_mod._CAPABILITIES.clear()
    bad_probe = FakeChunkModel([
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "capability_probe", "arguments": '{"value":7}'}}]}, "finish_reason": "error"}]}
    ])
    with pytest.raises(ModelProtocolError, match="model_incomplete_response"):
        await verify_tool_capability(bad_probe)

    # 3. loop._stream_reply 拒绝异常终态
    rt_loop = DummyRuntime(FakeChunkModel([{"choices": [{"delta": {"content": "half"}, "finish_reason": "content_filter"}]}]))
    with pytest.raises(ModelProtocolError, match="model_incomplete_response"):
        await _stream_reply(rt_loop, spec, rt_loop.model, [], [], [], 1024)

    # 4. ModelTransport.stream 遇到“先 stop 后 error”不记录 effort supported=True
    model_options.clear_effort_observations()
    try:
        def mixed_handler(_req):
            c1 = json.dumps({"choices": [{"delta": {"content": "a"}, "finish_reason": "stop"}]})
            c2 = json.dumps({"choices": [{"delta": {}, "finish_reason": "error"}]})
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=f"data: {c1}\n\ndata: {c2}\n\ndata: [DONE]\n\n".encode())

        async with httpx.AsyncClient(transport=httpx.MockTransport(mixed_handler)) as cli:
            _ = [c async for c in ModelTransport(cfg, client=cli).stream([{"role": "user", "content": "hi"}], [])]
        assert model_options._active_effort_observation("qwen3.8-flash", "https://api.finish-check.test/v1") is None

        # 5. /api/models/test 仅在 finish_reason == "stop" 且正文非空时标记成功并记录 effort
        app = FastAPI()
        app.include_router(mr_mod.router)
        app.state.model_test_limiter = SimpleNamespace(allow=lambda _uid: True)

        async def _fake_user(_req):
            return {"user_id": "alice"}

        async def _fake_resolve(_payload):
            return legacy_sel.SelectedModel("system", "qwen3.8-flash", "https://api.finish-check.test/v1", "k", "qwen", effort="medium")

        monkeypatch.setattr(mr_mod, "require_model_user", _fake_user)
        monkeypatch.setattr(mr_mod, "resolve_selection", _fake_resolve)
        orig_client = httpx.AsyncClient

        for bad_fr in ("", None, "error", "content_filter", "length"):
            def bad_post(_req, fr=bad_fr):
                return httpx.Response(200, json={"choices": [{"finish_reason": fr, "message": {"content": "ok"}}]})

            monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: orig_client(transport=httpx.MockTransport(bad_post), **kw))
            resp = TestClient(app).post("/api/models/test", headers={"Authorization": "Bearer t"}, json={"source": "system", "model_id": "qwen-api:qwen3.8-flash"})
            assert resp.json()["success"] is False
        assert model_options._active_effort_observation("qwen3.8-flash", "https://api.finish-check.test/v1") is None

        def good_post(_req):
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": "ok"}}]})

        monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: orig_client(transport=httpx.MockTransport(good_post), **kw))
        resp_ok = TestClient(app).post("/api/models/test", headers={"Authorization": "Bearer t"}, json={"source": "system", "model_id": "qwen-api:qwen3.8-flash"})
        assert resp_ok.json()["success"] is True
        assert "medium" in model_options._active_effort_observation("qwen3.8-flash", "https://api.finish-check.test/v1")["verified"]
    finally:
        model_options.clear_effort_observations()


def test_batch1_evidence_ledger_daily_bars_units_and_same_url_newer_quote(tmp_path):
    from backend.agent_runtime.data import RunData
    from backend.agent_runtime.evidence_facts import build_evidence_ledger, extract_structured_facts_from_record

    # 1. 日线 kline_data（time 字段）正常入账，成交量 unit=shares、百分比 unit=percent 且绝不继承 USD
    facts = extract_structured_facts_from_record(
        {
            "status": "success",
            "inputs": {"ticker": "AAPL"},
            "output": {
                "ticker": "AAPL",
                "currency": "USD",
                "kline_data": [
                    {"time": "2026-12-19", "close": 195.0, "volume": 4100000, "period_return_pct": 1.25},
                    {"time": "2026-12-20", "close": 200.5, "volume": 5230000, "period_return_pct": 2.82},
                ],
                "derived_fields": {"period_return_pct": {"unit": "percent"}},
            },
        },
        data_ref="d_kline",
        run_id="r_kline",
        source_id="s_kline",
    )
    by_metric = {(f["period_end"], f["metric"]): f for f in facts}
    assert ("2026-12-20", "close") in by_metric
    assert by_metric[("2026-12-20", "close")]["currency"] == "USD"
    vol = by_metric[("2026-12-20", "volume")]
    assert vol["unit"] == "shares" and vol.get("currency", "") == "" and "USD" not in vol["fact"]
    ret = by_metric[("2026-12-20", "period_return_pct")]
    assert ret["unit"] == "percent" and ret.get("currency", "") == "" and "USD" not in ret["fact"]

    # 2. 续研时同一 URL 的同一标的若产生新报价（不同 data_ref），保留新来源条目与最新报价事实
    data = RunData("alice", "s1", "r2", "续研报价")
    data.storage_dir = tmp_path
    url = "https://quotes.invalid/aapl"
    ref1 = data.record("get_stock_price", {"ticker": "AAPL"}, {"ticker": "AAPL", "price": 190.0, "currency": "USD", "as_of": "2026-12-23T15:00:00Z", "source_url": url})
    ref2 = data.record("get_stock_price", {"ticker": "AAPL"}, {"ticker": "AAPL", "price": 205.5, "currency": "USD", "change_percent": 1.5, "volume": 900000, "as_of": "2026-12-24T15:00:00Z", "source_url": url})
    sid1 = data.source_refs(ref1)[0]
    sid2 = data.source_refs(ref2)[0]
    assert sid1 != sid2
    assert data.sources[sid1]["data_ref"] == ref1
    assert data.sources[sid2]["data_ref"] == ref2
    ledger = build_evidence_ledger([], run_data=data)
    prices = sorted(f["value"] for f in ledger["catalog_for_model"] if f.get("metric") == "price")
    assert prices == [190, 205.5]
    chg = next(f for f in ledger["catalog_for_model"] if f.get("metric") == "change_percent")
    assert chg["unit"] == "percent" and chg.get("currency", "") == ""


@pytest.mark.asyncio
async def test_batch2_checkpoint_timestamp_budget_worker_health_and_retry_scoping(monkeypatch):
    import httpx
    from backend.agent_runtime import analysis, finalize as finalize_mod, tool_catalog
    from backend.agent_runtime.history_compaction import _coverage_digest, _valid_checkpoint_info
    from backend.agent_runtime.loop import _initial_messages
    from backend.agent_runtime.turn_budget import compute_effective_input_budget, compute_hard_history_cap, review_budget_reserve

    # 1. coverage_digest 兼容入库 strip()，同锚点时间戳正确比较 Z 与 +00:00
    assert _coverage_digest([{"id": "a1", "role": "assistant", "content": "hi\n"}]) == _coverage_digest([{"id": "a1", "role": "assistant", "content": "hi"}])
    d = _coverage_digest([{"id": "u1", "role": "user", "content": "q"}, {"id": "a1", "role": "assistant", "content": "a"}])
    cp_earlier_z = {"covered_through_message_id": "a1", "covered_message_count": 2, "coverage_digest": d, "created_at": "2026-12-24T01:00:00Z", "summary": {"user_constraints": ["earlier"], "confirmed_facts": [], "open_questions": []}}
    cp_later_plus = {"covered_through_message_id": "a1", "covered_message_count": 2, "coverage_digest": d, "created_at": "2026-12-24T01:05:00+00:00", "summary": {"user_constraints": ["later"], "confirmed_facts": [], "open_questions": []}}
    picked, _ = _valid_checkpoint_info([
        {"id": "u1", "role": "user", "content": "q"},
        {"id": "a1", "role": "assistant", "content": "a", "compaction_checkpoint": cp_later_plus},
        {"id": "a2", "role": "assistant", "content": "next", "compaction_checkpoint": cp_earlier_z},
    ])
    assert picked["summary"]["user_constraints"] == ["later"]

    # 2. 报告核查/修订预算预留与 limits.hold_for_review 统一（上限 32000）
    assert review_budget_reserve(500000, "report") == 32000
    assert review_budget_reserve(160000, "report") == 32000
    assert review_budget_reserve(160000, None) == 0
    assert compute_effective_input_budget(window=1_000_000, max_output=16384, run_budget_limit=160000, output_mode="report") == int((160000 - 32000) * 0.45)
    assert compute_hard_history_cap(window=1_000_000, max_output=16384, remaining_run_budget=500000, output_mode="report") > compute_hard_history_cap(window=1_000_000, max_output=16384, remaining_run_budget=int(500000 * 0.80))

    # 3. 隔离计算真实 /health 探测与 run_python 工具/提示词同步
    monkeypatch.delenv("FINSIGHT_ANALYSIS_WORKER_URL", raising=False)
    monkeypatch.delenv("FINSIGHT_ANALYSIS_WORKER_TOKEN", raising=False)
    analysis.set_analysis_worker_health_cache(None)
    assert analysis.probe_analysis_worker_health()["status"] == "disabled"
    assert analysis.analysis_worker_available() is False

    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_URL", "http://worker.health.invalid")
    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_TOKEN", "secret-token-0123456789abcdef012345")
    orig_sync_client = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kw: orig_sync_client(transport=httpx.MockTransport(lambda _r: httpx.Response(503, json={"ready": False, "error": "oom"})), **kw))
    health_bad = analysis.probe_analysis_worker_health(force=True)
    assert health_bad["status"] == "degraded" and health_bad["ready"] is False
    assert "secret-token" not in str(health_bad) and "worker.health.invalid" not in str(health_bad)
    assert analysis.analysis_worker_available() is False

    fake_reg = SimpleNamespace(
        runtime=SimpleNamespace(base_tools={}, ui_context={}),
        skills=SimpleNamespace(catalog=lambda: []),
        _read_data=None, _search_memory=None, _run_python=None, _artifact=None, _render_svg=None,
        _spawn_agents=None, _propose_action=None, _update_plan=None, _mark_report=None,
        skills_index=lambda: "", context_index=lambda _h: [], selected_skill_context=lambda: "",
    )
    assert "run_python" not in tool_catalog.available_tools(fake_reg, "root", "research_lead", 0)
    msgs_no_py = _initial_messages(
        SimpleNamespace(registry=fake_reg, ui_context={}, history=[]),
        SimpleNamespace(system_prompt=None, role="research_lead", agent_id="root", include_history=False),
        "q",
        None,
        has_run_python=False,
    )
    assert "当前未启用隔离 Python 计算服务" in msgs_no_py[0]["content"]
    analysis.set_analysis_worker_health_cache(None)

    # 4. effort 全档位被拒时标记 runtime_verified，且分档包含 source
    model_options.clear_effort_observations()
    try:
        for opt in ("low", "high", "max"):
            model_options.record_effort_observation("deepseek-flash", "https://api.all-rej.test/v1", opt, supported=False, reason="http_400")
        caps_rej = model_options.model_capabilities("deepseek-flash", "https://api.all-rej.test/v1")
        assert caps_rej["capability_source"] == "runtime_verified"
        assert caps_rej["effort_statuses"]["low"]["source"] == "runtime_verified"
    finally:
        model_options.clear_effort_observations()

    # 5. 搜索同 ticker 不同 query 互不抵消；显式 retry_of 只抵消指定失败调用
    monkeypatch.setattr(finalize_mod, "should_review", lambda _rt: False)
    rt = SimpleNamespace(
        registry=SimpleNamespace(attempts=[
            {"name": "search", "status": "error", "inputs": {"ticker": "NVDA", "query": "NVDA Q3 revenue"}, "tool_call_id": "s1", "turn_index": 0},
            {"name": "search", "status": "ok", "inputs": {"ticker": "NVDA", "query": "NVDA CEO news"}, "tool_call_id": "s2", "turn_index": 1},
            {"name": "get_stock_price", "status": "error", "inputs": {"ticker": "AAPL"}, "tool_call_id": "p1", "turn_index": 0},
            {"name": "get_stock_price", "status": "error", "inputs": {"ticker": "AAPL"}, "tool_call_id": "p2", "turn_index": 0},
            {"name": "get_stock_price", "status": "ok", "inputs": {"ticker": "AAPL", "retry_of": "p1"}, "tool_call_id": "p3", "turn_index": 1},
        ]),
        unknown_artifact_refs=[], report_title=None, tool_count=5, root_content="正文",
        context=SimpleNamespace(run_id="r1", usage=SimpleNamespace(summary=lambda: {})),
        data=SimpleNamespace(sources={}, save=lambda: None, artifacts=[]),
        instructions={}, model=SimpleNamespace(config=ModelConfig(model="m", base_url="https://example.test/v1", api_key="k")),
        budget=SimpleNamespace(maximum=160000, spent=0, remaining=160000),
        accepting_instructions=True, ui_context={}, reviews=[], report_revision=None,
        observed_tickers=[], actions={}, history=[], session_id="s1", query="q", drain=lambda _a: [],
    )
    ev = await finalize_mod.completed_event(rt, {"summary": "正文", "stopped": "completed"}, SimpleNamespace(snapshot=lambda: {}, message_id="m1"), SimpleNamespace(persist_run_event=None))
    partial = next(r for r in ev["quality"]["reasons"] if r["code"] == "partial_tool_failure")
    assert partial["count"] == 2


@pytest.mark.asyncio
async def test_round5_review_fixes_budget_completion_evidence_worker_and_retry(monkeypatch):
    import json
    import time as time_mod
    import httpx
    from types import SimpleNamespace
    from backend.agent_runtime import analysis, evidence_facts, finalize as finalize_mod, history_compaction, model as model_mod, model_options, verifier
    from backend.agent_runtime.config import ModelConfig
    from backend.agent_runtime.limits import TokenReservations
    from backend.agent_runtime.turn_budget import (
        compute_effective_input_budget,
        compute_hard_history_cap,
        compute_main_turn_reserve,
        review_budget_reserve,
        should_review_enabled,
    )

    # P0-1：普通聊天修订与正式报告共用核查预留判定
    chat_rev_rt = SimpleNamespace(report_title=None, ui_context={"output_mode": "chat", "review_revision": {"review_id": "rev-1"}})
    assert should_review_enabled(chat_rev_rt) is True
    assert verifier.should_review(chat_rev_rt) is True
    assert review_budget_reserve(160000, "chat", review_enabled=should_review_enabled(chat_rev_rt)) == 32000
    assert compute_effective_input_budget(
        window=1_000_000, max_output=16384, run_budget_limit=160000, output_mode="chat", review_enabled=True
    ) == compute_effective_input_budget(
        window=1_000_000, max_output=16384, run_budget_limit=160000, output_mode="report"
    )
    assert compute_hard_history_cap(
        window=1_000_000, max_output=16384, schema_tokens=10000, system_tokens=3000,
        current_input_tokens=500, remaining_run_budget=160000, output_mode="chat", review_enabled=True,
    ) == compute_hard_history_cap(
        window=1_000_000, max_output=16384, schema_tokens=10000, system_tokens=3000,
        current_input_tokens=500, remaining_run_budget=160000, output_mode="report",
    )
    assert compute_main_turn_reserve(
        remaining_run_budget=160000, output_mode="chat", review_enabled=True
    ) == compute_main_turn_reserve(
        remaining_run_budget=160000, output_mode="report"
    )

    # P1-1：手动压缩可复用根工具 schema 与系统提示词开销，使可用预算与真实研究一致
    schema_toks, sys_toks = history_compaction.estimate_root_prompt_overhead()
    assert schema_toks > 0 and sys_toks > 0
    manual_budget = compute_effective_input_budget(
        window=32768, max_output=8192, schema_tokens=schema_toks, system_tokens=sys_toks
    )
    assert manual_budget < (32768 - 8192)

    # P0-2：终态与实际工具调用语义一致性校验（空 tool_calls / function_call / length 带完整工具调用）
    for bad_finish, bad_calls in [
        ("tool_calls", {}),
        ("function_call", {}),
        ("length", {0: {"id": "c1", "type": "function", "function": {"name": "update_plan", "arguments": "{\"steps\":[]}"}}}),
        ("tool_calls", {0: {"id": "c1", "type": "function", "function": {"name": "search", "arguments": "{\"query\":\"AAPL"}}}),
    ]:
        with pytest.raises(model_mod.ModelProtocolError, match="model_incomplete_response"):
            model_mod.validate_stream_completion(bad_finish, bad_calls)

    model_options.clear_effort_observations()
    try:
        cfg = ModelConfig(model="gpt-probe-r5", base_url="https://api.r5.test/v1", api_key="k", effort="medium")
        sse_empty_tool = b'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n'
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=sse_empty_tool))) as client:
            chunks = [c async for c in model_mod.ModelTransport(cfg, client=client).stream([{"role": "user", "content": "hi"}], [])]
            assert len(chunks) == 1
        assert model_options._active_effort_observation("gpt-probe-r5", "https://api.r5.test/v1") is None

        # verify_tool_capability 遇到 length 时即使参数看似完整也不得缓存成功
        sse_len_probe = (
            b'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"p1","function":{"name":"capability_probe","arguments":"{\\"value\\":7}"}}]},"finish_reason":"length"}]}\n\n'
            b'data: [DONE]\n\n'
        )
        cfg_probe = ModelConfig(model="gpt-probe-len-r5", base_url="https://api.r5.test/v1", api_key="k", effort="high")
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=sse_len_probe))) as client:
            with pytest.raises(model_mod.ModelProtocolError, match="model_probe_inconclusive"):
                await model_mod.verify_tool_capability(model_mod.ModelTransport(cfg_probe, client=client), timeout=5)
        assert model_mod.cached_tool_capability(cfg_probe) is None
        assert model_options._active_effort_observation("gpt-probe-len-r5", "https://api.r5.test/v1") is None
    finally:
        model_options.clear_effort_observations()

    # BudgetedModel 也拒绝 tool_calls 无实际调用
    class _EmptyToolTarget:
        config = ModelConfig(model="m", base_url="https://api.r5.test/v1", api_key="k")
        async def stream(self, *_a, **_kw):
            yield {"choices": [{"delta": {}, "finish_reason": "tool_calls"}], "usage": {"prompt_tokens": 5, "completion_tokens": 2}}

    bm_rt = SimpleNamespace(
        budget=TokenReservations(maximum=10000),
        limiter=SimpleNamespace(slot=lambda *_a, **_kw: _AsyncNoopCtx(), reserve_window=lambda *_a, **_kw: True, settle_window=lambda *_a, **_kw: None),
        context=SimpleNamespace(
            owner="u1", remaining_seconds=30.0, guard=lambda: None, timeout=lambda x: x,
            usage=SimpleNamespace(add=lambda *_a, **_kw: None, add_attributed_attempt=lambda *_a, **_kw: None),
        ),
        model_duration_seconds={},
    )
    bm = model_mod.BudgetedModel(bm_rt, SimpleNamespace(agent_id="root", role="research_lead", model=_EmptyToolTarget()))
    with pytest.raises(model_mod.ModelProtocolError, match="model_incomplete_response"):
        async for _ in bm.stream([{"role": "user", "content": "q"}], []):
            pass
    assert "root" not in bm_rt.model_duration_seconds

    # P0-4：共享金融证据规范化（键序不影响 digest；parameters.ticker 变更立即失效；单条 unverified 被过滤）
    msg_a = [{
        "id": "a1", "role": "assistant", "run_id": "r1", "content": "AAPL revenue 100",
        "evidence_pool": [{
            "source_id": "1", "title": "SEC", "snippet": "AAPL",
            "metadata": {"parameters": {"ticker": "AAPL", "period": "2025"}, "currency": "USD"},
            "facts": [{"subject": "AAPL", "metric": "revenue", "value": 100, "currency": "USD"}],
        }],
    }]
    msg_b_reordered = [{
        "id": "a1", "role": "assistant", "run_id": "r1", "content": "AAPL revenue 100",
        "evidence_pool": [{
            "facts": [{"currency": "USD", "value": 100, "metric": "revenue", "subject": "AAPL"}],
            "metadata": {"currency": "USD", "parameters": {"period": "2025", "ticker": "AAPL"}},
            "snippet": "AAPL", "title": "SEC", "source_id": "1",
        }],
    }]
    msg_c_nvda = [{
        "id": "a1", "role": "assistant", "run_id": "r1", "content": "AAPL revenue 100",
        "evidence_pool": [{
            "source_id": "1", "title": "SEC", "snippet": "AAPL",
            "metadata": {"parameters": {"ticker": "NVDA", "period": "2025"}, "currency": "USD"},
            "facts": [{"subject": "AAPL", "metric": "revenue", "value": 100, "currency": "USD"}],
        }],
    }]
    assert history_compaction._coverage_digest(msg_a) == history_compaction._coverage_digest(msg_b_reordered)
    assert history_compaction._coverage_digest(msg_a) != history_compaction._coverage_digest(msg_c_nvda)

    unverified_rec = {
        "status": "success",
        "inputs": {"ticker": "AAPL"},
        "output": {
            "ticker": "AAPL",
            "currency": "USD",
            "facts": [
                {"subject": "AAPL", "metric": "revenue", "value": 100, "currency": "USD", "subject_binding": "unverified"},
                {"subject": "AAPL", "metric": "net_income", "value": 20, "currency": "USD"},
            ],
            "rows": [
                {"date": "2025-12-01", "close": 250, "verified": False},
                {"date": "2025-12-02", "close": 255},
            ],
        },
    }
    extracted_facts = evidence_facts.extract_structured_facts_from_record(
        unverified_rec, data_ref="d1", run_id="r1", source_id="1"
    )
    assert any(f["metric"] == "net_income" for f in extracted_facts)
    assert not any(f["metric"] == "revenue" for f in extracted_facts)
    assert not any(f["metric"] == "close" and f["value"] == 250 for f in extracted_facts)

    # P1-2：令牌长度 < 32 视为未配置；失败健康缓存超过 5s TTL 仍保持关闭（不自动开放）
    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_URL", "http://worker.r5.invalid")
    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_TOKEN", "too-short-token")
    analysis.set_analysis_worker_health_cache(None)
    assert analysis.analysis_worker_configured() is False
    assert analysis.analysis_worker_available() is False

    monkeypatch.setenv("FINSIGHT_ANALYSIS_WORKER_TOKEN", "valid-worker-token-0123456789abcdef")
    orig_client = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kw: orig_client(
        transport=httpx.MockTransport(lambda _r: httpx.Response(503, json={"ready": False, "error": "oom"})), **kw
    ))
    analysis.set_analysis_worker_health_cache({"status": "degraded", "ready": False, "error_code": "oom"})
    real_monotonic = time_mod.monotonic
    monkeypatch.setattr(analysis.time, "monotonic", lambda: real_monotonic() + 10.0)
    assert analysis.analysis_worker_available() is False
    analysis.set_analysis_worker_health_cache(None)

    # P1-3：错误 retry_of（跨工具、跨标的、不同 handles、跨 agent_id）均不得掩盖真实失败
    monkeypatch.setattr(finalize_mod, "should_review", lambda _rt: False)
    bad_retry_rt = SimpleNamespace(
        registry=SimpleNamespace(attempts=[
            {"name": "get_stock_price", "status": "error", "inputs": {"ticker": "AAPL"}, "tool_call_id": "p1", "turn_index": 0, "agent_id": "root"},
            {"name": "search", "status": "ok", "inputs": {"query": "NVDA news", "retry_of": "p1"}, "tool_call_id": "s1", "turn_index": 1, "agent_id": "root"},
            {"name": "run_python", "status": "error", "inputs": {"code": "1/0", "handles": ["h1"]}, "tool_call_id": "c1", "turn_index": 0, "agent_id": "root"},
            {"name": "run_python", "status": "ok", "inputs": {"code": "result=1", "handles": ["h2"], "retry_of": "c1"}, "tool_call_id": "c2", "turn_index": 1, "agent_id": "root"},
            {"name": "get_stock_price", "status": "error", "inputs": {"ticker": "MSFT"}, "tool_call_id": "m1", "turn_index": 0, "agent_id": "root"},
            {"name": "get_stock_price", "status": "ok", "inputs": {"ticker": "MSFT", "retry_of": "m1"}, "tool_call_id": "m2", "turn_index": 1, "agent_id": "sub_1"},
        ]),
        unknown_artifact_refs=[], report_title=None, tool_count=6, root_content="正文",
        context=SimpleNamespace(run_id="r1", usage=SimpleNamespace(summary=lambda: {})),
        data=SimpleNamespace(sources={}, save=lambda: None, artifacts=[]),
        instructions={}, model=SimpleNamespace(config=ModelConfig(model="m", base_url="https://example.test/v1", api_key="k")),
        budget=SimpleNamespace(maximum=160000, spent=0, remaining=160000),
        accepting_instructions=True, ui_context={}, reviews=[], report_revision=None,
        observed_tickers=[], actions={}, history=[], session_id="s1", query="q", drain=lambda _a: [],
    )
    ev_bad = await finalize_mod.completed_event(bad_retry_rt, {"summary": "正文", "stopped": "completed"}, SimpleNamespace(snapshot=lambda: {}, message_id="m1"), SimpleNamespace(persist_run_event=None))
    reasons_bad = {r["code"]: r.get("count") for r in ev_bad["quality"]["reasons"]}
    assert reasons_bad.get("partial_tool_failure") == 2
    assert reasons_bad.get("partial_compute_failure") == 1


@pytest.mark.asyncio
async def test_p1_model_strict_single_choice_index_and_unique_tool_call_ids():
    from backend.agent_runtime import model as model_mod

    # 1. 仅接受单候选且显式 index 必须为整型 0；独立 usage 尾帧允许空 choices
    for bad_choices in (
        [{"index": 1, "delta": {"content": "x"}, "finish_reason": "stop"}],
        [{"index": "1", "delta": {"content": "x"}, "finish_reason": "stop"}],
        [{"index": True, "delta": {"content": "x"}, "finish_reason": "stop"}],
        [{"index": None, "delta": {"content": "x"}, "finish_reason": "stop"}],
        [
            {"index": 0, "delta": {"content": "A"}, "finish_reason": "stop"},
            {"index": 0, "delta": {"content": "B"}, "finish_reason": "stop"},
        ],
        [
            {"index": 0, "delta": {"content": "A"}},
            {"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "search", "arguments": "{}"}}]}},
        ],
    ):
        choice_finishes: dict[int, str] = {}
        saw_valid, saw_invalid = model_mod.record_finish_reasons(choice_finishes, bad_choices)
        assert saw_valid is False and saw_invalid is True

    # 空 choices（独立 usage 尾帧）与省略 index 的单候选必须合法
    ok_finishes: dict[int, str] = {}
    assert model_mod.record_finish_reasons(ok_finishes, []) == (False, False)
    assert model_mod.record_finish_reasons(ok_finishes, [{"delta": {"content": "ok"}, "finish_reason": "stop"}]) == (True, False)

    # 2. 并行工具调用 ID 必须唯一
    dup_calls = {
        0: {"id": "dup_1", "type": "function", "function": {"name": "search", "arguments": '{"query": "NVDA"}'}},
        1: {"id": "dup_1", "type": "function", "function": {"name": "search", "arguments": '{"query": "AAPL"}'}},
    }
    assert model_mod.has_complete_tool_calls(dup_calls) is False
    with pytest.raises(model_mod.ModelProtocolError, match="model_incomplete_response"):
        model_mod.validate_stream_completion("tool_calls", dup_calls)

    uniq_calls = {
        0: {"id": "call_1", "type": "function", "function": {"name": "search", "arguments": '{"query": "NVDA"}'}},
        1: {"id": "call_2", "type": "function", "function": {"name": "search", "arguments": '{"query": "AAPL"}'}},
    }
    assert model_mod.has_complete_tool_calls(uniq_calls) is True
    model_mod.validate_stream_completion("tool_calls", uniq_calls)

    # 3. 真实 BudgetedModel.stream 拒绝异常候选与重复工具 ID
    def _make_bm(chunks: list[dict]):
        class _Target:
            config = ModelConfig(model="m", base_url="https://example.test/v1", api_key="k")

            async def stream(self, *_a, **_kw):
                for item in chunks:
                    yield item

        class _Budget:
            async def reserve(self, amount):
                return amount

            async def settle(self, *_a, **_kw):
                return None

        class _Limiter:
            def slot(self, *_a, **_kw):
                return _AsyncNoopCtx()

            def reserve_window(self, *_a, **_kw):
                return "tok"

            def settle_window(self, *_a, **_kw):
                return None

        rt = SimpleNamespace(
            budget=_Budget(),
            limiter=_Limiter(),
            context=SimpleNamespace(
                owner="u1", remaining_seconds=30.0, guard=lambda: None, timeout=lambda x: x,
                usage=SimpleNamespace(add=lambda *_a, **_kw: None, add_attributed_attempt=lambda *_a, **_kw: None),
            ),
            model_duration_seconds={},
        )
        return model_mod.BudgetedModel(rt, SimpleNamespace(agent_id="root", role="research_lead", model=_Target()))

    for bad_stream in (
        [{"choices": [{"index": "1", "delta": {"content": "bad"}, "finish_reason": "stop"}]}],
        [{"choices": [{"index": True, "delta": {"content": "bad"}, "finish_reason": "stop"}]}],
        [{"choices": [
            {"index": 0, "delta": {"content": "A"}, "finish_reason": "stop"},
            {"index": 0, "delta": {"content": "B"}, "finish_reason": "stop"},
        ]}],
        [{
            "choices": [{
                "index": 0,
                "delta": {
                    "tool_calls": [
                        {"index": 0, "id": "same_id", "function": {"name": "search", "arguments": '{"query": "NVDA"}'}},
                        {"index": 1, "id": "same_id", "function": {"name": "search", "arguments": '{"query": "AAPL"}'}},
                    ]
                },
                "finish_reason": "tool_calls",
            }]
        }],
    ):
        bm = _make_bm(bad_stream)
        with pytest.raises(model_mod.ModelProtocolError, match="model_incomplete_response"):
            async for _ in bm.stream([{"role": "user", "content": "q"}], []):
                pass


@pytest.mark.asyncio
async def test_p1_chained_search_and_compute_retry_recovery_and_isolation(monkeypatch):
    from backend.agent_runtime import finalize as finalize_mod

    monkeypatch.setattr(finalize_mod, "should_review", lambda _rt: False)

    async def _eval_attempts(attempts: list[dict]) -> dict:
        rt = SimpleNamespace(
            registry=SimpleNamespace(attempts=attempts),
            unknown_artifact_refs=[], report_title=None, tool_count=len(attempts), root_content="研究正文",
            context=SimpleNamespace(run_id="r-chain", usage=SimpleNamespace(summary=lambda: {})),
            data=SimpleNamespace(sources={}, save=lambda: None, artifacts=[]),
            instructions={}, model=SimpleNamespace(config=ModelConfig(model="m", base_url="https://example.test/v1", api_key="k")),
            budget=SimpleNamespace(maximum=160000, spent=0, remaining=160000),
            accepting_instructions=True, ui_context={}, reviews=[], report_revision=None,
            observed_tickers=[], actions={}, history=[], session_id="s1", query="q", drain=lambda _a: [],
        )
        return await finalize_mod.completed_event(
            rt, {"summary": "研究正文", "stopped": "completed"},
            SimpleNamespace(snapshot=lambda: {}, message_id="m1"),
            SimpleNamespace(persist_run_event=None),
        )

    # 1. 搜索连续两次失败后第三次显式 retry_of 成功 -> 全部恢复
    ev_chain_ok = await _eval_attempts([
        {"name": "search", "status": "error", "inputs": {"query": "NVDA Q4 earnings", "ticker": "NVDA", "search_task_id": "nv-q4"}, "tool_call_id": "s1", "turn_index": 0, "agent_id": "root"},
        {"name": "search", "status": "error", "inputs": {"query": "NVIDIA Q4 results", "ticker": "NVDA", "search_task_id": "nv-q4", "retry_of": "s1"}, "tool_call_id": "s2", "turn_index": 1, "agent_id": "root"},
        {"name": "search", "status": "ok", "inputs": {"query": "NVDA Q4 report", "ticker": "NVDA", "search_task_id": "nv-q4", "retry_of": "s2"}, "tool_call_id": "s3", "turn_index": 2, "agent_id": "root"},
    ])
    assert ev_chain_ok["quality"]["answer_status"] == "answered"
    assert "partial_tool_failure" not in _reason_codes(ev_chain_ok)

    # 2. 相同查询隐式连续重试成功 -> 恢复
    ev_same_q = await _eval_attempts([
        {"name": "search", "status": "error", "inputs": {"query": "NVDA Q4 earnings", "ticker": "NVDA"}, "tool_call_id": "s1", "turn_index": 0, "agent_id": "root"},
        {"name": "search", "status": "error", "inputs": {"query": "NVDA Q4 earnings", "ticker": "NVDA"}, "tool_call_id": "s2", "turn_index": 1, "agent_id": "root"},
        {"name": "search", "status": "ok", "inputs": {"query": "NVDA Q4 earnings", "ticker": "NVDA"}, "tool_call_id": "s3", "turn_index": 2, "agent_id": "root"},
    ])
    assert "partial_tool_failure" not in _reason_codes(ev_same_q)

    # 3. 重试链中途切换证券主体 -> 保留首次失败
    ev_switch_ticker = await _eval_attempts([
        {"name": "search", "status": "error", "inputs": {"query": "NVDA Q4", "ticker": "NVDA", "search_task_id": "q4"}, "tool_call_id": "s1", "turn_index": 0, "agent_id": "root"},
        {"name": "search", "status": "error", "inputs": {"query": "AAPL Q4", "ticker": "AAPL", "search_task_id": "q4", "retry_of": "s1"}, "tool_call_id": "s2", "turn_index": 1, "agent_id": "root"},
        {"name": "search", "status": "ok", "inputs": {"query": "AAPL Q4 report", "ticker": "AAPL", "search_task_id": "q4", "retry_of": "s2"}, "tool_call_id": "s3", "turn_index": 2, "agent_id": "root"},
    ])
    assert "partial_tool_failure" in _reason_codes(ev_switch_ticker)

    # 4. 重试链中途切换 search_task_id -> 保留首次失败
    ev_switch_task = await _eval_attempts([
        {"name": "search", "status": "error", "inputs": {"query": "NVDA Q4", "ticker": "NVDA", "search_task_id": "task-a"}, "tool_call_id": "s1", "turn_index": 0, "agent_id": "root"},
        {"name": "search", "status": "error", "inputs": {"query": "NVDA guidance", "ticker": "NVDA", "search_task_id": "task-b", "retry_of": "s1"}, "tool_call_id": "s2", "turn_index": 1, "agent_id": "root"},
        {"name": "search", "status": "ok", "inputs": {"query": "NVDA outlook", "ticker": "NVDA", "search_task_id": "task-b", "retry_of": "s2"}, "tool_call_id": "s3", "turn_index": 2, "agent_id": "root"},
    ])
    assert "partial_tool_failure" in _reason_codes(ev_switch_task)

    # 5. 无效 retry_of ID -> 保留失败
    ev_bad_id = await _eval_attempts([
        {"name": "search", "status": "error", "inputs": {"query": "NVDA Q4", "ticker": "NVDA", "search_task_id": "nv-q4"}, "tool_call_id": "s1", "turn_index": 0, "agent_id": "root"},
        {"name": "search", "status": "ok", "inputs": {"query": "NVDA Q4 report", "ticker": "NVDA", "search_task_id": "nv-q4", "retry_of": "missing_id"}, "tool_call_id": "s2", "turn_index": 1, "agent_id": "root"},
    ])
    assert "partial_tool_failure" in _reason_codes(ev_bad_id)

    # 6. 计算任务连续重试：同 handles 显式链恢复，中途换 handles 保留首次失败
    ev_compute_ok = await _eval_attempts([
        {"name": "run_python", "status": "error", "inputs": {"code": "1/0", "handles": ["h1"]}, "tool_call_id": "c1", "turn_index": 0, "agent_id": "root"},
        {"name": "run_python", "status": "error", "inputs": {"code": "2/0", "handles": ["h1"], "retry_of": "c1"}, "tool_call_id": "c2", "turn_index": 1, "agent_id": "root"},
        {"name": "run_python", "status": "ok", "inputs": {"code": "result=1", "handles": ["h1"], "retry_of": "c2"}, "tool_call_id": "c3", "turn_index": 2, "agent_id": "root"},
    ])
    assert "partial_compute_failure" not in _reason_codes(ev_compute_ok)

    ev_compute_switch = await _eval_attempts([
        {"name": "run_python", "status": "error", "inputs": {"code": "1/0", "handles": ["h1"]}, "tool_call_id": "c1", "turn_index": 0, "agent_id": "root"},
        {"name": "run_python", "status": "error", "inputs": {"code": "2/0", "handles": ["h2"], "retry_of": "c1"}, "tool_call_id": "c2", "turn_index": 1, "agent_id": "root"},
        {"name": "run_python", "status": "ok", "inputs": {"code": "result=1", "handles": ["h2"], "retry_of": "c2"}, "tool_call_id": "c3", "turn_index": 2, "agent_id": "root"},
    ])
    assert "partial_compute_failure" in _reason_codes(ev_compute_switch)


class _AsyncNoopCtx:
    async def __aenter__(self):
        return self
    async def __aexit__(self, *_a):
        return False
