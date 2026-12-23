"""原生图解工具的授权、脱敏、数值绑定、草稿修正与图文交付。"""
import hashlib
import json
import re

import pytest
import pytest_asyncio

from backend.agent_runtime.context import dumps
from backend.agent_runtime.envelope import Source, ToolResult, to_model, to_ui
from backend.agent_runtime.events import AnswerStream
from backend.agent_runtime.verifier import review_answer
from backend.tests.test_agent_runtime import call, execute, finish, runtime


CONCEPT = {
    "title": "利率传导", "alt": "实际利率下降，持有黄金的机会成本降低", "caption": "其他条件相同",
    "svg": '<svg viewBox="0 0 480 120" width="480"><text x="10" y="60">实际利率下降 → 机会成本降低</text></svg>',
}


@pytest_asyncio.fixture
async def session(tmp_path):
    rt, events = runtime(tmp_path, [])
    try:
        yield rt, events
    finally:
        await rt.close()


def tool_message(rt, call_id):
    return next(message["content"] for message in rt.model.inputs[-1]
                if message.get("role") == "tool" and message["tool_call_id"] == call_id)


def artifact_id(rt, call_id):
    return re.search(r"(?:chart|svg)_[0-9a-f]{16}", tool_message(rt, call_id)).group()


@pytest.mark.asyncio
async def test_concept_svg_stages_rebuilt_xml_and_only_previews_metadata(session):
    rt, events = session
    result = await execute(rt, "render_svg", CONCEPT)
    assert result.status == "ok" and result.kind == "visual"
    artifact, = rt.data.fallback_stageable_artifacts()
    assert rt.data.published_artifacts() == [] and rt.data.snapshot()["artifacts"] == []
    assert artifact["version"] == 1 and artifact["kind"] == "svg"
    assert artifact["dataset_refs"] == artifact["source_refs"] == []
    data = artifact["data"]
    assert "实际利率下降" in data["svg"] and 'width="480"' not in data["svg"]
    assert data["alt"] == CONCEPT["alt"] and data["caption"] == CONCEPT["caption"]
    identity = dumps([CONCEPT["title"], data["svg"], []]).encode()
    assert artifact["artifact_id"] == "svg_" + hashlib.sha256(identity).hexdigest()[:16]
    preview = {"title": CONCEPT["title"], "bindings_keys": [], "view_box": "0 0 480 120",
               "node_count": 2, "svg_bytes": len(data["svg"].encode())}
    assert result.data == {**preview, "artifact_id": artifact["artifact_id"], "kind": "svg"}
    assert [kind for kind, _, _ in events] == ["tool.started", "tool.result"]
    inputs = {"title": CONCEPT["title"], "alt": CONCEPT["alt"], "bindings_keys": [],
              "svg_bytes": len(CONCEPT["svg"].encode())}
    assert all(payload["inputs"] == inputs for _, payload, _ in events)
    assert events[-1][1]["output_preview"] == {**preview, "alt": CONCEPT["alt"]}
    display = events[-1][1]["display"]
    assert display["title"] == "绘制图解" and display["target"] == CONCEPT["title"]
    assert "0 0 480 120" in display["summary"] and "2 个节点" in display["summary"]
    assert "<svg" not in dumps([events, rt.registry.attempts, to_ui(result), rt.registry.model_text(result, 1000)])


@pytest.mark.asyncio
async def test_binding_reads_authorized_rows_and_unions_sources_for_review(session):
    rt, events = session
    shared = Source(title="行情", url="https://example.test/price")
    note = rt.data.record("fetch_url_content", {}, {"content": "收盘摘要"}, envelope=ToolResult(
        status="ok", kind="document", sources=[Source(title="公告", url="https://example.test/report"), shared]))
    prices = rt.data.record("get_stock_historical_data", {"ticker": "QQQ"}, {
        "currency": "USD", "rows": [{"date": "2026-12-21", "close": 650, "ma": 640},
                                    {"date": "2026-12-22", "close": 669.19, "ma": None}]},
        envelope=ToolResult(status="ok", kind="series", sources=[shared]))
    args = {"title": "收盘概览", "alt": "收盘价与均线", "caption": "美元计价", "data_refs": [note, note],
            "svg": '<svg viewBox="0 0 480 120"><text>收盘 {{close}}<tspan>均线 {{ma}}</tspan></text></svg>',
            "bindings": {"ma": {"handle": prices, "field": "ma", "row": {"match": {"date": "2026-12-22"}}},
                         "close": {"handle": prices, "field": "close", "row": "latest", "format": "currency", "decimals": 2}}}
    result = await execute(rt, "render_svg", args)
    assert result.status == "ok" and result.data["bindings_keys"] == ["close", "ma"]
    artifact, = rt.data.artifacts
    assert "收盘 $669.19" in artifact["data"]["svg"] and "均线 —" in artifact["data"]["svg"]
    assert artifact["dataset_refs"] == [note, prices] and artifact["source_refs"] == ["1", "2"]
    assert rt.registry.metadata(result) == {"handles": [note, prices], "source_refs": ["1", "2"]}
    assert events[-1][1]["source_refs"] == ["1", "2"]
    assert "<svg" not in dumps(events) and "{{close}}" not in dumps(events)

    rt.data.mark_artifact_published(artifact["artifact_id"])
    await execute(rt, "render_svg", CONCEPT)
    rt.model.turns = [call("submit_review", {"verdict": "pass", "findings": [], "coverage": []})]
    review = await review_answer(rt, "收盘概览见图。")
    assert review["status"] == "completed"
    task = json.loads(rt.model.inputs[-1][-1]["content"])
    assert task["artifacts"] == [{"artifact_id": artifact["artifact_id"], "kind": "svg", "title": args["title"],
                                  "alt": args["alt"], "caption": args["caption"],
                                  "dataset_refs": [note, prices], "source_refs": ["1", "2"]}]


@pytest.mark.asyncio
@pytest.mark.parametrize("via_binding", [True, False])
async def test_strict_selection_checks_both_handle_paths_before_reading(session, via_binding):
    rt, events = session
    selected = rt.data.record("get_stock_price", {}, {"price": 10})
    other = rt.data.record("get_stock_price", {}, {"price": 21})
    rt.ui_context = {"strict_selection": True, "selection": {"id": selected}}
    args = {**CONCEPT, "data_refs": [selected if via_binding else other],
            "bindings": {"price": {"handle": other if via_binding else selected, "field": "price"}}}
    result = await execute(rt, "render_svg", args)
    assert result.error.code == "selection_scope_violation"
    assert rt.data.artifacts == [] and events[-1][1]["data_refs"] == []
    assert other not in dumps(events) and "<svg" not in dumps(events)


@pytest.mark.asyncio
@pytest.mark.parametrize(("svg", "code"), [
    ('<svg viewBox="0 0 320 120"><script>alert(1)</script></svg>', "svg_forbidden_tag"),
    ('<svg viewBox="0 0 320 120" onload="alert(1)"/>', "svg_forbidden_event_handler"),
    ('<svg viewBox="0 0 320 120"><foreignObject/></svg>', "svg_forbidden_tag"),
    ('<!ENTITY example "x"><svg viewBox="0 0 320 120"/>', "svg_forbidden_xml_declaration"),
    ('<svg viewBox="0 0 320 120"><image href="https://example.test/image"/></svg>', "svg_forbidden_tag"),
    ('<svg viewBox="0 0 320 120"><use id="a" href="#a"/></svg>', "svg_use_cycle"),
    ('<svg/>', "svg_invalid_viewbox"),
])
async def test_blocked_svg_returns_structured_retry_diagnostics_without_process_xml(session, svg, code):
    rt, events = session
    result = await execute(rt, "render_svg", {**CONCEPT, "svg": svg})
    assert result.status == "error" and result.kind == "visual" and result.error.retryable
    assert result.error.code == "svg_validation_failed" and result.error.suggestion
    diagnostics = json.loads(to_model(result, 2000).split("结构化诊断：")[1])
    assert diagnostics == result.data
    first = diagnostics["violations"][0]
    assert first["code"] == code and first["path"] and first["detail"]
    assert rt.data.artifacts == [] and [event[0] for event in events] == ["tool.started", "tool.failed"]
    assert events[-1][1]["output_preview"]["violations"][0]["code"] == code
    assert "<svg" not in dumps(events) and "alert(1)" not in dumps(events)


@pytest.mark.asyncio
async def test_binding_errors_and_undeclared_placeholders_are_retryable_and_bounded(session):
    rt, events = session
    ref = rt.data.record("get_stock_price", {}, {"price": 10})
    args = {**CONCEPT, "svg": '<svg viewBox="0 0 320 120"><text>{{close}}</text></svg>'}
    missing = await execute(rt, "render_svg", args)
    assert missing.error.code == "svg_binding_unresolved" and missing.error.retryable
    assert "{{close}}" in to_model(missing, 1000)
    bindings = {f"field{i}": {"handle": ref, "field": "missing"} for i in range(12)}
    result = await execute(rt, "render_svg", {**args, "bindings": bindings})
    assert result.error.code == "svg_binding_unresolved" and result.error.retryable
    assert [item["path"] for item in result.data["violations"]] == [f"bindings.field{i}" for i in range(10)]
    extended = result.model_copy(update={"data": {"violations": result.data["violations"] * 2}})
    assert json.loads(to_model(extended, 4000).split("结构化诊断：")[1]) == result.data
    assert rt.data.artifacts == [] and "<svg" not in dumps(events)


@pytest.mark.asyncio
async def test_invalid_optional_data_refs_return_recovery_handles_and_allow_retry(session):
    rt, events = session
    valid = rt.data.record("get_stock_price", {}, {"price": 10})

    failed = await execute(rt, "render_svg", {**CONCEPT, "data_refs": ["h_missing", valid]})

    assert failed.status == "error"
    assert failed.error.code == "dataset_not_found_in_this_run"
    assert failed.error.retryable
    assert failed.data == {
        "invalid_data_refs": ["h_missing"],
        "available_handles": [valid],
        "retry": {"action": "remove_invalid_data_refs", "remove": ["h_missing"], "preserve_bindings": True},
    }
    assert "h_missing" in to_model(failed, 3000)
    assert rt.data.artifacts == []

    retried = await execute(rt, "render_svg", {**CONCEPT, "data_refs": [valid]})

    assert retried.status == "ok"
    assert rt.data.artifacts[0]["dataset_refs"] == [valid]
    assert [event[0] for event in events] == ["tool.started", "tool.failed", "tool.started", "tool.result"]


@pytest.mark.asyncio
async def test_model_recovers_invalid_refs_without_exposing_unselected_handles_or_losing_bindings(session):
    rt, events = session
    prices = rt.data.record("get_stock_price", {}, {"price": 10})
    hidden = rt.data.record("get_stock_price", {}, {"price": 20})
    failed = rt.data.record("get_stock_price", {}, {"status": "error"})
    rt.ui_context = {"strict_selection": True, "selections": [{"id": prices}, {"id": failed}]}
    args = {**CONCEPT, "data_refs": ["h_missing", prices, failed],
            "svg": '<svg viewBox="0 0 480 120"><text>{{close}}</text></svg>',
            "bindings": {"close": {"handle": prices, "field": "price"}}}

    def recover():
        feedback = tool_message(rt, "invalid")
        assert "dataset_not_found_in_this_run" in feedback and hidden not in feedback
        details = json.loads(feedback.split("结构化诊断：")[1])
        assert details["available_handles"] == [prices]
        assert details["invalid_data_refs"] == ["h_missing", failed]
        retry = details["retry"]
        assert retry["action"] == "remove_invalid_data_refs" and retry["preserve_bindings"]
        valid = [ref for ref in args["data_refs"] if ref not in retry["remove"]]
        yield from call("render_svg", {**args, "data_refs": valid}, "fixed")

    def answer():
        yield from finish(f"修正后的图解。\n\n[[artifact:{artifact_id(rt, 'fixed')}]]\n\n图中数值来自行情。")

    rt.model.turns = [call("render_svg", args, "invalid"), recover(), answer()]
    assert (await rt.run_agent())["stopped"] == "completed"
    artifact, = rt.data.published_artifacts()
    assert artifact["dataset_refs"] == [prices] and ">10<" in artifact["data"]["svg"]
    assert [kind for kind, _, _ in events if kind in {"tool.failed", "tool.result", "artifact.ready"}] == [
        "tool.failed", "tool.result", "artifact.ready"]


@pytest.mark.asyncio
async def test_svg_schema_and_utf8_budgets_redact_even_before_invocation(session):
    rt, events = session
    tool = rt.registry.available("root", "research_lead")["render_svg"]
    for invalid in ({"title": ""}, {"title": "图" * 201}, {"alt": ""}, {"alt": "图" * 401},
                    {"caption": "图" * 401}, {"svg": ""}, {"svg": "x" * 65537}, {"data_refs": ["h"] * 17},
                    {"bindings": {"x": {"handle": "h"}}}, {"bindings": {"x": {"handle": "h", "field": "x", "row": "last"}}}):
        with pytest.raises(ValueError, match="invalid_tool_arguments"):
            tool.validate({**CONCEPT, **invalid})

    def large_svg(size):
        return '<svg viewBox="0 0 320 120"><desc>' + "图" * size + '</desc></svg>'

    valid = await execute(rt, "render_svg", {**CONCEPT, "svg": large_svg(10_000)})
    assert valid.status == "ok" and valid.data["svg_bytes"] > 24_000
    large = await execute(rt, "render_svg", {**CONCEPT, "svg": large_svg(22_000)})
    assert large.data["violations"][0]["code"] == "svg_too_large"
    over_budget = await execute(rt, "render_svg", {**CONCEPT, "svg": large_svg(27_000)})
    assert over_budget.error.code == "tool_arguments_too_large"
    invalid = await execute(rt, "render_svg", {**CONCEPT, "alt": ""})
    assert invalid.error.code == "invalid_tool_arguments" and "argument_schema" in invalid.data
    assert events[-1][1]["inputs"] == events[-1][1]["output_preview"] == {}
    await execute(rt, "render_svg", {**CONCEPT, "title": "<svg/>", "alt": "<svg/>"})
    assert "<svg" not in dumps([events, rt.registry.attempts])


@pytest.mark.asyncio
async def test_model_uses_violations_to_replace_draft_only_after_success(session):
    rt, events = session

    def invalid_redraw():
        yield from call("render_svg", {**CONCEPT, "svg": '<svg viewBox="0 0 320 120"><script/></svg>',
                                      "replaces_artifact_id": artifact_id(rt, "draft")}, "bad")

    def corrected_redraw():
        draft_id = artifact_id(rt, "draft")
        assert rt.data.artifact_meta[draft_id]["lifecycle"] == "staged"
        violation = json.loads(tool_message(rt, "bad").split("结构化诊断：")[1])["violations"][0]
        assert violation["code"] == "svg_forbidden_tag" and violation["path"] == "/svg/script[0]"
        yield from call("render_svg", {**CONCEPT, "replaces_artifact_id": draft_id}, "fixed")

    rt.model.turns = [call("render_svg", {**CONCEPT, "title": "草稿"}, "draft"),
                      invalid_redraw(), corrected_redraw(), finish("传导路径见图。")]
    assert (await rt.run_agent())["stopped"] == "completed"
    draft, fixed = rt.data.artifacts
    assert rt.data.artifact_meta[draft["artifact_id"]]["lifecycle"] == "superseded"
    assert rt.data.artifact_meta[fixed["artifact_id"]]["supersedes"] == draft["artifact_id"]
    assert rt.data.published_artifacts() == [fixed]
    assert [payload["artifact"] for kind, payload, _ in events if kind == "artifact.ready"] == [fixed]


@pytest.mark.asyncio
async def test_revision_stages_svg_without_modifying_published_version(session):
    rt, _ = session
    original = await execute(rt, "render_svg", CONCEPT)
    original_id = original.data["artifact_id"]
    rt.data.mark_artifact_published(original_id)
    rt.revision_stream = AnswerStream(rt, revision=True)
    replacement = await execute(rt, "render_svg", {**CONCEPT, "title": "修订图", "replaces_artifact_id": original_id},
                                agent_id="report_revision")
    assert rt.revision_stream.data.artifact_meta[original_id]["lifecycle"] == "superseded"
    assert rt.revision_stream.data.artifact_meta[replacement.data["artifact_id"]]["lifecycle"] == "staged"
    assert rt.data.published_artifacts() == rt.data.artifacts and len(rt.data.artifacts) == 1


@pytest.mark.asyncio
async def test_native_loop_places_chart_and_svg_between_three_text_blocks(session):
    rt, events = session
    ref = rt.data.record("get_stock_historical_data", {"ticker": "GLD"},
                         {"rows": [{"date": "2026-12-21", "close": 100}, {"date": "2026-12-22", "close": 102}]})
    chart = {"handle": ref, "title": "收盘走势", "chart_type": "area", "x": "date", "series": [{"field": "close"}]}

    def answer():
        chart_id, svg_id = artifact_id(rt, "chart"), artifact_id(rt, "diagram")
        yield from finish(f"先看走势。\n\n[[artifact:{chart_id}]]\n\n再看机制。\n\n[[artifact:{svg_id}]]\n\n仍有其他影响因素。")

    rt.model.turns = [call("render_chart", chart, "chart"), call("render_svg", CONCEPT, "diagram"), answer()]
    outcome = await rt.run_agent()
    assert outcome["summary"] == rt.root_content == "先看走势。\n\n再看机制。\n\n仍有其他影响因素。"
    blocks = list(rt.answer_stream.blocks.values())
    assert [block.get("artifact", {}).get("kind", block["kind"]) for block in blocks] == [
        "text", "chart", "text", "svg", "text"]
    assert all(block["content_phase"] == "answer" for block in blocks)
    assert rt.data.published_artifacts() == [blocks[1]["artifact"], blocks[3]["artifact"]]
    assert "<svg" not in dumps([payload for kind, payload, _ in events if kind.startswith("tool.")])


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_svg", [
    '<svg viewBox="0 0 480 120"><text x="10" y="60">QQQ 收盘价 $669.19</text></svg>',
    '<svg viewBox="0 0 480 120"><text x="10" y="60">QQQ 收盘价 512.40</text></svg>',
    '<svg viewBox="0 0 480 120"><text x="10" y="60">近期涨幅 +12.5%</text></svg>',
    '<svg viewBox="0 0 480 120"><text x="10" y="60">降息 50 bps 传导</text></svg>',
])
async def test_render_svg_rejects_unbound_financial_literals_without_bindings(session, bad_svg):
    """P1-5 回归：未绑定资料句柄的虚构金融数值必须被服务端拒绝，不产生产物。"""
    rt, _ = session
    result = await execute(rt, "render_svg", {**CONCEPT, "svg": bad_svg})
    assert result.status == "error" and result.error.retryable
    assert result.error.code == "svg_unbound_numeric_literal"
    assert result.data["violations"][0]["code"] == "svg_unbound_numeric_literal"
    assert rt.data.artifacts == []


@pytest.mark.asyncio
async def test_render_svg_data_annotated_mode_requires_bindings_while_concept_allows_step_numbers(session):
    """P1-5 回归：data_annotated 模式强制 bindings；纯概念图允许步骤/维度/角度等非金融数字。"""
    rt, _ = session
    missing_bindings = await execute(rt, "render_svg", {**CONCEPT, "diagram_mode": "data_annotated"})
    assert missing_bindings.status == "error"
    assert missing_bindings.error.code == "svg_binding_required"
    assert rt.data.artifacts == []

    concept_ok = await execute(rt, "render_svg", {
        **CONCEPT,
        "diagram_mode": "conceptual",
        "svg": '<svg viewBox="0 0 480 160"><text x="20" y="40">1. 迎角 15° 产生升力</text><text x="20" y="90">Transformer 6层编码器 · 2026年架构示意</text></svg>',
    })
    assert concept_ok.status == "ok"
    assert len(rt.data.artifacts) == 1

