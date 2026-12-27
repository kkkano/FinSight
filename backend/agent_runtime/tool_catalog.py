"""内置工具的模型合同、处理函数和角色可见范围。"""
from __future__ import annotations

from typing import TYPE_CHECKING

from .analysis import CHART_RANGES, analysis_worker_available
from .envelope import ToolResult
from .profiles import AGENT_PROFILES
from .svg_sanitizer import MAX_SVG_BYTES
from .tool_spec import ToolSpec, schema

if TYPE_CHECKING:
    from .registry import ToolRegistry

SELECTION_TOOLS = frozenset({
    "fetch_url_content", "read_data", "run_python", "render_chart", "render_table", "render_svg",
    "load_skill", "spawn_agents", "update_plan", "mark_report",
})

# 主 Agent 默认收敛常驻高频核心工具；以下专项/低频工具通过 enable_tools 按需启用，
# 专业子代理仍按 AGENT_PROFILES 直接拥有各自所需工具。
DEFERRED_ROOT_TOOLS = frozenset({
    "data_api_search", "data_api_describe", "data_api_call",
    "get_local_market_filings",
    "get_sec_capital_allocation", "get_sec_risk_factors",
    "get_financial_statements", "get_eps_revisions", "get_earnings_call_transcripts",
    "get_technical_snapshot", "get_option_chain_metrics", "get_us_extended_hours",
    "get_price_window_metrics", "get_performance_comparison", "get_relative_strength",
    "get_market_benchmark_history", "analyze_historical_drawdowns", "get_factor_exposure",
    "get_insider_transactions", "get_institutional_holdings", "get_institution_holdings_by_ticker",
    "get_holdings_overlap", "get_finra_otc_activity",
    "get_event_calendar", "get_economic_events", "get_official_macro_releases",
    "get_fred_data", "get_market_sentiment", "get_news_sentiment",
    "get_authoritative_media_news", "score_news_source_reliability",
})


def available_tools(registry: ToolRegistry, agent_id: str, role: str, depth: int) -> dict[str, ToolSpec]:
    root = agent_id == "root" and depth == 0
    profile = AGENT_PROFILES.get(role) or AGENT_PROFILES.get(role + "_agent")
    allowed = set(profile.tools) if profile else set()
    if profile and profile.key in {"macro_agent", "price_agent"}:
        allowed.update({"data_api_search", "data_api_describe", "data_api_call"})
    enabled = set(getattr(registry, "_enabled_tools", ()) or ())
    if root:
        available = {
            name: spec for name, spec in registry.runtime.base_tools.items()
            if name not in DEFERRED_ROOT_TOOLS or name in enabled
        }
    else:
        available = {name: spec for name, spec in registry.runtime.base_tools.items() if name in allowed}

    string = {"type": "string", "minLength": 1}
    strings = {"type": "array", "items": string}
    table_selector = {"type": ["string", "null"]}
    replaces = string

    def add(name, description, fields, required, invoke, **options):
        available[name] = ToolSpec(name, description, schema(fields, required), invoke, enveloped=True, **options)

    add("read_data", "按句柄或 knowledge: 票据分页回读表/文档。",
        {"handle": string, "columns": strings, "table": table_selector, "offset": {"type": "integer", "minimum": 0},
         "limit": {"type": "integer", "minimum": 1, "maximum": 8000}}, ["handle"], registry._read_data)
    add("search_memory", "检索授权知识库与会话记忆，返回 document_id 供 read_data 回读。",
        {"query": {**string, "maxLength": 2000}, "entity": {**string, "maxLength": 20},
         "limit": {"type": "integer", "minimum": 1, "maximum": 12},
         "retry_of": {**string, "maxLength": 128}}, ["query"], registry._search_memory)
    if analysis_worker_available():
        add("run_python",
            "隔离执行 Python（pd/np/finsight；frames[handle]/get_frame(handle) 读表；结果赋给 result）。",
            {"code": {"type": "string", "minLength": 1, "maxLength": 16000},
             "handles": {**strings, "maxItems": 8},
             "retry_of": {**string, "maxLength": 128}}, ["code", "handles"], registry._run_python)
    add("render_chart", "按句柄真实数值出图（x 与 series.field 须为已有列）。",
        {"handle": string, "title": string, "chart_type": {"type": "string", "enum": [
             "line", "area", "bar", "stacked_bar", "pie", "donut", "scatter", "candlestick",
             "line_with_event_windows", "heatmap", "histogram", "drawdown", "payoff"]},
         "x": string, "y": string,
         "series": {"type": "array", "minItems": 1, "maxItems": 12,
             "items": schema({"field": string, "name": string, "unit": {"type": "string"},
                 "role": {"type": "string", "enum": ["primary", "indicator", "comparison", "benchmark", "reference"]}}, ["field"])},
         "default_range": {"type": "string", "enum": list(CHART_RANGES)},
         "renderer": {"type": "string", "enum": ["auto", "svg", "canvas"]}, "replaces_artifact_id": replaces,
         "scale": {"type": "string", "enum": ["linear", "log"]}, "table": table_selector,
         "annotations": {"type": "array", "maxItems": 50, "items": schema({"start": string, "end": string, "label": string}, ["start", "end"])}},
        ["handle", "title", "chart_type", "x", "series"], lambda args: registry._artifact(args, agent_id))
    add("render_table", "按句柄生成数据表（columns 须为已有列）。",
        {"handle": string, "columns": {**strings, "minItems": 1}, "title": string, "table": table_selector,
         "replaces_artifact_id": replaces},
        ["handle", "columns", "title"], lambda args: registry._artifact(args, agent_id, table=True))
    binding = schema({
        "handle": string, "field": string, "table": table_selector,
        "row": {"anyOf": [{"type": "string", "enum": ["latest", "first"]}, {"type": "integer"},
                          schema({"match": {"type": "object"}}, ["match"])]},
        "format": {"type": "string", "enum": ["raw", "number", "currency", "percent", "date"]},
        "decimals": {"type": "integer", "minimum": 0, "maximum": 6}, "currency": string,
    }, ["handle", "field"])
    add("render_svg",
        "绘制静态原理/传导图（viewBox SVG ≤64KiB，禁脚本/外链；conceptual 不写金融数字，data_annotated 用 {{key}}+bindings）。",
        {"title": {**string, "maxLength": 200}, "svg": {**string, "maxLength": MAX_SVG_BYTES},
         "alt": {**string, "maxLength": 400}, "caption": {"type": "string", "maxLength": 400},
         "diagram_mode": {"type": "string", "enum": ["conceptual", "data_annotated"]},
         "data_refs": {"type": "array", "items": {**string, "maxLength": 128}, "maxItems": 16},
         "bindings": {"type": "object", "additionalProperties": binding},
         "replaces_artifact_id": replaces},
        ["title", "svg", "alt"], lambda args: registry._render_svg(args, agent_id), max_args_bytes=80_000)
    add("load_skill", "读取研究方法全文。", {"name": {"type": "string", "enum": [item["id"] for item in registry.skills.catalog()]}},
        ["name"], lambda args: ToolResult(status="ok", kind="control", data=registry.skills.guidance(args["name"])["content"]))
    if root:
        deferred = sorted(
            name for name in registry.runtime.base_tools
            if name in DEFERRED_ROOT_TOOLS and name not in enabled
        )
        if deferred and not registry.runtime.ui_context.get("strict_selection"):
            enable_fn = getattr(
                registry,
                "_enable_tools",
                lambda args: ToolResult(status="ok", kind="control", data={"enabled": list(args.get("names") or [])}),
            )
            add("enable_tools",
                "按需启用专项工具（下轮即可调用：港A股公告、期权/技术面/回撤/因子、内部人/机构持仓、电话会、日历、宏观与免Key开放数据 data_api_*）。",
                {"names": {"type": "array", "minItems": 1, "maxItems": 10,
                           "items": {"type": "string", "enum": deferred}}},
                ["names"], enable_fn)
        from backend.config.settings import limits_settings
        roles = list(AGENT_PROFILES) + [key.removesuffix("_agent") for key in AGENT_PROFILES]
        add("spawn_agents", "并行委派独立子任务给专业代理，共享资料账本。",
            {"tasks": {"type": "array", "minItems": 1, "maxItems": limits_settings().model_concurrency,
                "items": schema({"role": {"type": "string", "enum": roles}, "task": {**string, "maxLength": 8000}, "handles": strings}, ["role", "task", "handles"])}},
            ["tasks"], registry._spawn_agents)
        add("propose_action", "提出自选增删确认卡，用户确认后执行。",
            {"kind": {"type": "string", "enum": ["watchlist.add", "watchlist.remove"]},
             "ticker": {**string, "pattern": "^[A-Za-z0-9.^:-]{1,24}$"}, "note": {"type": "string", "maxLength": 1000}},
            ["kind", "ticker"], registry._propose_action)
        add("update_plan", "仅 3 步以上复杂研究使用，简单问题不要调用；提交当前完整步骤清单，完成前须全部标为 completed。",
            {"steps": {"type": "array", "maxItems": 20, "items": schema({"title": {**string, "pattern": r"\S"},
                "status": {"type": "string", "enum": ["pending", "in_progress", "completed"]}}, ["title", "status"])},
             "followups": {"type": "array", "maxItems": 3, "items": {**string, "maxLength": 120}}},
            ["steps"], registry._update_plan)
        add("mark_report", "标记为报告产物并设标题。",
            {"title": {**string, "maxLength": 200}}, ["title"], registry._mark_report)
    if registry.runtime.ui_context.get("strict_selection"):
        return {name: spec for name, spec in available.items() if name in SELECTION_TOOLS}
    return available
