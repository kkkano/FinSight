"""金融工具装配与历史行情派生字段。供应商只在工具实际使用时加载。"""
from __future__ import annotations

from dataclasses import replace
import json
import math

from .adapters import ADAPTERS, invoke_adapter, provider_snapshot
from .context import dumps
from .tool_spec import ToolSpec, schema

HISTORY_PERIODS = ("1mo", "3mo", "6mo", "ytd", "1y", "2y", "5y", "10y", "max")
HISTORY_INTERVALS = ("1d", "1wk", "1mo")


def history_with_returns(output):
    """给相邻真实收盘观测附明确百分比，避免把模型手算当作行情证据。"""
    if not isinstance(output, dict):
        return output
    result = dict(output)
    for key in ("data", "kline_data", "rows", "bars"):
        points = output.get(key)
        if not isinstance(points, list) or not all(isinstance(row, dict) for row in points):
            continue
        rows, previous = [], None
        for point in points:
            close = point.get("close")
            valid = type(close) in {int, float} and math.isfinite(close)
            change = (close / previous - 1) * 100 if valid and previous is not None and previous > 0 else None
            rows.append({**point, "period_return_pct": change})
            previous = close if valid else None
        result[key] = rows
    result["derived_fields"] = {"period_return_pct": {"formula": "(close/previous_returned_close-1)*100", "unit": "percent",
        "basis": "相邻返回观测；首行或前收盘缺失时为空，不跨缺失值补算。"}}
    return result


def _historical(args):
    from backend.services.market_history_view import clip_history_period
    from .adapters.daily_prices import research_prices
    import re as _re
    period, interval = args.get("period", "1y"), args.get("interval", "1d")
    warmup_bars = args.get("warmup_bars", 0)
    raw_indicators = args.get("indicators") or []
    ma_windows = sorted({
        int(item[2:]) for item in raw_indicators
        if isinstance(item, str) and _re.fullmatch(r"ma\d{1,3}", item.lower()) and 2 <= int(item[2:]) <= 250
    })
    if type(warmup_bars) is not int or not (0 <= warmup_bars <= 250):
        raise ValueError("unsupported_history_window")
    if ma_windows:
        warmup_bars = min(250, max(warmup_bars, max(ma_windows) + 10))
    if period not in HISTORY_PERIODS or interval not in HISTORY_INTERVALS:
        raise ValueError("unsupported_history_window")
    if period == "ytd" and interval != "1d":
        raise ValueError("ytd_requires_daily_baseline")
    window = "1y" if period == "ytd" else period
    raw = research_prices(args["ticker"], period=window, interval=interval, warmup_bars=warmup_bars)
    # 若 research_prices 已带相同预热窗口裁剪则保留预热区，不再二次裁掉 display_start 之前的交易日。
    if isinstance(raw, dict) and raw.get("warmup_bars_requested") == warmup_bars and raw.get("display_start"):
        output = raw
    else:
        output = clip_history_period(raw, window, warmup_bars=warmup_bars)
    if period == "ytd" and isinstance(output, dict) and not output.get("error_code"):
        from datetime import datetime
        from zoneinfo import ZoneInfo
        start = str(datetime.now(ZoneInfo("America/New_York")).year) + "-01-01"
        points = output.get("kline_data") or output.get("data") or []
        def date_key(row):
            return str(row.get("time") or row.get("date") or "")[:10]
        prior = [row for row in points if date_key(row) < start]
        current = [row for row in points if date_key(row) >= start]
        warmup_slice = prior[-(warmup_bars + 1):-1] if warmup_bars > 0 and len(prior) > 1 else []
        selected = warmup_slice + prior[-1:] + current
        if not current or not prior:
            return {"status": "unavailable", "error": "ytd_baseline_unavailable", "summary": "缺少年初前最后一个交易日收盘价，无法准确计算年初至今涨跌幅。"}
        output = {**output, "period": "ytd", "data": selected, "kline_data": selected,
                  "baseline_date": date_key(prior[-1]), "baseline_method": "previous_year_last_available_close",
                  "data_start": date_key(selected[0]), "display_start": date_key(prior[-1]),
                  "data_end": date_key(selected[-1]),
                  "warmup_bars_requested": warmup_bars, "warmup_bars_actual": len(warmup_slice)}
    output = history_with_returns(output)
    if ma_windows and isinstance(output, dict) and not output.get("error_code"):
        from backend.analysis_worker import finsight
        import pandas as pd
        points = output.get("data") or output.get("kline_data") or []
        if points:
            frame = pd.DataFrame([
                {"date": str(row.get("time") or row.get("date") or "")[:10], "close": row.get("close")}
                for row in points if isinstance(row, dict)
            ])
            ma_res = finsight.moving_averages(
                frame,
                windows=tuple(ma_windows),
                value="close",
                date="date",
                display_start=output.get("display_start"),
            )
            ma_by_date = {r["date"][:10]: r for r in ma_res["rows"]}
            enriched = []
            for row in points:
                if not isinstance(row, dict):
                    continue
                dkey = str(row.get("time") or row.get("date") or "")[:10]
                extra = ma_by_date.get(dkey, {})
                enriched.append({**row, **{f"ma{w}": extra.get(f"ma{w}") for w in ma_windows}})
            output = {
                **output,
                "data": enriched,
                "kline_data": enriched,
                "warmup_satisfied": ma_res["method"].get("warmup_satisfied", {}),
            }
    return output


def _bind_provider(spec, providers):
    def invoke(args):
        result = invoke_adapter(spec.name, args, spec.invoke, providers=providers)
        # 将供应商的非有限值投影为标准 JSON 空值。
        return json.loads(dumps(result.model_dump(mode="python")), parse_constant=lambda _: None)

    return replace(spec, invoke=invoke, enveloped=True)


def _registered_tools():
    from backend.langchain_tools import FINANCIAL_TOOLS
    return [tool for tool in FINANCIAL_TOOLS
            if tool.name.startswith(("get_", "search", "fetch_", "analyze_", "score_"))]


def provider_names() -> set[str]:
    from .adapters import TOOL_KINDS
    names = {tool.name for tool in _registered_tools()}
    names.update({"get_stock_historical_data", "get_us_extended_hours", "get_finra_otc_activity", "data_api_call"})
    return {name for name in names if name in TOOL_KINDS and TOOL_KINDS[name] != "control"}


def _is_credential_available(tool_name: str, providers: dict) -> bool:
    """对无免 Key 兜底且缺少必要凭证的工具按凭证动态裁剪，避免模型无效试错。"""
    if tool_name in providers:
        return True
    if tool_name == "get_fred_data":
        import os
        from backend.tools import env as tool_env
        return bool((os.getenv("FRED_API_KEY") or tool_env.FRED_API_KEY or "").strip())
    return True


def financial_tools() -> dict[str, ToolSpec]:
    from langchain_core.utils.function_calling import convert_to_openai_tool
    from backend.tools.open_catalog import (
        call_open_data,
        describe_open_data,
        disabled_items,
        enabled_source_summary,
        search_open_data,
    )

    from copy import deepcopy
    tools = {}
    for tool in _registered_tools():
        entry = convert_to_openai_tool(tool)["function"]
        params = deepcopy(entry.get("parameters", schema({}, [])))
        invoke_fn = tool.invoke
        if tool.name == "search" and isinstance(params, dict):
            props = dict(params.get("properties") or {})
            props["retry_of"] = {
                "type": "string",
                "minLength": 1,
                "maxLength": 128,
                "description": "重试先前失败的搜索调用，或作为其他失败资料工具的替代兜底检索时，传入失败调用的 tool_call_id。",
            }
            props["search_task_id"] = {
                "type": "string",
                "minLength": 1,
                "maxLength": 128,
                "description": "可选检索任务标识。重写同一问题的查询时，沿用最初检索任务标识。",
            }
            props["target"] = {
                "type": "string",
                "minLength": 1,
                "maxLength": 64,
                "description": "可选：关联的证券代码或主体名称，供重试或兜底时校验目标一致。",
            }
            params = {**params, "properties": props}
            base_invoke = tool.invoke
            invoke_fn = lambda args, _invoke=base_invoke: _invoke(
                {k: v for k, v in args.items() if k not in {"retry_of", "target", "search_task_id"}}
            )
        elif tool.name == "fetch_url_content" and isinstance(params, dict):
            props = dict(params.get("properties") or {})
            props["retry_of"] = {
                "type": "string",
                "minLength": 1,
                "maxLength": 128,
                "description": "重试失败的网页读取，或作为其他失败资料工具的替代兜底时，传入原失败调用的 tool_call_id。",
            }
            props["target"] = {
                "type": "string",
                "minLength": 1,
                "maxLength": 64,
                "description": "可选：关联的证券代码或主体名称，供兜底校验目标一致。",
            }
            params = {**params, "properties": props}
            base_invoke = tool.invoke
            invoke_fn = lambda args, _invoke=base_invoke: _invoke(
                {k: v for k, v in args.items() if k not in {"retry_of", "target"}}
            )
        tools[tool.name] = ToolSpec(tool.name, entry.get("description", tool.name),
                                    params, invoke_fn, financial=True)
    tools["get_stock_historical_data"] = ToolSpec("get_stock_historical_data", "读取统一行情网关的真实历史OHLC，支持max历史、日/周/月周期、预热交易日(warmup_bars)与确定性均线列(indicators 如 ['ma20','ma50'])；原始来源/时间/缺失必须保留，返回行可直接交给 render_chart。",
        schema({"ticker": {"type": "string"}, "period": {"type": "string", "enum": list(HISTORY_PERIODS)},
                "interval": {"type": "string", "enum": list(HISTORY_INTERVALS)},
                "warmup_bars": {"type": "integer", "minimum": 0, "maximum": 250},
                "indicators": {"type": "array", "maxItems": 6, "items": {"type": "string", "pattern": r"^ma\d{1,3}$"}}}, ["ticker"]), _historical, financial=True)
    from backend.tools.extended_market import get_us_extended_hours, get_finra_otc_activity
    tools["get_us_extended_hours"] = ToolSpec("get_us_extended_hours",
        "读取美股04:00–20:00纽约时间盘前/常规/盘后OHLCV，非24小时；延迟未知，不保证实时，volume不是资金净流入。rows可直接render_chart。",
        schema({"ticker": {"type": "string"}, "period": {"type": "string", "enum": ["1d", "5d", "1mo"]},
                "interval": {"type": "string", "enum": ["1m", "5m", "15m", "30m"]},
                "session": {"type": "string", "enum": ["all", "pre_market", "regular", "after_hours"]}}, ["ticker"]),
        lambda args: get_us_extended_hours(**args), financial=True)
    tools["get_finra_otc_activity"] = ToolSpec("get_finra_otc_activity",
        "读取FINRA公布的美股ATS/非ATS场外周成交股数与笔数，官方延迟2或4周；并非暗盘即时报价或资金净流入。rows的ats_share_volume/non_ats_share_volume可直接画周柱状图。",
        schema({"ticker": {"type": "string"}, "weeks": {"type": "integer", "minimum": 1, "maximum": 26}}, ["ticker"]),
        lambda args: get_finra_otc_activity(**args), financial=True)

    open_sources = enabled_source_summary()
    if open_sources != "无可用开放源":
        tools["data_api_search"] = ToolSpec(
            "data_api_search",
            f"按中文或英文关键词检索免 Key 官方与公开金融数据接口（当前已启用：{open_sources}）。返回接口名、简介、必填参数与调用示例。",
            schema({
                "query": {"type": "string", "minLength": 1, "maxLength": 200, "description": "要查的数据描述，如 美债收益率、美联储利率、美元人民币汇率、各国GDP、比特币K线"},
                "category": {"type": "string", "maxLength": 60, "description": "可选分类过滤，如 美国利率与国债、全球宏观、外汇、加密资产"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 12},
            }, ["query"]),
            lambda args: search_open_data(args["query"], category=args.get("category"), limit=args.get("limit", 6)),
            financial=True,
        )
        tools["data_api_describe"] = ToolSpec(
            "data_api_describe",
            "查看 data_api_search 返回的某个免 Key 开放数据接口的完整参数 schema 与示例。",
            schema({"endpoint": {"type": "string", "minLength": 1, "maxLength": 120}}, ["endpoint"]),
            lambda args: describe_open_data(args["endpoint"]),
            financial=True,
        )
        tools["data_api_call"] = ToolSpec(
            "data_api_call",
            "调用指定的免 Key 只读开放数据接口（如 ustreasury.yield_curve、nyfed.reference_rates、worldbank.indicator、frankfurter.rates、binance.klines），返回结构化行与官方来源，句柄可直接交给 render_chart / render_table / run_python。",
            schema({
                "endpoint": {"type": "string", "minLength": 1, "maxLength": 120},
                "params": {"type": "object", "additionalProperties": True},
                "retry_of": {"type": "string", "minLength": 1, "maxLength": 128},
                "target": {"type": "string", "minLength": 1, "maxLength": 64},
            }, ["endpoint"]),
            lambda args: call_open_data(args["endpoint"], args.get("params")),
            financial=True,
        )

    missing = set(tools) - ADAPTERS.keys()
    if missing:
        raise ValueError("tool_adapter_not_registered:" + ",".join(sorted(missing)))
    providers = provider_snapshot()
    disabled = disabled_items()
    return {
        name: _bind_provider(spec, providers)
        for name, spec in tools.items()
        if name.lower() not in disabled and _is_credential_available(name, providers)
    }
