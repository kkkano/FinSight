"""正式报告核查、显式修订、一次追加与普通对话跳过核查的真实服务合同。"""
import asyncio
from copy import deepcopy
import hashlib
import json

import pytest

from backend.agent_runtime.envelope import ToolResult
from backend.agent_runtime.data import RunData
from backend.agent_runtime.events import EventSink
from backend.agent_runtime.finalize import completed_event
from backend.agent_runtime.registry import ToolSpec, schema
from backend.agent_runtime.presentation import message_blocks
from backend.tests.test_runtime_event_contract import make_pipeline
from backend.tests.test_runtime_loop_contract import make_runtime, runtime_environment, text_turn, tool_turn


PASS = {"verdict": "pass", "findings": [], "coverage": [{"requirement": "说明价格", "met": True}]}
ANSWER = "合成报价为 42 美元。[1]"
FINDING = {"quote": ANSWER, "issue": "待确认的合成问题", "evidence": "来源 [1]", "suggestion": "核对原值"}
REVISION_CTX = {
    "review_revision": {
        "source_message_id": "msg-prev",
        "source_run_id": "run-prev",
        "review_id": "review-prev",
        "answer": "旧答案",
        "findings": [],
        "coverage": [],
    }
}


def quote_tool():
    return ToolSpec("get_stock_price", "合成报价", schema({"ticker": {"type": "string"}}, ["ticker"]),
        lambda args: ToolResult(status="ok", kind="quote", data={"ticker": args["ticker"], "price": 42},
            sources=[{"title": "合成价格", "url": "https://example.test/quote"}]), financial=True, enveloped=True)


def initial_turns():
    return [tool_turn(("quote", "get_stock_price", {"ticker": "TEST"})), text_turn(ANSWER)]


@pytest.mark.asyncio
async def test_ordinary_data_chat_skips_post_answer_review_by_default(make_pipeline):
    run = make_pipeline(initial_turns(), tools={"get_stock_price": quote_tool()})
    events = [event async for event in run.stream]
    assert len(run.model.inputs) == 2
    assert not any(event["type"].startswith("review.") for event in events)
    assert not any(event.get("runtime_type", event["type"]) == "answer.completed" for event in events)
    final = events[-1]
    assert final["response"] == ANSWER and final["answer_status"] == "answered"
    assert final["reviews"] == []
    assert [block for block in final["blocks"] if block["kind"] == "review"] == []


@pytest.mark.asyncio
async def test_ordinary_chat_processes_pending_instruction_without_review(make_pipeline):
    async def inject_instruction(turn, chunk):
        if turn == 1 and chunk == 0:
            from backend.agent_runtime import service
            runtime = next(iter(service._ACTIVE.values()))
            runtime.instruct("补充说明币种", "inst-1")

    run = make_pipeline([*initial_turns(), text_turn("币种为美元。")],
                        tools={"get_stock_price": quote_tool()}, after_chunk=inject_instruction)
    events = [event async for event in run.stream]
    final = events[-1]
    assert final["response"] == ANSWER + "\n\n币种为美元。"
    assert not any(event["type"].startswith("review.") for event in events)
    assert final["reviews"] == []


@pytest.mark.asyncio
async def test_formal_report_answer_is_visible_before_review_and_review_is_persisted(make_pipeline):
    run = make_pipeline([*initial_turns(), tool_turn(("submit", "submit_review", PASS))],
                        tools={"get_stock_price": quote_tool()}, output_mode="investment_report")
    events = [event async for event in run.stream]
    kinds = [event.get("runtime_type", event["type"]) for event in events]
    assert kinds.index("content.delta") < kinds.index("answer.completed") < kinds.index("review.started")
    assert kinds.index("review.finished") < kinds.index("done")
    final = events[-1]
    assert final["response"] == ANSWER and final["answer_status"] == "answered"
    review = [block for block in final["blocks"] if block["kind"] == "review"][0]["review"]
    assert review["status"] == "completed" and review["verdict"] == "pass"
    assert review["answer_sha256"] == hashlib.sha256(ANSWER.encode()).hexdigest()
    assert run.saved[-1]["blocks"] == message_blocks(final["blocks"])
    assert all(set(tool["function"]["name"] for tool in call["tools"]) <= {"read_data", "run_python", "submit_review"}
               for call in run.model.inputs[2:])


@pytest.mark.asyncio
async def test_concept_answer_without_data_has_no_review_call(make_pipeline):
    run = make_pipeline([text_turn("这是概念说明。")])
    events = [event async for event in run.stream]
    assert len(run.model.inputs) == 1 and not any(event["type"].startswith("review.") for event in events)
    assert events[-1]["response"] == "这是概念说明。"


@pytest.mark.asyncio
async def test_explicit_revision_findings_only_annotate_and_never_replace_text(make_pipeline):
    review = {**PASS, "verdict": "revise", "findings": [FINDING]}
    run = make_pipeline([*initial_turns(), tool_turn(("submit", "submit_review", review))],
                        tools={"get_stock_price": quote_tool()}, ui_context=REVISION_CTX)
    events = [event async for event in run.stream]
    assert events[-1]["response"] == ANSWER and len(run.model.inputs) == 3
    assert events[-1]["quality"]["state"] == "warn"
    assert not any(event["type"] == "content.revised" for event in events)


@pytest.mark.asyncio
async def test_unmet_coverage_appends_once_preserving_transcript_and_then_rechecks(make_pipeline):
    missing = {"verdict": "insufficient", "findings": [], "coverage": [{"requirement": "交付计算", "met": False}]}
    run = make_pipeline([*initial_turns(), tool_turn(("submit-1", "submit_review", missing)),
        text_turn("补充交付内容。"), tool_turn(("submit-2", "submit_review", missing))],
        tools={"get_stock_price": quote_tool()}, output_mode="investment_report")
    events = [event async for event in run.stream]
    final = events[-1]
    assert final["response"] == ANSWER + "\n\n补充交付内容。"
    assert len(run.model.inputs) == 5 and len(final["reviews"]) == 2
    assert final["reviews"][1]["supersedes_review_id"] == final["reviews"][0]["review_id"]
    assert any(item.get("tool_call_id") == "quote" for item in run.model.inputs[3]["messages"])
    assert any(item["content"] == ANSWER for item in run.model.inputs[3]["messages"] if item["role"] == "assistant")
    assert not any(event["type"] == "content.revised" for event in events)
    assert any(reason["code"] == "unmet_requirements" for reason in final["quality"]["reasons"])


@pytest.mark.asyncio
@pytest.mark.parametrize("report", [False, True])
async def test_followup_token_limit_delivers_original_answer_and_review_as_partial(make_pipeline, monkeypatch, report):
    from backend.agent_runtime.limits import CapacityExceeded, TokenReservations

    original_reserve = TokenReservations.reserve
    calls = []

    async def reserve(self, count):
        calls.append(count)
        if len(calls) == 4:
            raise CapacityExceeded("run_token_budget_exhausted")
        return await original_reserve(self, count)

    monkeypatch.setattr(TokenReservations, "reserve", reserve)
    review = {"verdict": "revise" if report else "insufficient", "findings": [FINDING] if report else [],
              "coverage": [{"requirement": "尚未交付的计算", "met": False}]}
    run = make_pipeline([*initial_turns(), tool_turn(("submit", "submit_review", review))],
                        tools={"get_stock_price": quote_tool()},
                        output_mode="report" if report else "chat",
                        ui_context=None if report else REVISION_CTX)
    events = [event async for event in run.stream]
    final = events[-1]
    assert final["type"] == "done" and final["answer_status"] == "partial"
    assert final["response"] == ANSWER and len(final["reviews"]) == 1
    assert len(run.model.inputs) == 3
    assert final["metrics"]["stopped"] == ("revision_token_budget" if report else "continuation_token_budget")
    assert any(reason["code"] == "run_budget_exhausted" for reason in final["quality"]["reasons"])
    assert not report or final["report"] is None and final["quality_blocked"]


@pytest.mark.asyncio
async def test_report_revision_is_model_generated_keeps_original_and_publishes_after_recheck(make_pipeline):
    revised = "重新核对后，合成报价为 42 美元。[1]"
    review = {**PASS, "verdict": "revise", "findings": [FINDING]}
    run = make_pipeline([*initial_turns(), tool_turn(("submit-1", "submit_review", review)),
        text_turn(revised), tool_turn(("submit-2", "submit_review", PASS))], output_mode="investment_report",
        tools={"get_stock_price": quote_tool()})
    events = [event async for event in run.stream]
    final = events[-1]
    assert final["response"] == revised and final["report_revision"]["original"] == ANSWER
    texts = [block for block in final["blocks"] if block["kind"] == "text"]
    assert [block["content"] for block in texts] == [ANSWER, revised]
    assert texts[1]["revision_of"] == [texts[0]["id"]]
    assert final["publishable"] is True and isinstance(final["report"], dict)
    assert final["report"]["sections"][0]["contents"][0]["content"] == revised
    assert final["report"]["synthesis_report"] == revised
    assert final["report"]["generated_at"] and final["report"]["summary"]
    assert final["report"]["meta"]["report_revision"]["original"] == ANSWER
    assert len(final["report"]["meta"]["reviews"]) == 2
    assert run.saved[-1]["report"]["report_id"] == final["report"]["report_id"]
    assert len([event for event in events if event["type"] == "content.revised"]) == 1
    assert "get_stock_price" in {tool["function"]["name"] for tool in run.model.inputs[3]["tools"]}


@pytest.mark.asyncio
async def test_unavailable_review_preserves_report_draft_without_indexing(make_pipeline):
    run = make_pipeline([text_turn("报告草稿。"), text_turn("没有提交协议")], output_mode="investment_report")
    events = [event async for event in run.stream]
    final = events[-1]
    assert final["response"] == "报告草稿。" and final["blocked_report"]
    assert final["publishable"] is False and final["report"] is None and run.saved[-1]["report"] is None
    assert final["quality"]["review"]["status"] == "unavailable"


@pytest.mark.asyncio
async def test_main_phase_timeout_keeps_streamed_prefix_in_answer_and_continuation_history(make_pipeline):
    async def expire_main(turn, chunk):
        if turn == 1 and chunk == 0:
            raise TimeoutError("main_phase_deadline")

    missing = {"verdict": "insufficient", "findings": [], "coverage": [{"requirement": "完整说明价格", "met": False}]}
    run = make_pipeline([tool_turn(("quote", "get_stock_price", {"ticker": "TEST"})),
        text_turn("原文价格为"), tool_turn(("review-1", "submit_review", missing)),
        text_turn("42 美元。"), tool_turn(("review-2", "submit_review", PASS))],
        tools={"get_stock_price": quote_tool()}, output_mode="investment_report", after_chunk=expire_main)
    events = [event async for event in run.stream]
    assert events[-1]["response"] == "原文价格为42 美元。"
    assert any(message.get("content") == "原文价格为" for message in run.model.inputs[3]["messages"])
    assert [block["content"] for block in events[-1]["blocks"] if block["kind"] == "text"] == ["原文价格为", "42 美元。"]


@pytest.mark.asyncio
async def test_retry_unavailable_review_checks_saved_answer_without_regeneration(make_pipeline):
    context = {**REVISION_CTX, "retry_review_only": True, "review_query": "核对价格"}
    review = {**PASS, "verdict": "insufficient", "coverage": [{"requirement": "核对价格", "met": False}]}
    run = make_pipeline([tool_turn(("submit", "submit_review", review))], ui_context=context)
    events = [event async for event in run.stream]
    assert len(run.model.inputs) == 1
    final = events[-1]
    assert final["response"] == "旧答案"
    assert final["reviews"][0]["answer_sha256"] == hashlib.sha256("旧答案".encode()).hexdigest()
    assert run.saved[-1]["blocks"] == message_blocks(final["blocks"])


def _answer_order(blocks):
    return [block["content"].strip() if block["kind"] == "text" else block["artifact"]["title"]
            for block in blocks if block["kind"] in {"text", "artifact"} and block.get("content_phase") != "progress"]


@pytest.mark.asyncio
async def test_concurrent_charts_checkpoint_reload_and_atomic_report_revision(make_runtime):
    runtime, model, _ = make_runtime([])
    runtime.report_title = "合成量价报告"
    checkpoints, queue = [], asyncio.Queue()
    sink = EventSink(queue, run_id=runtime.context.run_id, session_id=runtime.session_id, checkpoint=checkpoints.append)
    sink.runtime = runtime
    ids, b_finished = {}, asyncio.Event()
    review = {**PASS, "verdict": "revise", "findings": [FINDING]}

    async def emit(kind, payload, agent_id):
        sink.last_checkpoint = 0
        await sink.emit(kind, payload, agent_id)
        if kind == "tool.started" and payload["tool_call_id"] == "A":
            await asyncio.wait_for(b_finished.wait(), timeout=2)
        if kind == "tool.result" and payload["name"] in {"render_chart", "render_table"}:
            name = payload["tool_call_id"]
            ids[name] = payload["output_preview"]["artifact_id"]
            if name == "B":
                b_finished.set()
            if {"A", "B", "表"} <= ids.keys():
                a, b, table = (f"[[artifact:{ids[key]}]]" for key in ("A", "B", "表"))
                model.turns.extend([text_turn(f"{ANSWER}\n\n{a}\n\n第二段{b}第三段{table}第四段"),
                    tool_turn(("review", "submit_review", review)),
                    text_turn(f"修订一[1]{b}修订二{a[:10]}", finish="length"),
                    text_turn(f"{a[10:]}修订三{table}修订四"), tool_turn(("check", "submit_review", PASS))])

    runtime._emit = emit
    rows = [{"date": "一月", "close": 42, "volume": 100}]
    current = runtime.data.record("fixture", {}, {"source": "已引用", "rows": rows})
    old = runtime.data.record("fixture", {}, {"source": "草稿来源", "rows": rows})
    chart = {"handle": current, "chart_type": "line", "x": "date", "series": [{"field": "close"}]}
    for title, field in (("废弃图", "close"), ("未引用图", "volume")):
        call = tool_turn((title, "render_chart", {**chart, "title": title, "handle": old, "series": [{"field": field}]}))
        await runtime.registry.execute(call[0]["choices"][0]["delta"]["tool_calls"][0], "root", "research_lead")
    staged = RunData(runtime.context.owner, runtime.session_id, "while-staging", "检查续研快照")
    assert staged.restore(runtime.context.run_id) and staged.prior_artifacts == []
    model.turns.append(tool_turn(("A", "render_chart", {**chart, "title": "A", "replaces_artifact_id": ids["废弃图"]}),
        ("B", "render_chart", {**chart, "title": "B", "series": [{"field": "volume"}]}),
        ("表", "render_table", {"handle": current, "columns": ["close", "volume"], "title": "表"})))
    result = await runtime.run_agent()
    assert list(ids).index("B") < list(ids).index("A")
    assert runtime.data.artifact_meta[ids["废弃图"]]["lifecycle"] == "superseded"
    assert runtime.root_content == f"{ANSWER}\n\n第二段\n\n第三段\n\n第四段"
    original = [ANSWER, "A", "第二段", "B", "第三段", "表", "第四段"]
    revised = ["修订一[1]", "B", "修订二", "A", "修订三", "表", "修订四"]
    before = sink.snapshot()
    assert _answer_order(before["blocks"]) == original
    assert [item["title"] for item in before["artifacts"]] == ["A", "B", "表"]
    final = await completed_event(runtime, result, sink, None)
    events = [queue.get_nowait() for _ in range(queue.qsize())]
    assert [event["payload"]["artifact"]["title"] for event in events if event["type"] == "artifact.ready"] == ["A", "B", "表"]
    assert not any("修订" in event.get("content", "") for event in events if event["type"] == "token")
    commits = [event for event in events if event["type"] == "content.revised"]
    assert len(commits) == 1 and _answer_order(commits[0]["payload"]["blocks"]) == revised
    assert final["response"] == "修订一[1]\n\n修订二\n\n修订三\n\n修订四"
    assert [artifact["title"] for artifact in final["report"]["meta"]["artifacts"]] == ["B", "A", "表"]
    restored = RunData(runtime.context.owner, runtime.session_id, "next-run", "继续核查")
    assert restored.restore(runtime.context.run_id)
    assert [item["title"] for item in restored.prior_artifacts] == ["B", "A", "表"]
    assert [source["source_id"] for source in final["evidence_pool"]] == ["1"]
    for index in (2, 5):
        task = json.loads(model.inputs[index]["messages"][-1]["content"])
        assert {item["artifact_id"] for item in task["artifacts"]} == {ids["A"], ids["B"], ids["表"]}
    for snapshot in [*checkpoints, final]:
        blocks = message_blocks(json.loads(json.dumps(snapshot["blocks"])))
        assert not any(ids[name] in str(blocks) for name in ("废弃图", "未引用图"))
        versions = [block for block in blocks if block.get("revision_id")]
        if snapshot["committed_seq"] < commits[0]["seq"]:
            assert not versions and _answer_order(blocks) == original[:len(_answer_order(blocks))]
            continue
        assert _answer_order(versions) == revised
        assert _answer_order([block for block in blocks if not block.get("revision_id")]) == original
        assert len({block["id"] for block in blocks}) == len(blocks)
        assert {block["revision_id"] for block in versions} == {final["report_revision"]["revision_id"]}
        assert {block["review_id"] for block in versions} == {final["reviews"][0]["review_id"]}
        assert all(block["revision_of"] == [item["id"] for item in before["blocks"]] for block in versions)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["timeout", "budget", "cancelled", "max_turns", "model_failure"])
async def test_failed_revision_cannot_supersede_the_visible_chart_or_publish_partial_blocks(make_runtime, failure):
    from backend.agent_runtime.limits import CapacityExceeded

    async def interrupt(turn, chunk):
        if turn == 3 and chunk == 0 and failure != "max_turns":
            raise {"timeout": TimeoutError(), "budget": CapacityExceeded("run_token_budget_exhausted"),
                   "cancelled": asyncio.CancelledError(), "model_failure": RuntimeError("model_failed")}[failure]

    runtime, model, _ = make_runtime([], after_chunk=interrupt)
    runtime.report_title = "原始报告"
    sink = EventSink(asyncio.Queue(), run_id=runtime.context.run_id, session_id=runtime.session_id)
    sink.runtime, runtime._emit = runtime, sink.emit
    old = {"artifact_id": "chart_0123456789abcdef", "title": "原图", "kind": "chart"}
    runtime.data.add_artifact(old)
    handle = runtime.data.record("fixture", {}, {"rows": [{"close": 42}]})
    review = {**PASS, "verdict": "revise", "findings": [FINDING]}
    model.turns = [text_turn(f"{ANSWER}[[artifact:{old['artifact_id']}]]"), tool_turn(("review", "submit_review", review)),
        tool_turn(("table", "render_table", {"handle": handle, "title": "新表", "columns": ["close"],
            "replaces_artifact_id": old["artifact_id"]})), *[text_turn("修订前缀[[arti", finish="length") for _ in range(3)]]
    original = await runtime.run_agent()
    before = sink.snapshot()
    if failure == "cancelled":
        with pytest.raises(asyncio.CancelledError):
            await completed_event(runtime, original, sink, None)
    else:
        final = await completed_event(runtime, original, sink, None)
        assert final["response"] == ANSWER and final["report_revision"] is None
        assert final["metrics"]["stopped"] == {"timeout": "revision_deadline", "budget": "revision_token_budget",
            "max_turns": "max_turns", "model_failure": "revision_failed"}[failure]
    assert [block for block in sink.blocks.values() if block["kind"] != "review"] == before["blocks"]
    assert sink.snapshot()["artifacts"] == [old] == runtime.data.published_artifacts()
    assert runtime.data.artifact_meta[old["artifact_id"]]["lifecycle"] == "published"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "first_args,second_args,expect_warning",
    [
        ({"query": "AAPL earnings 2025"}, {"query": "NVDA earnings", "retry_of": "s1"}, True),
        ({"query": "AAPL earnings 2025"}, {"query": "MSFT dividend 2025", "retry_of": "s1"}, True),
        ({"query": "Apple (FY 2025) earnings"}, {"query": "NVIDIA (FY 2025) earnings", "retry_of": "s1"}, True),
        ({"query": "年度财报", "target": "AAPL"}, {"query": "年度财报", "target": "MSFT"}, True),
        ({"query": "NVDA Q4", "search_task_id": "nv-q4"}, {"query": "NVIDIA Q1", "search_task_id": "nv-q1", "retry_of": "s1"}, True),
        ({"query": "NVDA Q4"}, {"query": "NVIDIA Q1", "retry_of": "s1"}, True),
        ({"query": "Fed rate decision 2025"}, {"query": "ECB rate decision 2025", "retry_of": "s1"}, True),
        ({"query": "NVDA Q4", "search_task_id": "nv-q4"}, {"query": "NVIDIA Q4 earnings", "search_task_id": "nv-q4", "retry_of": "s1"}, False),
        ({"query": "AAPL 财报", "target": "AAPL", "search_task_id": "a-q4"}, {"query": "Apple Q4 results", "target": "Apple", "search_task_id": "a-q4", "retry_of": "s1"}, False),
        ({"query": "NVDA Q4 earnings", "target": "NVDA"}, {"query": "NVDA Q1 earnings", "target": "NVDA", "retry_of": "s1"}, True),
        ({"query": "NVDA Q4 earnings", "target": "NVDA"}, {"query": "NVDA dividend history", "target": "NVDA", "retry_of": "s1"}, True),
        ({"query": "NVDA Q4 earnings", "target": "NVDA"}, {"query": "nvda Q4  earnings", "target": "NVDA", "retry_of": "s1"}, False),
        ({"query": "NVDA Q4 earnings", "target": "NVDA", "search_task_id": "q4"}, {"query": "Apple Q4 earnings", "target": "AAPL", "search_task_id": "q4", "retry_of": "s1"}, True),
        ({"query": "利率预期", "search_task_id": "t-macro"}, {"query": "FOMC path", "search_task_id": "t-macro", "retry_of": "s1"}, False),
    ],
)
async def test_search_retry_requires_structured_target_or_identical_entity(
    make_pipeline, first_args, second_args, expect_warning
):
    from backend.agent_runtime.financial_tools import financial_tools as production_financial_tools

    call_idx = 0

    def search_stub(args):
        nonlocal call_idx
        call_idx += 1
        if call_idx == 1:
            return ToolResult(status="error", kind="document", error={"code": "timeout", "retryable": True, "user_message": "超时"})
        return ToolResult(status="ok", kind="document", data={"items": []}, sources=[{"title": args["query"], "url": "https://example.test/s"}])

    search_spec = ToolSpec(
        "search",
        "搜索",
        production_financial_tools()["search"].parameters,
        search_stub,
        financial=True,
        enveloped=True,
    )
    run = make_pipeline(
        [
            tool_turn(("s1", "search", first_args)),
            tool_turn(("s2", "search", second_args)),
            text_turn("研究结果。[1]"),
        ],
        tools={"search": search_spec},
    )
    done = [e async for e in run.stream][-1]
    reasons = {item["code"] for item in (done.get("quality") or {}).get("reasons", [])}
    assert ("partial_tool_failure" in reasons) is expect_warning


def test_manual_compaction_prompt_overhead_matches_root_initial_messages(make_runtime):
    from backend.agent_runtime import history_compaction
    from backend.agent_runtime.context import tokens
    from backend.agent_runtime.loop import AgentSpec, _initial_messages

    runtime, _model, _ = make_runtime([])
    spec = AgentSpec()
    available = runtime.registry.available(spec.agent_id, spec.role, 0)
    actual_init = _initial_messages(runtime, spec, "测试", None, has_run_python="run_python" in available)
    expected_sys_toks = tokens(actual_init[0])
    _schema_toks, manual_sys_toks = history_compaction.estimate_root_prompt_overhead()
    assert manual_sys_toks == expected_sys_toks


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "search_args,expect_warning",
    [
        ({"query": "AAPL FY2026 consensus EPS", "target": "AAPL", "retry_of": "est1"}, False),
        ({"query": "AAPL analyst revenue estimate", "retry_of": "est1"}, False),
        ({"query": "NVDA FY2026 consensus EPS", "target": "NVDA", "retry_of": "est1"}, True),
        ({"query": "global macro inflation outlook", "retry_of": "est1"}, True),
    ],
)
async def test_specialized_data_tool_failure_recovers_via_search_fallback_with_retry_of(
    make_pipeline, search_args, expect_warning
):
    from backend.agent_runtime.financial_tools import financial_tools as production_financial_tools

    def fail_estimates(_args):
        return ToolResult(
            status="error",
            kind="table",
            error={"code": "tool_provider_error", "retryable": True, "user_message": "数据源没有返回结果。"},
        )

    def ok_search(args):
        return ToolResult(
            status="ok",
            kind="document",
            data={"items": [{"title": "AAPL consensus", "snippet": "EPS 8.10"}]},
            sources=[{"title": args["query"], "url": "https://example.test/aapl-eps"}],
        )

    tools = {
        "get_earnings_estimates": ToolSpec(
            "get_earnings_estimates",
            "盈利预期",
            {"type": "object", "properties": {"ticker": {"type": "string"}}, "required": ["ticker"]},
            fail_estimates,
            financial=True,
            enveloped=True,
        ),
        "search": ToolSpec(
            "search",
            "搜索",
            production_financial_tools()["search"].parameters,
            ok_search,
            financial=True,
            enveloped=True,
        ),
    }
    run = make_pipeline(
        [
            tool_turn(("est1", "get_earnings_estimates", {"ticker": "AAPL"})),
            tool_turn(("s1", "search", search_args)),
            text_turn("已通过公开来源核对盈利预期。[1]"),
        ],
        tools=tools,
    )
    done = [e async for e in run.stream][-1]
    reasons = {item["code"] for item in (done.get("quality") or {}).get("reasons", [])}
    assert ("partial_tool_failure" in reasons) is expect_warning
    # 首次失败返回给模型的 tool message 应包含 tool_call_id 与当轮 search 兜底指引
    tool_msgs = [
        m["content"]
        for m in run.model.inputs[1]["messages"]
        if m.get("role") == "tool" and m.get("tool_call_id") == "est1"
    ]
    assert tool_msgs and "tool_call_id=est1" in tool_msgs[0] and 'retry_of="est1"' in tool_msgs[0] and 'target="AAPL"' in tool_msgs[0]
