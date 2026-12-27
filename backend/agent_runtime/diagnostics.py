"""面向用户的有界调用详情与受控错误原因；不输出凭据或模型原始推理。"""
from __future__ import annotations

import json
import math
import re
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit


_PRIVATE = re.compile(r"api.?key|secret|password|authorization|cookie|access.?token|refresh.?token|signature|private.?key|reasoning_content|system_prompt|(?:^|[-_])(?:token|reasoning|reasoning_details)(?:$|[-_])", re.I)
_CREDENTIAL = re.compile(r"\b(?:sk-[A-Za-z0-9_-]{12,}|sb_secret_[A-Za-z0-9_-]+|Bearer\s+\S+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)", re.I)

TOOL_TITLES = {
    "discover_tools": "查找研究工具", "enable_tools": "准备研究工具", "read_evidence": "查看已取得的资料",
    "discover_skills": "查找研究技能", "use_skill": "应用研究技能", "read_document": "阅读资料原文",
    "get_current_datetime": "核对当前时间", "get_stock_price": "获取行情", "get_technical_snapshot": "计算技术指标",
    "get_company_news": "读取公司新闻", "get_earnings_estimates": "读取盈利预期", "get_eps_revisions": "读取盈利预期修正",
    "get_sec_company_facts_quarterly": "读取季度财报", "get_company_info": "读取公司资料",
    "get_stock_historical_data": "读取历史行情", "get_market_benchmark_history": "读取市场基准走势",
    "get_event_calendar": "查询事件日历", "get_earnings_call_transcripts": "阅读财报电话会",
    "get_local_market_filings": "读取公司公告", "get_financial_statements": "读取财务报表",
    "get_fred_data": "查询宏观数据", "get_economic_events": "查询经济事件", "get_official_macro_releases": "查询官方宏观发布",
    "get_market_sentiment": "查询市场情绪", "get_news_sentiment": "分析新闻情绪", "get_option_chain_metrics": "读取期权指标",
    "get_relative_strength": "计算相对强弱", "get_factor_exposure": "分析风险因子", "get_performance_comparison": "比较表现",
    "analyze_historical_drawdowns": "分析历史回撤", "search": "搜索公开资料", "fetch_url_content": "阅读网页",
    "search_knowledge": "检索知识库", "search_memory": "检索会话记忆", "read_selection": "阅读选中资料",
    "analyze_dataset": "计算数据指标", "run_analysis_code": "运行隔离计算", "render_chart": "绘制数据图表",
    "delegate_research": "委派专业研究", "await_agent_results": "等待专业研究结果", "send_agent_message": "与研究伙伴交流",
    "mark_report": "整理研究报告", "propose_action": "提出操作请求", "get_watchlist": "读取自选清单",
    "get_us_extended_hours": "读取盘前盘后行情", "get_finra_otc_activity": "读取场外成交数据",
    "inspect_dataset": "查看数据表格",
    "get_authoritative_media_news": "读取权威报道", "get_holdings_overlap": "比较重合持仓",
    "get_insider_transactions": "查看内部人交易", "get_institution_holdings_by_ticker": "查看机构持仓",
    "get_institutional_holdings": "读取机构持仓", "get_price_window_metrics": "计算区间指标",
    "get_sec_capital_allocation": "读取资本配置", "get_sec_filings": "读取监管文件",
    "get_sec_material_events": "读取重大事件", "get_sec_risk_factors": "读取风险披露",
    "score_news_source_reliability": "核验新闻来源",
    "data_api_search": "检索开放数据源",
    "data_api_describe": "查看数据接口参数",
    "data_api_call": "调用开放数据接口",
}

_ERRORS = {
    "context_budget_exceeded": ("资料太多，模型暂时处理不下。", "可以先聚焦一个问题，已查到的数据会保留。"),
    "context_window_exhausted": ("资料太多，模型暂时处理不下。", "可以先聚焦一个问题，已查到的数据会保留。"),
    "model_context_budget_invalid": ("模型配置还不完整。", "检查模型的上下文和输出额度设置。"),
    "model_http_400": ("模型服务拒绝了本次请求（可能未开通订阅或参数不兼容）。", "请切换到默认可用模型，或检查模型账号配置后重试。"),
    "model_http_402": ("当前模型账号额度不足或未充值。", "请切换到其他可用模型，或充值后重试。"),
    "model_http_429": ("模型服务暂时限流了。", "稍后再试，已查到的数据会保留。"),
    "provider_local_quota_exhausted": ("模型的短时调用额度用完了。", "等额度恢复后再试，不用重新查已有的数据。"),
    "model_timeout": ("模型响应超时了。", "可以稍后重试，或先聚焦一个问题。"),
    "model_connection_error": ("模型连接中断了。", "稍后再试。"),
    "model_incomplete_stream": ("回答还没完成，连接就中断了。", "已有内容会保留，可以重试。"),
    "model_incomplete_response": ("回答还没完成，模型响应就提前结束了。", "已有内容会保留，可以重试。"),
    "answer_repair_incomplete": ("修正后的回答没有完整结束，已保留原稿中通过核验的完整内容。", "可以重新核对尚未确认的部分。"),
    "model_stream_error": ("模型生成回答时出错了。", "稍后再试。"),
    "agent_turn_budget_exhausted": ("这次研究已达到调用上限。", "已查到的数据会保留，可以继续问没解决的部分。"),
    "run_token_budget_exhausted": ("本轮研究的剩余用量不足以完成回答。", "点“重新研究”可接着使用本轮已保存的资料。"),
    "auto_compaction_budget_insufficient": ("剩余预算优先保留给主研究与回答，已跳过自动摘要并调整本轮历史视野。", "原始对话仍完整保存，需要时可手动执行 /compact。"),
    "fetch_failed": ("未能读取该网页的原文。", "可用其他来源核实。"),
    "run_deadline_exceeded": ("这次研究用时较长，已经超时。", "已查到的数据会保留，可以缩小问题后再试。"),
    "analysis_capacity_insufficient": ("计算服务暂时没有足够内存。", "可以先减少数据量，或使用现有的指标和图表。"),
    "analysis_worker_unconfigured": ("计算服务还没配置好。", "仍可查看行情指标和图表。"),
    "analysis_worker_unavailable": ("计算服务暂时无法连接。", "请稍后重试，或先查看已有行情指标。"),
    "analysis_worker_busy": ("计算服务当前繁忙。", "请稍后重试。"),
    "analysis_worker_failed": ("这次计算没完成。", "可以稍后重试。"),
    "analysis_request_too_large": ("送入计算的数据量超过上限。", "请缩小时间范围或分批计算。"),
    "analysis_output_limit": ("计算结果体积超过单次上限。", "请仅返回汇总指标或精选列后重试。"),
    "analysis_code_or_result_invalid": ("计算代码或输出数值格式不符合要求。", "请检查字段名、数据类型及无穷大数值后重试。"),
    "analysis_code_failed": ("隔离计算代码执行出错。", "请检查计算逻辑和输入数据后重试。"),
    "analysis_memory_limit": ("这次计算需要的内存较多。", "可以减少数据量，或分批计算。"),
    "analysis_timeout": ("这次计算超时了。", "可以减少数据量，或分批计算。"),
    "analysis_result_missing": ("计算代码已执行，但未将输出赋给 result 变量。", "请将计算结果赋值给 result 后重试。"),
    "dataset_has_no_rows": ("这份资料没有可直接计算的表格。", "可以换一张数据表再算。"),
    "dataset_table_required": ("资料里有多张表，需要先选一张。", "按返回的表名选择需要的数据。"),
    "tool_not_allowed": ("这项工具当前不可用。", "可以换一种查询方式。"),
    "tool_provider_error": ("数据源没有返回结果。", "可以换个来源再查。"),
    "unsupported_payload": ("数据源返回的格式无法读取。", "可先查看原始资料，或改用其他来源。"),
    "invalid_tool_arguments": ("查询参数不符合工具要求。", "请核对标的、时间范围和必填参数。"),
    "fred_data_unavailable": ("FRED 暂未返回所需的宏观指标。", "请检查指标和数据源配置，或查阅官方发布。"),
    "provider_rate_limited": ("Yahoo 财经暂时限制了请求。", "稍后重试这项查询。"),
    "no_calendar_events": ("未能确认标的的事件日历。", "可到发行方官网核对分红和财报安排。"),
    "economic_calendar_unavailable": ("暂时无法读取官方经济日程。", "请到各机构官网核对发布时间。"),
    "no_option_chain_available": ("数据源未提供可用的期权到期日。", "请核对标的或查看交易所的期权列表。"),
    "empty_option_chain": ("所选到期日的期权链没有报价。", "请换一个到期日查询。"),
    "spot_price_unavailable": ("缺少标的价格，无法计算期权指标。", "待行情恢复后再试。"),
    "news_source_unavailable": ("暂时无法获取新闻。", "可从公开报道或发行方公告核实。"),
    "technical_snapshot_unavailable": ("暂时无法计算技术指标。", "请检查日线数据是否完整。"),
    "insufficient_points": ("可用行情不足以计算所需指标。", "可延长查询区间后再试。"),
    "insufficient_completed_sessions": ("该区间内已收盘交易日不足，无法计算区间指标。", "可延长查询区间后再试。"),
    "invalid_close_path": ("行情收盘价序列异常，无法计算区间指标。", "可更换时间范围或数据源后再试。"),
    "no_kline_data": ("当前时间范围内缺少可用行情。", "可更换查询区间或行情来源。"),
    "report_persistence_failed": ("报告已生成，但保存失败了。", "先保留当前页面，稍后再试。"),
    "research_capacity_exhausted": ("已有研究正在进行，当前并发已满，本次尚未开始。", "等任意进行中的研究完成后重试。"),
    "root_capacity_exhausted": ("已有研究正在进行，当前并发已满，本次尚未开始。", "等任意进行中的研究完成后重试。"),
    "model_empty_response": ("模型未返回可展示的回答。", "请重试本次问题。"),
    "tool_timeout": ("数据源未在本次限时内返回结果。", "可以换用其他来源，或稍后重试此项查询。"),
    "market_data_unavailable": ("行情来源暂时不可用。", "稍后重试，或选择其他来源。"),
    "dataset_not_found_in_this_run": ("这份资料在本轮研究中不可用。", "请使用本轮成功取得的资料句柄，或重新获取所需资料。"),
    "chart_columns_missing": ("所选图表字段不在这份数据中。", "先查看数据表的实际列名，再选择对应日期和数值列。"),
    "svg_validation_failed": ("图解未通过静态 SVG 校验。", "请按诊断位置修正画布或图形，仅使用静态元素和图内引用后重试。"),
    "svg_binding_unresolved": ("图解中的数值无法从所选资料读取。", "请核对占位符、资料句柄、表名、行和字段后重试。"),
    "svg_binding_required": ("带真实数值的图解必须绑定资料句柄。", "请在 bindings 中声明资料句柄和字段，并在文本中使用 {{key}} 占位符后重试。"),
    "svg_unbound_numeric_literal": ("图解文本中存在未绑定资料句柄的金融数值。", "请将真实金融数值改为 {{key}} 占位符并通过 bindings 绑定已授权句柄，或改为纯概念性表述后重试。"),
    "comparison_common_dates_missing": ("这些标的没有足够的共同日期数据。", "使用相同区间重新取得行情。"),
    "comparison_basis_mismatch": ("数据的币种或复权口径不一致。", "使用同一口径重新获取数据。"),
    "ytd_baseline_unavailable": ("缺少年初前最后交易日的基准价格。", "补充去年末的日线数据后再计算年初至今表现。"),
    "ytd_requires_daily_baseline": ("年初至今比较需要日线基准。", "请使用日线数据获取年末基准收盘价。"),
    "analysis_operation_unsupported": ("当前基础计算尚不支持这项操作。", "选择已有计算方式或可用的隔离计算服务。"),
    "dataset_column_not_found": ("资料中没有所选字段。", "先查看实际数据列再计算。"),
    "invalid_table_spec": ("表格列配置与数据表不匹配。", "请先核对资料的实际字段名后再生成表格。"),
    "open_data_endpoint_not_found": ("未找到指定的开放数据接口。", "先调用 data_api_search 查找可用接口名。"),
    "open_data_source_disabled": ("该开放数据源已被禁用。", "请改用其他已启用的数据源。"),
}


def safe_code(value: object) -> str:
    code = str(value or "")
    return code if re.fullmatch(r"[a-z][a-z0-9_]{0,79}", code) else "runtime_internal_error"


def error_info(value: object, *, output: dict | None = None) -> dict:
    code = safe_code(value)
    reason, action = _ERRORS.get(code, ("未能完成这项操作。", "请稍后重试。"))
    if code.startswith("model_http_") and code not in _ERRORS:
        reason, action = "模型服务这次没有响应成功。", "检查模型服务状态和账户配置后重试。"
    if code == "analysis_capacity_insufficient" and output:
        available, required = output.get("available_memory_mb"), output.get("required_memory_mb")
        if type(available) is int and type(required) is int:
            reason = f"计算暂时无法开始：需要 {required} MiB 可用内存，当前有 {available} MiB。"
    return {"error_code": code, "reason": reason, "recovery_action": action}


def recovery_links(name, data: dict, arguments: dict, ui_status: str) -> list[dict]:
    """人工核对入口独立于已查证的资料，不参与引用编号分配。"""
    if ui_status == "done":
        return []
    if name == "get_economic_events":
        links = data.get("recovery_links")
        return safe_preview(links) if isinstance(links, list) else []
    ticker = arguments.get("ticker") or arguments.get("symbol") or data.get("ticker")
    if not isinstance(ticker, str) or not ticker.strip():
        return []
    symbol = quote(ticker.strip().upper(), safe="")
    if name == "get_option_chain_metrics":
        return [{"title": "在 Yahoo 财经核对期权链", "url": f"https://finance.yahoo.com/quote/{symbol}/options/"},
                {"title": "在 Cboe 核对期权链", "url": f"https://www.cboe.com/data/quotes/{symbol.lower()}/options"}]
    if name == "get_event_calendar":
        return [{"title": "核对分红记录", "url": f"https://finance.yahoo.com/quote/{symbol}/history/?filter=div"},
                {"title": "核对财报日历", "url": f"https://finance.yahoo.com/calendar/earnings/?symbol={symbol}"}]
    if name in {"get_stock_price", "get_quote", "get_stock_historical_data", "get_price_history", "get_technical_snapshot"}:
        return [{"title": "核对历史行情", "url": f"https://finance.yahoo.com/quote/{symbol}/history/"}]
    return []


def exception_code(exc: Exception) -> str:
    code = getattr(exc, "code", None)
    if code:
        return safe_code(code)
    if isinstance(exc, TimeoutError):
        return "run_deadline_exceeded"
    candidate = str(exc)
    return candidate if candidate in _ERRORS else "runtime_internal_error"


def clean_text(value: str, limit: int = 600) -> str:
    text = _CREDENTIAL.sub("[已隐藏凭据]", value)
    def clean_url(match):
        try:
            raw = match.group(0)
            trailing = ""
            pairs = {")": "(", "]": "[", "）": "（"}
            full_uri = urlsplit(raw)
            private_url = (full_uri.username is not None or full_uri.password is not None or bool(full_uri.fragment)
                or any(_PRIVATE.search(key) or key.lower() in {"key", "token", "signature"} for key, _ in parse_qsl(full_uri.query, keep_blank_values=True)))
            if not private_url:
                opened = {opening: 0 for opening in pairs.values()}
                for index, char in enumerate(raw):
                    if char in opened:
                        opened[char] += 1
                    elif char in pairs and opened[pairs[char]]:
                        opened[pairs[char]] -= 1
                    elif char in "，。；、" or char in pairs:
                        raw, trailing = raw[:index], raw[index:]
                        break
                while raw and raw[-1] in ".,;":
                    trailing = raw[-1] + trailing
                    raw = raw[:-1]
            uri = urlsplit(raw)
            query = [(key, "[hidden]" if _PRIVATE.search(key) or key.lower() in {"key", "token", "signature"} else val)
                     for key, val in parse_qsl(uri.query, keep_blank_values=True)]
            return urlunsplit((uri.scheme, uri.netloc.rsplit("@", 1)[-1], uri.path, urlencode(query), "")) + trailing
        except ValueError:
            return "[链接]"
    text = re.sub(r"https?://[^\s<>\"]+", clean_url, text)
    return text[:limit] + ("…" if len(text) > limit else "")


def visual_text(value: str) -> str:
    """图解的标题、说明或诊断也可能包含模型复制的 XML。"""
    return "[图形标记已隐藏]" if re.search(r"<[a-zA-Z/!?]", value) else value


def safe_preview(value, *, max_chars: int = 5000):
    remaining = [max_chars]
    def project(item, depth=0):
        if remaining[0] <= 0:
            return "…"
        if isinstance(item, str):
            result = clean_text(item, min(600, remaining[0]))
            remaining[0] -= len(result)
            return result
        if item is None or isinstance(item, (bool, int)):
            return item
        if isinstance(item, float):
            return item if math.isfinite(item) else None
        if depth >= 4:
            return {"条目数": len(item)} if isinstance(item, (list, dict)) else str(type(item).__name__)
        if isinstance(item, dict):
            result = {}
            for key, child in list(item.items())[:20]:
                if _PRIVATE.search(str(key)):
                    continue
                if remaining[0] <= 0:
                    break
                result[clean_text(str(key), 80)] = project(child, depth + 1)
            if len(item) > 20:
                result["其他字段数"] = len(item) - 20
            return result
        if isinstance(item, (list, tuple)):
            rows = [project(child, depth + 1) for child in item[:5]]
            if len(item) > 5:
                rows.append({"其他条目数": len(item) - 5})
            return rows
        return project(str(item), depth)
    result = project(value)
    encoded = json.dumps(result, ensure_ascii=False)
    if (len(encoded) > max_chars and isinstance(value, dict) and value.get("runtime_type") in ("tool.result", "tool.failed")
            and isinstance(value.get("display"), dict)):
        # 大表和新闻列表可能同时出现在预览与来源中，优先保留可重放的工具事件。
        compact = {key: value[key] for key in ("runtime_type", "seq", "agent_id", "tool_call_id", "name", "status",
                   "duration_ms", "title", "summary") if key in value}
        compact["display"] = {key: item for key, item in value["display"].items() if key not in {"rows", "sources"}}
        if "inputs" in value:
            compact["inputs"] = safe_preview(value["inputs"], max_chars=1000)
        remaining[0] = max_chars
        result = project(compact)
        encoded = json.dumps(result, ensure_ascii=False)
    if len(encoded) > max_chars:
        # 字符串再次JSON转义最多膨胀两倍；预留字段/省略号开销。
        return {"preview": clean_text(encoded, max(0, (max_chars - 64) // 2))}
    return result


def tool_summary(output) -> str:
    if isinstance(output, dict):
        if isinstance(output.get("summary"), str):
            return clean_text(output["summary"], 240)
        for key in ("rows", "bars", "articles", "news", "hits", "results", "tools", "skills"):
            if isinstance(output.get(key), list):
                return f"{len(output[key])} 条记录"
        return ""
    if isinstance(output, list):
        return f"{len(output)} 条记录"
    return clean_text(str(output), 240)


def display_tool(name: str, args: dict, output=None) -> dict:
    """调用详情统一使用信封投影，错误只读取工具声明。"""
    from .adapters import adapt_result
    from .envelope import to_ui
    return to_ui(adapt_result(name, output, args), name, args)
