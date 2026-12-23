"""真实循环的模型协议边界；模型替身只发送工具或文本流片段。"""
from __future__ import annotations

import ast
import asyncio
from copy import deepcopy
from dataclasses import replace
import inspect
import json
from pathlib import Path
import time

import pytest
import pytest_asyncio

from backend.agent_runtime import loop
from backend.agent_runtime.config import ModelConfig
from backend.agent_runtime.envelope import ToolResult
from backend.agent_runtime.limits import CapacityExceeded, LeaseLimiter
from backend.agent_runtime.model import ModelProtocolError
from backend.agent_runtime.registry import ToolSpec, schema
from backend.services.run_context import RunContext


RAW_ANSWER = "价格 42.123 美元；h_deadbeef、data_ref=record_123、source_refs 均为原文。\n[数据缺失] 仍按原样保留。"


def text_turn(text, *, finish="stop"):
    return [{"choices": [{"delta": {"content": text}, "finish_reason": None}]},
            {"choices": [{"delta": {}, "finish_reason": finish}],
             "usage": {"prompt_tokens": 30, "completion_tokens": 10}}]


def tool_turn(*calls):
    return [{"choices": [{"delta": {"tool_calls": [
        {"index": index, "id": identity, "type": "function",
         "function": {"name": name, "arguments": json.dumps(arguments, ensure_ascii=False)}}
        for index, (identity, name, arguments) in enumerate(calls)]}, "finish_reason": "tool_calls"}],
        "usage": {"prompt_tokens": 30, "completion_tokens": 10}}]


class ScriptedModel:
    def __init__(self, turns, *, after_chunk=None):
        self.config = ModelConfig("protocol-fixture", "https://model.invalid/v1", "fixture-key",
                                  context_window=65536, max_output=1024)
        self.turns = deepcopy(turns)
        self.inputs = []
        self.after_chunk = after_chunk

    async def stream(self, messages, tools, **kwargs):
        turn = len(self.inputs)
        self.inputs.append({"messages": deepcopy(messages), "tools": deepcopy(tools), "kwargs": kwargs})
        assert turn < len(self.turns), "循环发起了脚本之外的模型调用"
        for index, chunk in enumerate(self.turns[turn]):
            yield deepcopy(chunk)
            if self.after_chunk:
                await self.after_chunk(turn, index)


@pytest.fixture
def runtime_environment(monkeypatch, tmp_path):
    for key, value in {
        "FINSIGHT_RUNTIME_QUOTA_DB": str(tmp_path / "quota.sqlite"),
        "FINSIGHT_ACTION_STORE": str(tmp_path / "actions.sqlite"),
        "FINSIGHT_ARTIFACT_DIR": str(tmp_path / "artifacts"),
        "FINSIGHT_AGENT_MIN_REQUEST_INTERVAL_SECONDS": "0",
        "FINSIGHT_AGENT_MAX_TURNS": "4",
        "FINSIGHT_AGENT_MODEL_CONCURRENCY": "4",
        "FINSIGHT_AGENT_TPM_LIMIT": "1000000",
        "FINSIGHT_AGENT_RPM_LIMIT": "100",
        "FINSIGHT_AGENT_TOKEN_BUDGET": "300000",
    }.items():
        monkeypatch.setenv(key, value)
    from backend.services import agent_run_archive
    archived = []
    from types import SimpleNamespace
    monkeypatch.setattr(agent_run_archive, "get_agent_run_archive", lambda: SimpleNamespace(
        archive_usage_summary=lambda **kwargs: archived.append(kwargs)))
    return {"path": tmp_path, "archived_usage": archived}


@pytest_asyncio.fixture
async def make_runtime(runtime_environment):
    instances = []

    def create(turns, *, tools=None, query="协议请求", history=None, after_chunk=None):
        events = []

        async def emit(kind, payload, agent_id):
            events.append((kind, deepcopy(payload), agent_id))

        context = RunContext.create(owner="fixture-owner", entry="chat", budget_seconds=120)
        context.quota_checker = lambda _owner: None
        model = ScriptedModel(turns, after_chunk=after_chunk)
        runtime = loop.AgentRuntime(context=context, session_id="fixture-session", query=query,
            model=model, emit=emit, history=history, tools=tools or {},
            limiter=LeaseLimiter(runtime_environment["path"] / "quota.sqlite"))
        instances.append(runtime)
        return runtime, model, events

    yield create
    for instance in instances:
        await instance.close()


def control_tool(name, invoke):
    return ToolSpec(name, "测试协议工具", schema({"value": {"type": "string"}}, ["value"]), invoke)


@pytest.mark.asyncio
async def test_raw_numbers_and_internal_looking_words_are_never_rewritten(make_runtime):
    runtime, model, events = make_runtime([text_turn(RAW_ANSWER)])
    result = await runtime.run_agent()
    assert result["summary"] == runtime.root_content == RAW_ANSWER
    assert "".join(payload["delta"] for kind, payload, _ in events if kind == "content.delta") == RAW_ANSWER
    assert len(model.inputs) == 1
    assert runtime.tool_count == 0


@pytest.mark.asyncio
async def test_final_review_rejects_new_instructions_but_keeps_existing_receipts(make_runtime):
    runtime, _model, _events = make_runtime([])
    receipt = runtime.instruct("原要求", "instruction-1")
    runtime.accepting_instructions = False
    assert runtime.instruct("原要求", "instruction-1") == receipt
    with pytest.raises(ValueError, match="run_not_accepting_instructions"):
        runtime.instruct("新要求", "instruction-2")
    assert "instruction-2" not in runtime.instructions


@pytest.mark.asyncio
async def test_tool_names_in_prose_do_not_execute_tools(make_runtime):
    invoked = []
    tool = control_tool("fixture_read", lambda args: invoked.append(args) or ToolResult(status="ok", kind="control"))
    runtime, _model, _events = make_runtime([text_turn("文中提到 fixture_read 和 run_python。")],
        tools={tool.name: tool}, query="fixture_read、run_python 是什么工具名称")
    await runtime.run_agent()
    assert invoked == []
    assert runtime.tool_count == 0


@pytest.mark.asyncio
async def test_only_protocol_requested_tool_executes_and_result_returns_to_same_history(make_runtime):
    invoked = []
    tools = {name: control_tool(name, lambda args, name=name: invoked.append((name, args)) or
        ToolResult(status="ok", kind="control", data={"value": args["value"]}))
        for name in ("fixture_read", "unused_read")}
    history = [{"role": "user", "content": "保留此前提问 12.5"}, {"role": "assistant", "content": "此前原文"}]
    runtime, model, _events = make_runtime([
        tool_turn(("read-call", "fixture_read", {"value": "真实返回 42.123"})), text_turn("完成")],
        tools=tools, history=history)
    await runtime.run_agent()
    assert invoked == [("fixture_read", {"value": "真实返回 42.123"})]
    assert model.inputs[1]["messages"][1:3] == history
    tool_messages = [item for item in model.inputs[1]["messages"] if item["role"] == "tool"]
    assert len(tool_messages) == 1 and tool_messages[0]["tool_call_id"] == "read-call"
    assert "真实返回 42.123" in tool_messages[0]["content"]


@pytest.mark.asyncio
async def test_tool_group_executes_concurrently_without_synthesized_calls(make_runtime):
    entered = {name: asyncio.Event() for name in ("read_a", "read_b")}
    order = []

    def reader(name, other):
        async def invoke(args):
            order.append(("start", name))
            entered[name].set()
            await asyncio.wait_for(entered[other].wait(), timeout=2)
            order.append(("finish", name))
            return ToolResult(status="ok", kind="control", data=args)
        return control_tool(name, invoke)

    runtime, _model, events = make_runtime([
        tool_turn(("a", "read_a", {"value": "A"}), ("b", "read_b", {"value": "B"})), text_turn("完成")],
        tools={"read_a": reader("read_a", "read_b"), "read_b": reader("read_b", "read_a")})
    await runtime.run_agent()
    assert {tuple(item) for item in order[:2]} == {("start", "read_a"), ("start", "read_b")}
    results = [payload for kind, payload, _ in events if kind == "tool.result"]
    assert len(results) == runtime.tool_count == 2
    assert {item["tool_call_id"] for item in results} == {"a", "b"}


@pytest.mark.asyncio
async def test_last_allowed_model_turn_has_no_tool_schemas(make_runtime):
    tool = control_tool("fixture_read", lambda args: ToolResult(status="ok", kind="control", data=args))
    runtime, model, _events = make_runtime([
        tool_turn(("a", "fixture_read", {"value": "一"})),
        tool_turn(("b", "fixture_read", {"value": "二"})), text_turn("完成")], tools={tool.name: tool})
    result = await runtime.run_agent(max_turns=3)
    assert result["stopped"] == "completed"
    assert all(item["tools"] for item in model.inputs[:-1])
    assert model.inputs[-1]["tools"] == []
    assert runtime.tool_count == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("spent,reserved", [(124705, 0), (100000, 30000)])
async def test_budget_too_small_for_tools_finishes_with_existing_messages(make_runtime, spent, reserved):
    from backend.agent_runtime.context import tokens

    invoked = []
    tool = ToolSpec("fixture_large", "合成的大型有限参数集合",
        schema({"value": {"type": "string", "enum": [str(index) for index in range(6000)]}}, ["value"]),
        lambda args: invoked.append(args))
    history = [{"role": "user", "content": f"保留合成记录 {index} 和原数字 42.123"} for index in range(27)]
    runtime, model, events = make_runtime([text_turn(RAW_ANSWER)], tools={tool.name: tool}, history=history)
    model.config = replace(model.config, context_window=131072, max_output=16384)
    runtime.budget.maximum, runtime.budget.spent, runtime.budget.reserved = 160000, spent, reserved
    remaining = 160000 - spent - reserved
    assert tokens([tool.openai()]) + model.config.max_output > remaining

    result = await runtime.run_agent()

    assert result["stopped"] == "completed" and runtime.root_content == RAW_ANSWER
    assert model.inputs[0]["tools"] == [] and invoked == []
    assert model.inputs[0]["messages"][1:28] == history
    assert "".join(payload["delta"] for kind, payload, _ in events if kind == "content.delta") == RAW_ANSWER
    assert runtime.budget.spent == spent + 40 and runtime.budget.reserved == reserved
    assert runtime.budget.spent + runtime.budget.reserved <= runtime.budget.maximum


@pytest.mark.asyncio
async def test_budget_finalization_keeps_structured_submission_tool(make_runtime):
    optional = ToolSpec("fixture_large", "合成的大型有限参数集合",
        schema({"value": {"type": "string", "enum": [str(index) for index in range(6000)]}}, ["value"]),
        lambda _args: pytest.fail("不应继续调用可选工具"))
    submitted = []
    terminal = control_tool("submit_review", lambda args: submitted.append(args) or ToolResult(status="ok", kind="control"))
    runtime, model, _events = make_runtime([tool_turn(("submit", "submit_review", {"value": "pass"}))])
    model.config = replace(model.config, context_window=131072, max_output=16384)
    runtime.budget.maximum, runtime.budget.spent = 160000, 124705
    runtime._answer_parts.append((RAW_ANSWER, "stop"))
    spec = loop.AgentSpec(agent_id="reviewer", role="reviewer", max_turns=4,
        tools={optional.name: optional, terminal.name: terminal}, terminal_tools=(terminal.name,))

    result = await loop.run(runtime, spec, "核对已有合成资料并提交结论")

    assert result["stopped"] == "completed" and submitted == [{"value": "pass"}]
    assert [item["function"]["name"] for item in model.inputs[0]["tools"]] == ["submit_review"]
    assert runtime.root_content == RAW_ANSWER
    assert runtime.budget.spent == 124745 and runtime.budget.reserved == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("spent,n_results", [(108803, 6), (101402, 9)])
async def test_long_tool_batch_leaves_room_for_answer(make_runtime, spent, n_results):
    from backend.agent_runtime.context import tokens

    def evidence(args):
        return ToolResult(status="ok", kind="document", data=f"INTC-{args['value']} " + "evidence " * 8000)

    tool = control_tool("fixture_read", evidence)
    calls = [(f"id{i}", tool.name, {"value": str(i)}) for i in range(n_results)]
    runtime, model, _ = make_runtime([tool_turn(*calls), text_turn(RAW_ANSWER)], tools={tool.name: tool})
    model.config = replace(model.config, context_window=131072, max_output=16384)
    runtime.budget.maximum, runtime.budget.spent = 160000, spent - 40

    result = await runtime.run_agent()

    final = model.inputs[-1]
    views = [message["content"] for message in final["messages"] if message["role"] == "tool"]
    assert result["summary"] == RAW_ANSWER and runtime.tool_count == n_results
    assert final["tools"] == [] and len(views) == n_results
    assert all(f"INTC-{i}" in view for i, view in enumerate(views))
    assert tokens(final["messages"]) + tokens([]) + final["kwargs"]["max_tokens"] <= 160000 - spent
    assert 1024 <= final["kwargs"]["max_tokens"] < 16384
    original = runtime.transcripts["root"][: -1]
    assert tokens(original) + tokens([]) + 16384 > 160000 - spent


@pytest.mark.asyncio
async def test_zero_token_budget_allows_more_work_and_still_counts_usage(make_runtime, monkeypatch):
    from backend.config.settings import RuntimeSettings

    monkeypatch.setenv("FINSIGHT_AGENT_TOKEN_BUDGET", "0")
    assert RuntimeSettings().token_budget == 0
    tool = control_tool("fixture_read", lambda args: ToolResult(status="ok", kind="document", data=args["value"]))
    runtime, model, _ = make_runtime([
        tool_turn(("a", tool.name, {"value": "最近收盘 42.123"})), text_turn(RAW_ANSWER),
    ], tools={tool.name: tool})
    runtime.budget.spent = 160000

    result = await runtime.run_agent(max_turns=2)

    assert result["summary"] == RAW_ANSWER
    assert runtime.tool_count == 1 and runtime.budget.spent == 160080
    assert model.inputs[0]["tools"] and model.inputs[1]["kwargs"]["max_tokens"] == model.config.max_output


@pytest.mark.asyncio
async def test_budget_still_rejects_when_final_answer_cannot_fit(make_runtime):
    runtime, model, _events = make_runtime([text_turn("不能发起的回答")])
    model.config = replace(model.config, context_window=131072, max_output=16384)
    runtime.budget.maximum, runtime.budget.spent = 160000, 159000

    with pytest.raises(CapacityExceeded, match="run_token_budget_exhausted"):
        await runtime.run_agent()

    assert model.inputs == [] and runtime.root_content == ""
    assert runtime.budget.spent == 159000 and runtime.budget.reserved == 0


@pytest.mark.asyncio
async def test_final_response_margin_uses_observed_model_time_without_extending_deadline(make_runtime):
    runtime, model, _events = make_runtime([text_turn("基于已有资料收尾。")])
    deadline = time.monotonic() + 40
    runtime.context.deadline = deadline
    runtime.model_duration_seconds["root"] = 25
    await runtime.run_agent()
    assert model.inputs[0]["tools"] == []
    assert runtime.context.deadline == deadline
    assert runtime.root_content == "基于已有资料收尾。"


@pytest.mark.asyncio
async def test_successful_model_request_records_actual_budget_duration(make_runtime, monkeypatch):
    from backend.agent_runtime import model as model_module
    from types import SimpleNamespace
    clock = [100.0]
    async def advance_clock(_turn, _chunk):
        clock[0] = 125.0
    runtime, _model, _events = make_runtime([text_turn("完成")], after_chunk=advance_clock)
    monkeypatch.setattr(model_module, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    await runtime.run_agent()
    assert runtime.model_duration_seconds == {"root": 25.0}


@pytest.mark.asyncio
async def test_tool_call_without_offered_tools_is_a_protocol_error(make_runtime):
    called = []
    tool = control_tool("fixture_read", lambda args: called.append(args))
    runtime, model, _events = make_runtime([tool_turn(("late", "fixture_read", {"value": "一"}))],
                                         tools={tool.name: tool})
    with pytest.raises(ModelProtocolError, match="model_unrequested_tool_call"):
        await runtime.run_agent(max_turns=1)
    assert model.inputs[0]["tools"] == [] and called == []


@pytest.mark.asyncio
async def test_length_continuation_keeps_prior_history_and_joins_at_exact_character(make_runtime):
    prefix, suffix = "原文 42.12 的句子尚未", "结束，h_abcdef 也要保留。"
    runtime, model, _events = make_runtime([text_turn(prefix, finish="length"), text_turn(suffix)])
    result = await runtime.run_agent(max_turns=2)
    assert result["summary"] == runtime.root_content == prefix + suffix
    second = model.inputs[1]["messages"]
    assert second[:len(model.inputs[0]["messages"])] == model.inputs[0]["messages"]
    assert {"role": "assistant", "content": prefix} in second
    assert second[-1]["role"] == "user"


@pytest.mark.asyncio
@pytest.mark.parametrize("finish", ["stop", "length"])
async def test_instruction_arriving_during_output_is_in_next_model_history(make_runtime, finish):
    instruction = "保留 12.345 原值；新增要求原文 h_xyz"

    async def after_chunk(turn, index):
        if turn == index == 0:
            assert runtime.stages["root"] == "model_response"
            runtime.instruct(instruction, "followup")
            runtime.instruct(instruction, "followup")

    runtime, model, _events = make_runtime([text_turn("已流出的正文", finish=finish), text_turn("补充回答"),
                                          text_turn("不应延迟到第三轮")],
                                         after_chunk=after_chunk)
    await runtime.run_agent(max_turns=3)
    second = model.inputs[1]["messages"]
    assert {"role": "assistant", "content": "已流出的正文"} in second
    assert second.count({"role": "user", "content": instruction}) == 1
    assert runtime.applied_instructions == {"followup"}
    assert len(model.inputs) == 2


@pytest.mark.asyncio
async def test_instruction_during_tool_execution_preserves_tool_response_order(make_runtime):
    instruction = "把区间明确写为 2026-01-02 至 2026-02-03"

    async def invoke(args):
        assert runtime.stages["root"] == "tool_execution"
        runtime.instruct(instruction, "tool-boundary")
        return ToolResult(status="ok", kind="control", data=args)

    tool = control_tool("fixture_read", invoke)
    runtime, model, _events = make_runtime([
        tool_turn(("read", tool.name, {"value": "已获取"})), text_turn("完成")], tools={tool.name: tool})
    await runtime.run_agent()
    second = model.inputs[1]["messages"]
    result_index = next(index for index, item in enumerate(second) if item.get("tool_call_id") == "read")
    assert second[result_index + 1] == {"role": "user", "content": instruction}


def test_loop_stays_small_and_does_not_import_retired_answer_patches():
    source = Path(inspect.getfile(loop)).read_text(encoding="utf-8")
    assert len(source.splitlines()) <= 250
    forbidden = {"completeness", "grounding", "presentation", "fact_answer", "permissions", "agent2", "tools"}
    for node in ast.walk(ast.parse(source)):
        names = [node.module or ""] if isinstance(node, ast.ImportFrom) else (
            [alias.name for alias in node.names] if isinstance(node, ast.Import) else [])
        assert all(not forbidden.intersection(name.split(".")) for name in names)


@pytest.mark.asyncio
async def test_last_turn_advertises_all_staged_artifact_markers(make_runtime):
    chart = {"artifact_id": "chart_123456789abcdef0", "kind": "chart", "title": "走势"}
    svg = {"artifact_id": "svg_123456789abcdef0", "kind": "svg", "title": "机制"}
    runtime, model, _events = make_runtime([text_turn("完成")])
    runtime.data.add_artifact(chart, owner_agent_id="root", turn_index=1, call_index=0)
    runtime.data.add_artifact(svg, owner_agent_id="root", turn_index=1, call_index=1)

    await runtime.run_agent(max_turns=1)

    final_message = model.inputs[0]["messages"][-1]["content"]
    assert "[[artifact:chart_123456789abcdef0]]" in final_message
    assert "[[artifact:svg_123456789abcdef0]]" in final_message
    assert final_message.index("chart_123456789abcdef0") < final_message.index("svg_123456789abcdef0")


@pytest.mark.asyncio
async def test_explicit_marker_excludes_earlier_and_later_unreferenced_drafts(make_runtime):
    selected = {"artifact_id": "svg_123456789abcdef0", "kind": "svg"}
    runtime, model, events = make_runtime([text_turn("开头。[[artifact:svg_123456789abcdef0]]结尾。")])
    runtime.data.add_artifact({"artifact_id": "chart_123456789abcdef0"}, turn_index=2)
    runtime.data.add_artifact(selected, turn_index=1)
    runtime.data.add_artifact({"artifact_id": "table_123456789abcdef0"}, turn_index=0)
    await runtime.run_agent()
    assert model.inputs[0]["tools"] and "[[artifact:svg_123456789abcdef0]]" in model.inputs[0]["messages"][-1]["content"]
    assert runtime.data.snapshot()["artifacts"] == [selected]
    assert [payload["artifact"] for kind, payload, _ in events if kind == "artifact.ready"] == [selected]


@pytest.mark.asyncio
async def test_resumed_transcript_receives_queued_instruction_once(make_runtime):
    runtime, model, _events = make_runtime([text_turn("补充答复")])
    transcript = [{"role": "system", "content": "原始系统"}, {"role": "assistant", "content": "已交付正文"}]
    runtime.instruct("新要求保留原文", "queued")
    await loop.run(runtime, loop.AgentSpec(), "继续交付", transcript=transcript)
    assert model.inputs[0]["messages"].count({"role": "user", "content": "新要求保留原文"}) == 1
    assert runtime.applied_instructions == {"queued"}


@pytest.mark.asyncio
async def test_last_turn_keeps_instruction_for_delivery_continuation(make_runtime):
    async def after_chunk(turn, chunk):
        runtime.instruct("最后一轮到达的要求", "late")
    runtime, _model, _events = make_runtime([text_turn("原答复")], after_chunk=after_chunk)
    await runtime.run_agent(max_turns=1)
    assert runtime.drain("root") == [{"role": "user", "content": "最后一轮到达的要求"}]


@pytest.mark.asyncio
async def test_terminal_turn_only_executes_the_advertised_submission(make_runtime):
    invoked = []

    def handle(args):
        invoked.append(args["value"])
        return ToolResult(status="ok", kind="control", data=args)

    tools = {name: control_tool(name, handle) for name in ("lookup", "submit_review")}
    runtime, model, _ = make_runtime([tool_turn(
        ("a", "lookup", {"value": "extra"}), ("b", "submit_review", {"value": "done"}),
    )])
    spec = loop.AgentSpec(max_turns=1, tools=tools, terminal_tools=("submit_review",))
    outcome = await loop.run(runtime, spec, "核查")
    assert [tool["function"]["name"] for tool in model.inputs[0]["tools"]] == ["submit_review"]
    assert invoked == ["done"]
    assert outcome["stopped"] == "completed"


@pytest.mark.asyncio
async def test_artifact_progress_rolls_back_and_length_continues_the_same_marker(make_runtime):
    chart = {"artifact_id": "chart_123456789abcdef0", "kind": "chart", "title": "收盘价"}
    marker = f"[[artifact:{chart['artifact_id']}]]"
    progress = [text_turn("先看图" + marker)[0], *tool_turn(("plan", "update_plan", {"steps": []}))]
    runtime, model, events = make_runtime([progress, text_turn("前段" + marker[:12], finish="length"),
        text_turn(marker[12:] + "后段[[artifact:chart_1111111111111111]]")])
    runtime.data.add_artifact(chart)
    runtime.data.add_artifact({"artifact_id": "table_2222222222222222", "title": "未引用表"})
    result = await runtime.run_agent()
    assert result["summary"] == runtime.root_content == "前段\n\n后段"
    assert runtime.unknown_artifact_refs == ["chart_1111111111111111"]
    assert runtime.data.published_artifacts() == [chart]
    assert model.inputs[2]["messages"][-2]["content"] == "前段" + marker[:12]
    placements = [payload["block_id"] for kind, payload, _ in events if kind == "artifact.ready"]
    finishes = [payload for kind, payload, _ in events if kind == "content.block_finished"]
    assert len(set(placements)) == 2
    assert [item["content_phase"] for item in finishes if item["block_id"] in placements] == ["progress", "answer"]
    assert [item["content_phase"] for item in finishes] == ["progress", "progress", "answer", "answer", "answer"]


@pytest.mark.asyncio
async def test_no_marker_fallback_is_root_only_in_call_order_after_text(make_runtime, monkeypatch):
    runtime, model, events = make_runtime([])
    handle = runtime.data.record("run_analysis_code", {}, [{"date": "一月", "a": 1, "b": 2}])
    runtime.data.add_artifact({"artifact_id": "table_2222222222222222"}, owner_agent_id="child")
    chart = {"handle": handle, "chart_type": "line", "x": "date"}
    model.turns = [tool_turn(*[(key, "render_chart", {**chart, "title": key, "series": [{"field": key}]})
                               for key in ("a", "b")]), text_turn("对比结果")]
    rendered = asyncio.Event()
    render = runtime.registry._artifact

    async def render_b_first(args, agent_id):
        if args["title"] == "a":
            await asyncio.wait_for(rendered.wait(), timeout=2)
        result = await render(args, agent_id)
        rendered.set()
        return result

    monkeypatch.setattr(runtime.registry, "_artifact", render_b_first)
    await runtime.run_agent()
    assert [item["title"] for item in runtime.data.artifacts[1:]] == ["b", "a"]
    assert [item["title"] for item in runtime.data.published_artifacts()] == ["a", "b"]
    assert [kind for kind, _, _ in events if kind in {"content.delta", "artifact.ready"}] == [
        "content.delta", "artifact.ready", "artifact.ready"]
    for kind, payload, _ in events:
        if kind == "tool.result":
            assert "data" not in payload["output_preview"] and payload["display"]["rows"] == []
            assert payload["output_preview"]["artifact_id"] in str(model.inputs[1]["messages"])


@pytest.mark.asyncio
async def test_spawn_agents_returns_child_ids_for_root_placement_only(make_runtime):
    runtime, model, events = make_runtime([])
    handle = runtime.data.record("run_analysis_code", {}, [{"close": 42}])
    model.turns = [tool_turn(("render", "render_table", {"handle": handle, "columns": ["close"], "title": "收盘价"})),
                   text_turn("已生成表格")]
    result = await runtime.registry._spawn_agents({"tasks": [
        {"role": "technical_agent", "task": "制表", "handles": [handle]}]})
    child = result.data["agents"][0]
    artifact_id = runtime.data.artifacts[0]["artifact_id"]
    assert result.data["artifact_ids"] == child["artifact_ids"] == [artifact_id]
    assert artifact_id in runtime.registry.model_text(result, 1000)
    assert runtime.data.artifact_meta[artifact_id]["owner_agent_id"] == child["agent_id"]
    assert not any(kind == "artifact.ready" for kind, _, _ in events)
    model.turns.append(text_turn(f"收盘价如下。[[artifact:{artifact_id}]]"))
    await runtime.run_agent()
    assert [owner for kind, _, owner in events if kind == "artifact.ready"] == ["root"]
    assert runtime.data.published_artifacts() == runtime.data.artifacts


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["timeout", "budget", "cancelled", "max_turns"])
async def test_interrupted_partial_marker_is_flushed_and_finished(make_runtime, reason):
    async def interrupt(_turn, index):
        if index == 0 and reason != "max_turns":
            raise {"timeout": TimeoutError(), "budget": CapacityExceeded("run_token_budget_exhausted"),
                   "cancelled": asyncio.CancelledError()}[reason]

    chart = {"artifact_id": "chart_123456789abcdef0", "kind": "chart", "title": "量价"}
    prefix = f"正文[[artifact:{chart['artifact_id']}]]后段[[artif"
    runtime, _, events = make_runtime([text_turn(prefix, finish="length")], after_chunk=interrupt)
    runtime.data.add_artifact(chart)
    if reason == "max_turns":
        result = await runtime.run_agent(max_turns=1)
        assert result["summary"] == runtime.root_content
    else:
        with pytest.raises((TimeoutError, CapacityExceeded, asyncio.CancelledError)):
            await runtime.run_agent()
    assert runtime.root_content == "正文\n\n后段[[artif"
    assert runtime.data.published_artifacts() == [chart]
    assert "".join(payload["delta"] for kind, payload, _ in events if kind == "content.delta") == "正文后段[[artif"
    incomplete = {payload["block_id"] for kind, payload, _ in events
                  if kind == "content.block_finished" and payload["completion_status"] == "incomplete"}
    assert len(incomplete) == 3
    assert events[-1][0] == "content.block_finished" and events[-1][1]["completion_status"] == "incomplete"
