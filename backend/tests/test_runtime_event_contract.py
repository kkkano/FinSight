"""真实事件与服务交付合同：原文、检查点、取消及提交顺序。"""
from __future__ import annotations

import asyncio
from copy import deepcopy
from types import SimpleNamespace

import pytest
import pytest_asyncio

from backend.agent_runtime import events as events_module, loop, service
from backend.agent_runtime.data import RunData
from backend.agent_runtime.events import EventSink
from backend.agent_runtime.presentation import message_blocks
from backend.services.run_context import RunContext
from backend.tests.test_runtime_loop_contract import RAW_ANSWER, ScriptedModel, make_runtime, runtime_environment, text_turn, tool_turn


TERMINALS = {"done", "error", "cancelled"}


@pytest_asyncio.fixture
async def make_pipeline(monkeypatch, runtime_environment):
    opened = []
    monkeypatch.setattr(loop, "financial_tools", lambda: {})
    monkeypatch.setattr(service, "_ACTIVE", {})

    def create(turns, *, persist=None, after_chunk=None, output_mode=None, initial_seq=0, index_report=None, tools=None, ui_context=None):
        monkeypatch.setattr(loop, "financial_tools", lambda: tools or {})
        model = ScriptedModel(turns, after_chunk=after_chunk)
        monkeypatch.setattr(service, "resolve_model", lambda: model.config)
        monkeypatch.setattr(service, "ModelTransport", lambda config: model)
        context = RunContext.create(owner="event-owner", entry="chat", budget_seconds=120)
        context.quota_checker = lambda _owner: None
        saved, attempted, updates, order = [], [], [], []

        async def commit(event):
            attempted.append(deepcopy(event))
            order.append("commit-start")
            result = await persist(event) if persist else {**event, "persistence_status": "saved"}
            saved.append(deepcopy(result))
            order.append("commit-finished")
            return result

        deps = SimpleNamespace(persist_run_event=commit,
            update_session_context=lambda **kwargs: (order.append("context-updated"), updates.append(kwargs)),
            schedule_report_index=index_report or (lambda **_kwargs: True))
        stream = service.run_agent_pipeline(deps=deps, query="协议请求", thread_id="event-session",
            run_id=context.run_id, run_context=context, initial_seq=initial_seq, message_id="server-message",
            output_mode=output_mode, ui_context=ui_context)
        opened.append(stream)
        return SimpleNamespace(stream=stream, context=context, model=model, saved=saved, attempted=attempted,
                               updates=updates, order=order)

    yield create
    for stream in opened:
        await stream.aclose()


@pytest.mark.asyncio
async def test_event_sequences_and_checkpoints_keep_exact_model_text(monkeypatch):
    queue, checkpoints, clock = asyncio.Queue(), [], [100.0]
    monkeypatch.setattr(events_module, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    sink = EventSink(queue, run_id="run", session_id="session", message_id="message", initial_seq=7,
                     checkpoint=lambda snapshot: checkpoints.append(snapshot))
    sink.runtime = SimpleNamespace(root_content="", data=SimpleNamespace(artifacts=[]))
    await sink.emit("activity.started", {"activity_id": "read", "title": "读取资料"})
    sink.runtime.root_content = RAW_ANSWER
    clock[0] += 2
    await sink.emit("content.delta", {"block_id": "raw-text", "delta": RAW_ANSWER})
    clock[0] += 2
    await sink.emit("content.block_finished", {"block_id": "raw-text", "finish_reason": "stop",
        "completion_status": "complete", "content_phase": "answer"})
    emitted = [queue.get_nowait() for _ in range(queue.qsize())]
    assert [item["seq"] for item in emitted] == [8, 9, 10]
    assert len({item["event_id"] for item in emitted}) == 3
    assert all(item["schema_version"] == "2" and item["message_id"] == "message" for item in emitted)
    assert emitted[1]["type"] == "token" and emitted[1]["content"] == RAW_ANSWER
    assert [item["committed_seq"] for item in checkpoints] == [8, 9, 10]
    assert checkpoints[-1]["response"] == checkpoints[-1]["blocks"][0]["content"] == RAW_ANSWER
    assert checkpoints[0]["blocks"] == []
    assert "completion_status" not in checkpoints[1]["blocks"][0]


@pytest.mark.asyncio
async def test_artifact_blocks_use_instance_ids_and_accept_legacy_events():
    sink = EventSink(asyncio.Queue(), run_id="run", session_id="session")
    data = RunData("owner", "session", "run", "绘图")
    sink.runtime = SimpleNamespace(root_content="", data=data)
    legacy = {"artifact_id": "chart-old", "kind": "chart", "title": "旧图"}
    data.add_artifact(legacy)
    data.add_artifact({"artifact_id": "draft", "kind": "chart"})
    assert sink.snapshot()["artifacts"] == []
    await sink.emit("artifact.ready", {"artifact": legacy})
    version = {"revision_id": "revision", "revision_of": ["chart-old"], "review_id": "review"}
    await sink.emit("artifact.ready", {"block_id": "new", "artifact": legacy, "content_phase": "answer", **version})
    before = sink.snapshot()
    assert [item["id"] for item in before["blocks"]] == ["chart-old", "new"]
    assert before["artifacts"] == [legacy]
    assert all(before["blocks"][1][key] == value for key, value in version.items())
    await sink.emit("content.block_finished", {"block_id": "new", "finish_reason": "tool_calls",
        "content_phase": "progress", "completion_status": "complete"})
    assert sink.blocks["new"]["content_phase"] == "progress"
    assert sink.blocks["new"]["finish_reason"] == "tool_calls" and sink.blocks["new"]["completion_status"] == "complete"
    assert before["blocks"][1]["content_phase"] == "answer"
    assert sink.snapshot()["blocks"] == [before["blocks"][0]]


@pytest.mark.asyncio
async def test_unknown_marker_is_a_quality_warning_not_fabricated_content(make_pipeline):
    run = make_pipeline([text_turn("结论[[artifact:chart_123456789abcdef0]]")])
    final = [item async for item in run.stream][-1]
    assert final["response"] == "结论" and final["artifacts"] == []
    assert {"code": "unknown_artifact_refs", "severity": "warn", "artifact_ids": ["chart_123456789abcdef0"]} in final["quality"]["reasons"]


@pytest.mark.asyncio
async def test_cancellation_inside_checkpoint_drains_the_rest_of_the_same_chunk(make_runtime):
    marker = "[[artifact:chart_123456789abcdef0]]"
    runtime, _, _ = make_runtime([text_turn("首段" + marker + "末段[[arti")])
    runtime.data.add_artifact({"artifact_id": "chart_123456789abcdef0", "kind": "chart", "title": "量价"})

    def checkpoint(snapshot):
        if snapshot["response"] == "首段":
            raise asyncio.CancelledError()

    sink = EventSink(asyncio.Queue(), run_id=runtime.context.run_id, session_id=runtime.session_id, checkpoint=checkpoint)
    sink.runtime, runtime._emit = runtime, sink.emit
    with pytest.raises(asyncio.CancelledError):
        await runtime.run_agent()
    terminal = sink.snapshot()
    assert terminal["response"] == "首段\n\n末段[[arti"
    assert [block["kind"] for block in terminal["blocks"]] == ["text", "artifact", "text"]
    assert all(block["completion_status"] == "incomplete" for block in terminal["blocks"])


@pytest.mark.asyncio
async def test_research_plan_keeps_latest_full_model_list_outside_answer(make_pipeline):
    first = [{"title": "比较两家公司最近一期现金流", "status": "in_progress"}]
    revised = [{"title": "核实两家公司的财年截止日", "status": "completed"},
               {"title": "按相同季度重新对齐现金流", "status": "in_progress"}]
    revised.extend({"title": f"核对第 {index} 季度的资本开支", "status": "pending"} for index in range(1, 7))
    run = make_pipeline([tool_turn(("start", "update_plan", {"steps": first})),
                         tool_turn(("revise", "update_plan", {"steps": revised})), text_turn(RAW_ANSWER)])

    events = [event async for event in run.stream]
    plans = [item for item in events if item["type"] == "plan.updated"]
    assert [item["payload"]["steps"] for item in plans] == [first, revised]
    saved = message_blocks(run.saved[0]["blocks"])
    assert [block for block in saved if block["kind"] == "plan"] == [
        {"kind": "plan", "id": "research-plan", "agent_id": "root", "steps": revised,
         "seq": plans[0]["seq"], "revision": 2}]
    assert events[-1]["blocks"] == saved
    assert events[-1]["response"] == RAW_ANSWER


@pytest.mark.asyncio
async def test_completed_plan_saves_optional_followups_and_both_selected_companies(make_pipeline):
    question = "剔除一次性费用后，两家的现金流增速还有多大差距？"
    plan = {"steps": [{"title": "对齐财期", "status": "completed"}],
            "followups": [question, f" {question} ", " "]}
    selection = {"source_view": "dashboard", "source_tab": "compare", "selections": [
        {"type": "doc", "id": "AAPL", "title": "苹果"}, {"type": "doc", "id": "MSFT", "title": "微软"}]}
    run = make_pipeline([tool_turn(("finish", "update_plan", plan)), text_turn(RAW_ANSWER)], ui_context=selection)
    final = [event async for event in run.stream][-1]
    assert final["response"] == RAW_ANSWER
    assert final["followups"] == run.saved[0]["followups"] == [question]
    assert final["tickers"] == run.updates[0]["subject"]["tickers"] == ["AAPL", "MSFT"]


@pytest.mark.asyncio
async def test_comparison_removal_keeps_only_remaining_selection_and_no_unfinished_suggestion(make_pipeline):
    plan = {"steps": [{"title": "对齐财期", "status": "in_progress"}], "followups": ["现金流变了吗？"]}
    selection = {"source_view": "dashboard", "source_tab": "compare",
                 "selection": {"type": "doc", "id": "MSFT", "title": "微软"}}
    run = make_pipeline([tool_turn(("start", "update_plan", plan)), text_turn(RAW_ANSWER)], ui_context=selection)
    final = [event async for event in run.stream][-1]
    assert final["tickers"] == ["MSFT"]
    assert "followups" not in final


@pytest.mark.asyncio
async def test_plan_checkpoint_is_isolated_and_empty_update_clears_it():
    sink = EventSink(asyncio.Queue(), run_id="plan-run", session_id="session")
    steps = [{"title": "核对基金费用", "status": "in_progress"}]
    await sink.emit("plan.updated", {"steps": steps})
    snapshot = sink.snapshot()
    await sink.emit("plan.updated", {"steps": []})
    assert message_blocks(snapshot["blocks"])[0]["steps"] == steps
    assert sink.snapshot()["blocks"] == []


@pytest.mark.asyncio
async def test_checkpoint_failure_has_unique_sequence_and_preserves_raw_snapshot(monkeypatch):
    queue = asyncio.Queue()

    async def failed_checkpoint(_snapshot):
        raise RuntimeError("postgresql://private:password@database.invalid")

    sink = EventSink(queue, run_id="checkpoint-run", session_id="session", checkpoint=failed_checkpoint)
    sink.runtime = SimpleNamespace(root_content=RAW_ANSWER, data=SimpleNamespace(artifacts=[]))
    await sink.emit("content.delta", {"block_id": "raw", "delta": RAW_ANSWER})
    emitted = [queue.get_nowait() for _ in range(queue.qsize())]
    assert [item["seq"] for item in emitted] == [1, 2]
    assert emitted[-1]["type"] == "delivery.persistence_unconfirmed"
    assert "password" not in str(emitted)
    assert sink.snapshot()["response"] == sink.snapshot()["blocks"][0]["content"] == RAW_ANSWER


@pytest.mark.asyncio
async def test_done_waits_for_real_commit_and_keeps_raw_content_in_every_projection(make_pipeline):
    started, release = asyncio.Event(), asyncio.Event()

    async def pending_commit(event):
        started.set()
        await release.wait()
        return {**event, "persistence_status": "saved"}

    run = make_pipeline([text_turn(RAW_ANSWER)], persist=pending_commit, initial_seq=2)
    emitted = []

    async def consume():
        async for event in run.stream:
            if event["type"] == "done":
                assert run.order == ["commit-start", "commit-finished", "context-updated"]
            emitted.append(event)

    task = asyncio.create_task(consume())
    try:
        await asyncio.wait_for(started.wait(), timeout=2)
        assert not any(event["type"] in TERMINALS for event in emitted)
        assert not task.done()
        release.set()
        await asyncio.wait_for(task, timeout=2)
    finally:
        release.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    terminal = [item for item in emitted if item["type"] in TERMINALS]
    assert len(terminal) == len(run.saved) == 1
    assert terminal[0]["type"] == "done" and terminal[0]["persistence_status"] == "saved", {
        key: terminal[0].get(key) for key in ("type", "error_code", "message")}
    assert terminal[0]["response"] == run.saved[0]["response"] == RAW_ANSWER
    assert terminal[0]["blocks"][0]["content"] == RAW_ANSWER
    assert run.updates[0]["response_markdown"] == RAW_ANSWER
    assert run.order == ["commit-start", "commit-finished", "context-updated"]
    assert [item["seq"] for item in emitted] == list(range(3, 3 + len(emitted)))
    assert run.context.status == "completed"


@pytest.mark.asyncio
async def test_cancellation_after_streaming_keeps_partial_and_publishes_one_terminal(make_pipeline):
    partial = "已经流出的 12.50，h_partial 保留"

    async def cancel_after_first_chunk(turn, index):
        if turn == index == 0:
            asyncio.current_task().cancel()
            await asyncio.sleep(0)

    run = make_pipeline([text_turn(partial)], after_chunk=cancel_after_first_chunk)
    emitted = [event async for event in run.stream]
    terminal = [item for item in emitted if item["type"] in TERMINALS]
    assert len(terminal) == len(run.saved) == 1
    assert terminal[0]["type"] == "cancelled"
    assert terminal[0]["response"] == run.saved[0]["response"] == partial
    assert terminal[0]["blocks"][0]["content"] == partial
    assert terminal[0]["publishable"] is False
    assert run.context.status == "cancelled" and run.context.cancelled.is_set()
    assert not service._ACTIVE


@pytest.mark.asyncio
async def test_closing_stream_cancels_producer_and_commits_partial_once(make_pipeline):
    waiting = asyncio.Event()

    async def hold_after_text(turn, index):
        if turn == index == 0:
            await waiting.wait()

    run = make_pipeline([text_turn(RAW_ANSWER)], after_chunk=hold_after_text)
    emitted = []
    async for event in run.stream:
        emitted.append(event)
        if event["type"] == "token":
            break
    await asyncio.wait_for(run.stream.aclose(), timeout=2)
    assert [event["type"] for event in emitted if event["type"] in TERMINALS] == []
    assert len(run.saved) == 1 and run.saved[0]["type"] == "cancelled"
    assert run.saved[0]["response"] == RAW_ANSWER
    assert run.saved[0]["publishable"] is False
    assert run.context.status == "cancelled" and not service._ACTIVE


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_mode", ["exception", "returned_failure"])
async def test_failed_final_persistence_never_emits_done_or_publishable(make_pipeline, failure_mode):
    async def failed_commit(event):
        if failure_mode == "exception":
            raise RuntimeError("private database failure")
        return {**event, "persistence_status": "failed", "run_status": "persistence_failed",
                "success": False, "publishable": False}

    run = make_pipeline([text_turn(RAW_ANSWER)], persist=failed_commit)
    emitted = [event async for event in run.stream]
    assert len(run.attempted) == 1 and run.attempted[0]["type"] == "done"
    terminal = [item for item in emitted if item["type"] in TERMINALS]
    assert len(terminal) == 1
    assert terminal[0]["type"] == "error"
    assert terminal[0]["publishable"] is False
    assert terminal[0]["run_status"] == run.context.status == "persistence_failed"
    assert terminal[0]["response"] == RAW_ANSWER
    assert run.updates == []
    assert "private database" not in str(emitted)


@pytest.mark.asyncio
async def test_report_index_failure_cannot_become_publishable_done(make_pipeline):
    from backend.agent_runtime.envelope import ToolResult
    from backend.agent_runtime.registry import ToolSpec, schema
    quote = ToolSpec("get_stock_price", "合成报价", schema({"ticker": {"type": "string"}}, ["ticker"]),
        lambda args: ToolResult(status="ok", kind="quote", data={"ticker": args["ticker"], "price": 42},
            sources=[{"title": "合成价格", "url": "https://example.test/quote"}]), financial=True, enveloped=True)
    review = {"verdict": "pass", "findings": [], "coverage": [{"requirement": "说明价格", "met": True}]}
    answer = "合成报价为 42 美元。[1]"

    async def fail_atomic_report_commit(event):
        assert event["publishable"] is True and isinstance(event.get("report"), dict)
        return {**event, "persistence_status": "failed", "run_status": "persistence_failed",
                "success": False, "publishable": False, "error_code": "conversation_persistence_failed"}

    run = make_pipeline([tool_turn(("q", "get_stock_price", {"ticker": "TEST"})), text_turn(answer),
                         tool_turn(("review", "submit_review", review))],
                        output_mode="investment_report", tools={"get_stock_price": quote},
                        persist=fail_atomic_report_commit)
    emitted = [event async for event in run.stream]
    terminal = [item for item in emitted if item["type"] in TERMINALS]
    assert len(terminal) == len(run.saved) == 1
    assert terminal[0]["type"] == "error"
    assert terminal[0]["run_status"] == "persistence_failed"
    assert terminal[0]["publishable"] is False
    assert terminal[0]["response"] == answer
    assert run.updates == []
    assert run.context.status == "persistence_failed"
