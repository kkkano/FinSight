"""统一工具信封及模型、界面投影；不理解或改写用户与模型正文。"""
from __future__ import annotations

from datetime import datetime
import json
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


ToolKind = Literal["quote", "series", "table", "news", "document", "computation", "chart", "visual", "control"]
ToolStatus = Literal["ok", "empty", "error"]


class Source(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str
    publisher: str | None = None
    url: str | None = None
    published_at: datetime | None = None


class ToolError(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str
    user_message: str
    retryable: bool
    suggestion: str | None = None


class ToolResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: ToolStatus
    kind: ToolKind
    data: Any = None
    sources: list[Source] = Field(default_factory=list)
    as_of: datetime | None = None
    notes: list[str] = Field(default_factory=list)
    error: ToolError | None = None

    @model_validator(mode="after")
    def check_error_contract(self):
        if (self.status == "error") != (self.error is not None):
            raise ValueError("tool_error_status_mismatch")
        return self


_ROW_FIELDS = {
    "series": ("rows", "data", "kline_data", "bars", "prices", "historical", "observations"),
    "table": ("rows", "data", "holdings", "transactions", "filings", "items", "quarterly", "results", "events"),
    "news": ("news", "articles", "items", "results"),
    "document": ("results", "hits", "documents", "items"),
    "computation": ("rows", "episodes", "results"),
}
_METADATA_FIELDS = ("ticker", "asset", "currency", "unit", "column_units", "frequency", "period", "interval",
                    "as_of", "source_timestamp", "source_latest_filed", "price_basis", "dividends_included",
                    "source_time_precision", "source_time_status", "latest_filing_fiscal_context", "method")
_FIELD_LABELS = {"price": "价格", "change": "涨跌额", "change_percent": "涨跌幅", "currency": "货币",
                 "source_timestamp": "数据时间", "as_of": "数据时间", "frequency": "频率", "period": "期间",
                 "expiry": "到期日", "iv_atm": "平值隐含波动率", "put_call_ratio_volume": "看跌/看涨成交量比",
                 "put_call_ratio_oi": "看跌/看涨持仓量比"}


def result_rows(result: ToolResult) -> list[dict]:
    """先按注册 kind 分发，再读取该类型的有限供应商协议字段。"""
    data = result.data
    if isinstance(data, list):
        return data if all(isinstance(row, dict) for row in data) else []
    if not isinstance(data, dict):
        return []
    if result.kind == "table" and data.get("period_ends") and isinstance(data.get("revenue"), list):
        from .data import _companyfacts_rows
        return _companyfacts_rows(data)
    for key in _ROW_FIELDS.get(result.kind, ()):
        rows = data.get(key)
        if isinstance(rows, list) and all(isinstance(row, dict) for row in rows):
            return rows
    return []


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str, allow_nan=False)


def _cell(value: Any) -> str:
    text = _json(value) if isinstance(value, (dict, list)) else "" if value is None else str(value)
    return text.replace("|", "\\|").replace("\r", " ").replace("\n", " ")


_MAX_TABLE_COLUMNS = 10
_DATE_LIKE_COLUMNS = frozenset({"date", "time", "timestamp", "datetime", "period", "period_start", "period_end", "year"})


def _shape_columns(rows: list[dict], columns: list[str], priority: list[str] | None = None):
    """按数据形状裁剪宽表列：剔除全空列、上提多行公共文本列、按预算保留列并明示省略项。"""
    def _blank(val: Any) -> bool:
        return val is None or (isinstance(val, str) and not val.strip())

    empty_cols = [col for col in columns if all(_blank(row.get(col)) for row in rows)]
    filled_cols = [col for col in columns if col not in empty_cols]
    if not filled_cols:
        return columns, [], [], []

    common_cols: list[tuple[str, Any]] = []
    varying_cols: list[str] = []
    if len(rows) >= 2:
        for col in filled_cols:
            first = rows[0].get(col)
            if (isinstance(first, str) and first.strip()
                    and col.lower() not in _DATE_LIKE_COLUMNS
                    and all(row.get(col) == first for row in rows[1:])):
                common_cols.append((col, first))
            else:
                varying_cols.append(col)
    else:
        varying_cols = list(filled_cols)

    if not varying_cols:
        varying_cols = list(filled_cols)
        common_cols = []

    if len(varying_cols) > _MAX_TABLE_COLUMNS:
        if isinstance(priority, list) and priority:
            rank = {col: idx for idx, col in enumerate(priority) if isinstance(col, str)}
            ordered = sorted(range(len(varying_cols)), key=lambda i: (rank.get(varying_cols[i], 10_000), i))
            kept_idx = set(ordered[:_MAX_TABLE_COLUMNS])
            kept_cols = [col for i, col in enumerate(varying_cols) if i in kept_idx]
        else:
            kept_cols = varying_cols[:_MAX_TABLE_COLUMNS]
        omitted_cols = [col for col in varying_cols if col not in kept_cols]
    else:
        kept_cols = varying_cols
        omitted_cols = []
    return kept_cols, common_cols, omitted_cols, empty_cols


def _table(rows: list[dict], columns: list[str], units=None) -> str:
    if not columns:
        return ""
    units = units or {}
    labels = [column + (" (" + _cell(units[column]) + ")" if column in units else "") for column in columns]
    lines = ["| " + " | ".join(_cell(label) for label in labels) + " |",
             "| " + " | ".join("---" for _ in columns) + " |"]
    lines.extend("| " + " | ".join(_cell(row.get(column)) for column in columns) + " |" for row in rows)
    return "\n".join(lines)


def _prefix(text: str, budget: int) -> str:
    from .context import tokens
    if tokens(text) <= budget:
        return text
    low, high = 0, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        if tokens(text[:middle]) <= budget:
            low = middle
        else:
            high = middle - 1
    return text[:low]


def _document_page(data: dict, lead: str, budget: int) -> str:
    """回读页的游标只按真正送给模型的原文字数前进。"""
    from .context import tokens
    content, offset, total = data["content"], data["offset"], data["total_chars"]
    def render(size):
        payload = {**data, "content": content[:size], "next_offset": offset + size,
                   "has_more": offset + size < total}
        return "\n\n".join(filter(None, [lead, _json(payload)]))
    low, high = 0, len(content)
    while low < high:
        middle = (low + high + 1) // 2
        if tokens(render(middle)) <= budget:
            low = middle
        else:
            high = middle - 1
    text = render(low)
    if tokens(text) <= budget:
        return text
    # 小预算不截断 JSON 或残留原游标；零字页明确表示没有推进。
    payload = _json({"content": "", "offset": offset, "total_chars": total,
                     "next_offset": offset, "has_more": offset < total})
    return payload if tokens(payload) <= budget else ""


def to_model(
    result: ToolResult | dict,
    budget: int,
    handle=None,
    source_ids=None,
    *,
    tool_call_id: str | None = None,
    tool_name: str | None = None,
    tool_target: str | None = None,
) -> str:
    """模型只取得有界投影；分页不会修改信封和完整原始值。"""
    from .context import tokens
    from .adapters.catalog import classify_tool_attempt
    result = ToolResult.model_validate(result)
    if type(budget) is not int or budget < 1:
        raise ValueError("invalid_tool_result_budget")
    header = [f"状态：{result.status}"]
    if result.as_of is not None:
        header.append("数据时点：" + result.as_of.isoformat())
    header.extend(result.notes)
    ids = list(source_ids or [])
    for index, source in enumerate(result.sources):
        number = f"[{ids[index]}] " if index < len(ids) else ""
        header.append(number + " · ".join(filter(None, [source.title, source.publisher, source.url])))
    if len(ids) > len(result.sources):
        header.append("来源编号：" + "、".join(f"[{number}]" for number in ids[len(result.sources):]))
    if result.status == "error":
        header.extend(["错误码：" + result.error.code, result.error.user_message, result.error.suggestion or ""])
        if tool_call_id and classify_tool_attempt(tool_name or "", kind=result.kind) == "data":
            target_hint = f'、target="{tool_target}"' if tool_target else ""
            if tool_name in {"search", "web_search", "search_news"}:
                header.append(
                    f'兜底指引：本次检索失败（tool_call_id={tool_call_id}）。请换用更具体的中英文关键词重试 search（传入 retry_of="{tool_call_id}"{target_hint}），不要直接放弃。'
                )
            else:
                header.append(
                    f'兜底指引：本次调用失败（tool_call_id={tool_call_id}）。请在本轮立即改用 search + fetch_url_content 或 data_api_call 检索权威公开来源补齐该项数据，并在兜底调用中传入 retry_of="{tool_call_id}"{target_hint}；若为临时网络错误也可重试一次。不要未经兜底就直接放弃该维度。'
                )
        if isinstance(result.data, dict):
            details = {key: result.data[key] for key in ("argument_schema", "available_tables", "available_columns", "required_parameters")
                       if isinstance(result.data.get(key), (dict, list))}
            diagnostic = result.data.get("code_error")
            if result.kind == "computation" and isinstance(diagnostic, dict):
                details["code_error"] = {key: diagnostic[key] for key in ("type", "message", "line")
                                         if isinstance(diagnostic.get(key), (str, int))}
            if result.kind == "visual" and isinstance(result.data.get("violations"), list):
                details["violations"] = result.data["violations"][:10]
            if result.error.code == "dataset_not_found_in_this_run":
                for key in ("invalid_data_refs", "available_handles", "retry"):
                    if isinstance(result.data.get(key), (dict, list)):
                        details[key] = result.data[key]
            if details:
                header.append("结构化诊断：" + _json(details))
        return _prefix("\n".join(filter(None, header)), budget)
    data = result.data
    rows = result_rows(result)
    if isinstance(data, dict):
        header.extend(f"{key}：{_json(data[key])}" for key in _METADATA_FIELDS if key in data)
    lead = "\n".join(header)
    if (result.kind == "document" and isinstance(data, dict) and isinstance(data.get("content"), str)
            and type(data.get("offset")) is int and type(data.get("total_chars")) is int):
        return _document_page(data, lead, budget)
    if rows:
        # 分项申报元数据保存在完整资料；不把整份元数据塞成每行的一个巨型单元格。
        raw_columns = list(dict.fromkeys(key for row in rows for key in row if key != "fact_metadata"))
        priority = data.get("column_priority") if isinstance(data, dict) else None
        columns, common_cols, omitted_cols, empty_cols = _shape_columns(rows, raw_columns, priority)
        units = dict(data.get("column_units") or {}) if isinstance(data, dict) else {}
        if isinstance(data, dict):
            for field, details in (data.get("derived_fields") or {}).items():
                if isinstance(details, dict) and isinstance(details.get("unit"), str):
                    units.setdefault(field, details["unit"])
        for column in columns:
            declared = {row.get("fact_metadata", {}).get(column, {}).get("unit") for row in rows
                        if isinstance(row.get("fact_metadata"), dict)
                        and isinstance(row["fact_metadata"].get(column), dict)}
            if len(declared) == 1 and None not in declared:
                units.setdefault(column, next(iter(declared)))
        total = len(rows)
        if isinstance(data, dict) and type(data.get("row_count")) is int:
            total = max(total, data["row_count"])
        common_line = ("公共列：" + " · ".join(f"{col}={_cell(val)}" for col, val in common_cols)) if common_cols else ""
        extra_notes: list[str] = []
        if omitted_cols:
            extra_notes.append(f"已省略 {len(omitted_cols)} 列：" + "、".join(omitted_cols)
                               + (f"（可用 read_data(handle={handle!r}, columns=...) 读取）" if handle is not None else ""))
        if empty_cols and len(raw_columns) > len(columns):
            extra_notes.append("空列：" + "、".join(empty_cols[:8]) + (" 等" if len(empty_cols) > 8 else ""))
        def render(count):
            note = f"共 {total} 行，已显示 {count} 行"
            if count < total and handle is not None:
                note += f"，句柄 {handle}，可用 read_data 读取其余部分"
            if extra_notes:
                note += "；" + "；".join(extra_notes)
            return "\n\n".join(filter(None, [lead, common_line, _table(rows[:count], columns, units), note]))
        low, high = 0, len(rows)
        while low < high:
            middle = (low + high + 1) // 2
            if tokens(render(middle)) <= budget:
                low = middle
            else:
                high = middle - 1
        return _prefix(render(low), budget)
    if result.kind == "quote" and isinstance(data, dict):
        quote = data.get("data") if isinstance(data.get("data"), dict) else data
        fields = ("ticker", "symbol", "price", "change", "change_percent", "currency", "source_timestamp",
                  "market_session", "source_time_precision", "source_time_status", "price_basis", "dividends_included")
        body = "\n".join(f"- {field}：{_cell(quote[field])}" for field in fields if field in quote)
    elif isinstance(data, dict):
        body = "\n".join(f"- {field}：{_cell(value)}" for field, value in data.items())
    else:
        body = data if isinstance(data, str) else _json(data)
    full = "\n\n".join(filter(None, [lead, body]))
    if tokens(full) <= budget:
        return full
    note = f"原文共 {len(body)} 字符，当前为有界片段"
    if handle is not None:
        note += f"，句柄 {handle}，可用 read_data 读取其余部分"
    fixed = "\n\n".join(filter(None, [lead, note]))
    remaining = budget - tokens(fixed) - 8
    if remaining < 1:
        return _prefix(fixed, budget)
    return _prefix(fixed + "\n\n" + _prefix(body, remaining), budget)


def provider_facts(data: dict, kind: ToolKind) -> dict:
    """网关的 degraded 同时用于换源和质量标记，只有命中后备源才算换源。"""
    provider = data.get("provider", data.get("source"))
    provider = provider.strip() if isinstance(provider, str) and provider.strip() else None
    attempts = data.get("attempted_providers")
    switched = data.get("fallback_used")
    if not isinstance(switched, bool):
        switched = (isinstance(attempts, list) and len(attempts) > 1 and provider is not None
                    and provider != attempts[0] and provider in attempts[1:])
    quote = data.get("data") if kind == "quote" and isinstance(data.get("data"), dict) else {}
    unknown_delay = kind in {"quote", "series"} and quote.get("delay_seconds", data.get("delay_seconds")) is None
    degraded = (data.get("degraded_quality") is True or data.get("quality") == "degraded" or unknown_delay
                or (not switched and (data.get("degraded") is True or data.get("status") == "degraded")))
    missing = data.get("missing_sources")
    missing = [item.strip() for item in missing if isinstance(item, str) and item.strip()] if isinstance(missing, list) else []
    return {"provider": provider, "fallback_used": switched, "degraded_quality": degraded,
            "missing_sources": list(dict.fromkeys(missing)), "partial": data.get("partial") is True or data.get("status") == "partial"}


def to_ui(result: ToolResult | dict, name=None, arguments=None) -> dict:
    """展示结构明确携带类型；原始结果不经过界面投影回写。"""
    from .diagnostics import TOOL_TITLES, clean_text, recovery_links, safe_preview, tool_summary, visual_text
    from .adapters.catalog import TOOL_LABEL_ALIASES, TOOL_LABELS
    result = ToolResult.model_validate(result)
    arguments = arguments or {}
    data = result.data if isinstance(result.data, dict) else {}
    provider = provider_facts(data, result.kind)
    if result.status != "ok":
        ui_status = result.status
    elif provider["partial"] or provider["missing_sources"]:
        ui_status = "partial"
    elif provider["fallback_used"]:
        ui_status = "fallback"
    else:
        ui_status = "done"
    asset = data.get("asset") if isinstance(data.get("asset"), dict) else {}
    target = arguments.get("ticker") or arguments.get("symbol") or arguments.get("endpoint") or data.get("ticker") or asset.get("symbol")
    target = clean_text(str(target or arguments.get("query") or arguments.get("indicator") or "当前研究资料"), 100)
    title = TOOL_LABELS.get(name) or TOOL_TITLES.get(TOOL_LABEL_ALIASES.get(name, name), "研究资料")
    summary = result.error.user_message if result.error is not None else "" if result.data is None else tool_summary(result.data)
    rows = result_rows(result) if result.status != "error" else []
    quote = {**data, **data["data"]} if result.kind == "quote" and isinstance(data.get("data"), dict) else data
    facts = [{"label": label, "value": safe_preview(quote[key])} for key, label in _FIELD_LABELS.items()
             if quote.get(key) is not None]
    if name == "get_option_chain_metrics" and result.status == "ok" and type(data.get("iv_atm")) in (float, int):
        summary = f"平值隐含波动率 {data['iv_atm']:.2%}"
    if result.kind == "quote" and result.status == "ok" and quote.get("price") is not None:
        summary = " ".join(str(value) for value in (quote["price"], quote.get("currency")) if value is not None)
    if result.kind == "visual":
        title = TOOL_LABELS["render_svg"]
        target = clean_text(visual_text(str(data.get("title") or arguments.get("title") or "图解")), 200)
        if result.status == "ok":
            parts = [f"已绘制「{target}」"]
            if data.get("view_box"):
                parts.append(f"画布 {visual_text(str(data['view_box']))}")
            if type(data.get("node_count")) is int:
                parts.append(f"{data['node_count']} 个节点")
            summary = " · ".join(parts)
    if result.status == "empty":
        summary = "该时段暂无已确认记录"
        if name in {"get_event_calendar", "get_economic_events"}:
            summary = "所查日历在该时段内暂无已确认事件"
        if name == "get_option_chain_metrics":
            summary = "所选到期日的期权链暂无报价"
    elif result.status == "ok" and not summary and rows:
        summary = f"{len(rows)} 条记录"
    if name == "get_event_calendar" and result.status == "ok":
        counts = [(label, len(data[key])) for label, key in (("财报", "earnings_events"), ("分红", "dividend_events"))
                  if isinstance(data.get(key), list)]
        summary = " · ".join(f"{label} {count} 项" for label, count in counts) or summary
    if name == "load_skill" and result.status == "ok":
        summary = "已读取研究方法"
    if name == "get_technical_snapshot" and result.status == "ok":
        summary = " · ".join(f"{label} {data[key]:.2f}" for key, label in (("ma20", "MA20"), ("rsi14", "RSI"))
                             if type(data.get(key)) in (int, float)) or summary
    as_of = result.as_of.isoformat() if result.as_of is not None else data.get("as_of") or quote.get("source_timestamp")
    total = max(len(rows), data["row_count"]) if type(data.get("row_count")) is int else len(rows)
    # 历史记录只投影前 20 个字段，状态、原因和核对入口排在行预览之前。
    return {"kind": result.kind, "status": result.status, "ui_status": ui_status, **provider,
            "title": title, "target": target, "recovery_links": recovery_links(name, data, arguments, ui_status),
            "error": result.error.model_dump(mode="json") if result.error is not None else None,
            "result": clean_text(summary, 240), "summary": clean_text(summary, 240), "key_facts": facts,
            "notes": [clean_text(note, 600) for note in result.notes if note != "freshness_seconds 是数据龄"],
            "as_of": as_of, "sources": [safe_preview(source.model_dump(mode="json")) for source in result.sources[:8]],
            "row_count": total, "returned_rows": min(len(rows), 6), "has_more": total > min(len(rows), 6),
            "rows": [safe_preview(row, max_chars=3000) for row in rows[:6]]}
