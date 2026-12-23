"""信封的结果协议和预算合同；合成值只用于单元测试，不是市场录制。"""
from copy import deepcopy
import json

import pytest
from pydantic import ValidationError

from backend.agent_runtime.adapters import adapt_result
from backend.agent_runtime.context import tokens
from backend.agent_runtime.envelope import Source, ToolError, ToolResult, to_model, to_ui


@pytest.mark.parametrize("kind", ["quote", "series", "table", "news", "document", "computation", "chart", "control"])
def test_every_registered_kind_roundtrips_without_changing_payload(kind):
    data = {"protocol_sample": True, "rows": [{"value": None}, {"value": -12.125}]}
    result = ToolResult(status="ok", kind=kind, data=data, sources=[Source(title="协议样本来源")])
    restored = ToolResult.model_validate_json(result.model_dump_json())
    assert restored.data == data and restored.sources[0].title == "协议样本来源"
    assert restored.kind == kind


def test_error_requires_structured_error_and_ok_cannot_carry_one():
    with pytest.raises(ValidationError):
        ToolResult(status="error", kind="quote")
    with pytest.raises(ValidationError):
        ToolResult(status="ok", kind="quote", error=ToolError(code="fixture_error", user_message="协议样本", retryable=False))


def test_result_collections_are_not_shared_between_instances():
    first = ToolResult(status="ok", kind="control")
    second = ToolResult(status="ok", kind="control")
    first.notes.append("协议样本")
    first.sources.append(Source(title="协议来源"))
    assert second.notes == second.sources == []


@pytest.mark.parametrize("budget", [1, 10, 64, 300, 1000])
@pytest.mark.parametrize("kind", ["quote", "series", "table", "news", "document", "computation", "chart", "control"])
def test_model_projection_never_exceeds_the_token_budget(kind, budget):
    data = {"rows": [{"value": index, "description": "协议预算样本" * 30} for index in range(40)],
            "content": "协议正文。\n" * 400, "currency": "fixture-unit"}
    result = ToolResult(status="ok", kind=kind, data=data, notes=["协议备注"])
    before = deepcopy(result.model_dump())
    text = to_model(result, budget, handle="arbitrary_data_ref", source_ids=[1])
    assert tokens(text) <= budget
    assert result.model_dump() == before


def test_long_table_has_real_counts_and_recoverable_handle():
    result = ToolResult(status="ok", kind="series", data={"rows": [{"time": str(i), "close": i + 0.125} for i in range(100)]})
    text = to_model(result, 300, handle="dataset_original")
    assert "共 100 行" in text and "已显示" in text
    assert "dataset_original" in text and "read_data" in text
    assert len(result.data["rows"]) == 100


def test_table_headers_keep_declared_units_and_original_signed_values():
    result = ToolResult(status="ok", kind="table", data={"rows": [{"eps": -1.25, "revenue": 12.125}],
                         "column_units": {"eps": "USD/shares", "revenue": "USD"}})
    text = to_model(result, 300)
    assert "eps (USD/shares)" in text and "revenue (USD)" in text
    assert "-1.25" in text and "12.125" in text
    assert result.data["rows"] == [{"eps": -1.25, "revenue": 12.125}]


def test_integer_and_legacy_source_numbers_are_preserved():
    result = ToolResult(status="ok", kind="document", data="协议正文", sources=[Source(title="来源一"), Source(title="来源二")])
    text = to_model(result, 300, source_ids=[1, "Slegacy"])
    assert "[1]" in text and "[Slegacy]" in text


@pytest.mark.parametrize("budget", [64, 300, 1000])
def test_document_read_cursor_advances_only_by_delivered_chinese_characters(budget):
    content = '中文原文包含"引号"与换行。\n' * 400
    raw = {"content": content, "offset": 137, "total_chars": len(content) + 1000,
           "next_offset": 137 + len(content), "has_more": True, "data_ref": "original_document"}
    result = ToolResult(status="ok", kind="document", data=deepcopy(raw))
    text = to_model(result, budget, handle="original_document")
    payload = json.loads(text.split("\n\n")[-1])
    assert payload["content"] == content[:len(payload["content"])]
    assert payload["next_offset"] == 137 + len(payload["content"])
    assert payload["has_more"] == (payload["next_offset"] < raw["total_chars"])
    assert payload["next_offset"] < raw["next_offset"]
    assert tokens(text) <= budget and result.data == raw


def test_complete_document_page_preserves_cursor_without_extra_truncation():
    raw = {"content": "最后一页。", "offset": 12, "total_chars": 17, "next_offset": 17, "has_more": False}
    result = ToolResult(status="ok", kind="document", data=deepcopy(raw))
    payload = json.loads(to_model(result, 300).split("\n\n")[-1])
    assert payload == raw and result.data == raw


def test_error_projection_does_not_display_untrusted_exception_payload():
    result = adapt_result("get_stock_price", {"status": "error", "error_code": "tool_provider_error", "message": "provider-secret-detail"})
    assert "provider-secret-detail" not in to_model(result, 300)
    assert "provider-secret-detail" not in str(to_ui(result, name="get_stock_price"))


def test_compute_failure_keeps_actionable_code_diagnostics_for_model_only():
    raw = {"status": "error", "error": "analysis_code_or_result_invalid", "logs": "private-job-log",
           "code_error": {"type": "TypeError", "message": "Object of type DataFrame is not JSON serializable",
                          "line": 3, "traceback": "private-traceback"}}
    result = adapt_result("run_analysis_code", raw)
    before = deepcopy(result.model_dump())
    projection = to_model(result, 1000)
    assert "TypeError" in projection and "DataFrame is not JSON serializable" in projection
    assert '"line":3' in projection
    assert "private-job-log" not in projection and "private-traceback" not in projection
    display = json.dumps(to_ui(result, name="run_python"), ensure_ascii=False)
    assert "DataFrame is not JSON serializable" not in display and "private-traceback" not in display
    assert result.model_dump() == before


@pytest.mark.parametrize("budget", [10, 64, 300])
def test_compute_diagnostic_projection_stays_bounded_without_changing_original(budget):
    result = adapt_result("run_analysis_code", {"status": "error", "error": "analysis_code_or_result_invalid",
        "code_error": {"type": "ValueError", "message": "invalid_valuation_assumptions" * 100, "line": 1}})
    before = deepcopy(result.model_dump())
    assert tokens(to_model(result, budget)) <= budget
    assert result.model_dump() == before


def test_ui_projection_exposes_kind_true_counts_and_bounded_rows():
    result = ToolResult(status="ok", kind="table", data={"rows": [{"value": i} for i in range(12)]})
    display = to_ui(result, name="render_table", arguments={"ticker": "FIXTURE"})
    assert display["kind"] == "table" and display["target"] == "FIXTURE"
    assert display["row_count"] == 12 and display["returned_rows"] == 6 and display["has_more"] is True
    assert len(result.data["rows"]) == 12


def test_control_labels_and_quote_fields_are_public_chinese_labels():
    control = to_ui(ToolResult(status="ok", kind="control", data={}), name="update_plan")
    assert control["title"] == "更新研究计划"
    quote = to_ui(ToolResult(status="ok", kind="quote", data={"data": {"price": 12.5, "currency": "fixture-unit"}}), name="get_quote")
    assert quote["title"] == "获取行情"
    assert {item["label"] for item in quote["key_facts"]} == {"价格", "货币"}


@pytest.mark.parametrize("status,extra,expected", [
    ("error", {"error_code": "tool_provider_error", "partial": True}, "error"),
    ("empty", {"missing_sources": ["BLS"]}, "empty"),
    ("ok", {"partial": True}, "partial"),
    ("ok", {"missing_sources": ["BLS", "", "BLS", None]}, "partial"),
    ("ok", {}, "fallback"),
])
def test_ui_status_priority_keeps_independent_facts(status, extra, expected):
    data = {"status": status, "provider": "stooq", "attempted_providers": ["yfinance", "stooq"],
            "quality": "trusted", "degraded": True, "delay_seconds": 0, **extra}
    display = to_ui(adapt_result("get_stock_price", data))
    assert display["status"] == status and display["ui_status"] == expected
    assert display["fallback_used"] is True and display["provider"] == "stooq"
    assert display["degraded_quality"] is False
    assert display["missing_sources"] == (["BLS"] if "missing_sources" in extra else [])


@pytest.mark.parametrize("fields", [
    {"degraded": True, "delay_seconds": 0}, {"quality": "degraded", "delay_seconds": 0},
    {"data": {"price": 100, "delay_seconds": None}},
    {"attempted_providers": ["tencent", "yfinance", "tencent"], "degraded": True},
])
def test_degraded_primary_never_implies_fallback(fields):
    data = {"source": "tencent", "attempted_providers": ["tencent"], "summary": "查询失败，已切换来源", **fields}
    display = to_ui(adapt_result("get_stock_price", data))
    assert display["ui_status"] == "done" and display["degraded_quality"] is True
    assert display["fallback_used"] is False and display["provider"] == "tencent"
