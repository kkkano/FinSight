"""工具协议、共享资料和受限执行；研究决策由调用模型负责。"""
from __future__ import annotations

import asyncio
from copy import deepcopy
import hashlib
import inspect
import json
import re
import time
import uuid

from backend.services.run_context import RunCancelledError, RunDeadlineExceeded

from .actions import ActionStore
from .adapters import adapt_result
from .adapters.catalog import TOOL_KINDS
from .analysis import render_chart, run_analysis_code
from .context import dumps, tokens
from .data import DatasetRowsError, _parent_refs
from .diagnostics import error_info, safe_preview
from .envelope import ToolError, ToolResult, to_model, to_ui
from .financial_tools import financial_tools as financial_tools, history_with_returns as history_with_returns
from .profiles import AGENT_PROFILES
from .tool_spec import ToolSpec, parse_arguments, schema
from .skills import SkillCatalog


def _tool_failure(exc: Exception, kind: str, spec: ToolSpec | None) -> ToolResult:
    code = "tool_provider_error"
    if isinstance(exc, TimeoutError):
        code = "tool_timeout"
    elif isinstance(exc, json.JSONDecodeError):
        code = "invalid_tool_arguments"
    elif isinstance(exc, ValueError) and re.fullmatch(r"[a-z][a-z0-9_]{0,79}", str(exc)):
        code = str(exc)
    message = data = None
    if isinstance(exc, DatasetRowsError):
        message, data = exc.summary, exc.details
    elif code == "invalid_tool_arguments" and spec is not None:
        data = {"argument_schema": deepcopy(spec.parameters)}
    info = error_info(code)
    return ToolResult(status="error", kind=kind, data=data,
                      error=ToolError(code=code, user_message=message or info["reason"], retryable=isinstance(exc, TimeoutError),
                                      suggestion=info["recovery_action"]))


class ToolRegistry:
    def __init__(self, runtime):
        self.runtime = runtime
        self.skills = SkillCatalog.load()
        self._inflight = {}
        self._started = set()
        self._cache = {}
        self._results = {}
        self._agent_handles = {}
        self._current_run_handles = set()
        self.attempts = []

    @staticmethod
    def _normalize_selection_url(value) -> str:
        if not isinstance(value, str) or not value.strip():
            return ""
        from urllib.parse import urldefrag
        return urldefrag(value.strip())[0].rstrip("/")

    def _selection_scope(self) -> tuple[set[str], set[str]]:
        context = self.runtime.ui_context or {}
        items = []
        if isinstance(context.get("selection"), dict):
            items.append(context["selection"])
        if isinstance(context.get("selections"), list):
            items.extend(item for item in context["selections"] if isinstance(item, dict))
        allowed_urls: set[str] = set()
        allowed_ids: set[str] = set()
        for item in items:
            normalized_url = self._normalize_selection_url(item.get("url"))
            if normalized_url:
                allowed_urls.add(normalized_url)
            for key in ("id", "document_id"):
                raw_id = item.get(key)
                if isinstance(raw_id, str) and raw_id.strip():
                    allowed_ids.add(raw_id.strip())
        return allowed_urls, allowed_ids

    def _handle_in_selection_scope(self, ref: str, _seen: set[str] | None = None) -> bool:
        if not self.runtime.ui_context.get("strict_selection"):
            return True
        data = self.runtime.data
        record = data.records.get(ref)
        if record is None:
            return False
        seen = set(_seen or ())
        if ref in seen:
            return False
        seen.add(ref)
        allowed_urls, allowed_ids = self._selection_scope()
        inputs = record.get("inputs") if isinstance(record.get("inputs"), dict) else {}
        if ref in allowed_ids:
            return True
        doc_id = inputs.get("document_id")
        if isinstance(doc_id, str) and doc_id.strip() and doc_id.strip() in allowed_ids:
            return True
        tool_name = record.get("tool")
        if tool_name in {"search_memory", "read_document"}:
            return False
        input_url = inputs.get("url")
        if isinstance(input_url, str) and input_url.strip():
            return self._normalize_selection_url(input_url) in allowed_urls
        if record.get("kind") == "computation" or tool_name in {"run_analysis_code", "run_python"}:
            parents = _parent_refs(inputs)
            if parents:
                return all(self._handle_in_selection_scope(parent, seen) for parent in parents)
            return ref in self._current_run_handles
        source_urls = {
            self._normalize_selection_url(data.sources[sid].get("url"))
            for sid in data._source_links.get(ref, [])
            if sid in data.sources
        }
        source_urls.discard("")
        return bool(source_urls & allowed_urls)

    def _enforce_handle_selection(self, ref: str) -> None:
        if self.runtime.ui_context.get("strict_selection") and not self._handle_in_selection_scope(ref):
            raise ValueError("selection_scope_violation")

    def skills_index(self):
        return "\n".join(f"- {item['id']}（{item['name']}）: {item['description']}" for item in self.skills.catalog())

    def selected_skill_context(self):
        """显式选择的完整方法进入用户上下文，不模拟模型工具调用。"""
        return [self.skills.guidance(skill_id) for skill_id in self.skills.validate(self.runtime.ui_context.get("skill_ids"))]

    def available(self, agent_id, role, depth=0) -> dict[str, ToolSpec]:
        root = agent_id == "root" and depth == 0
        key = role if role in AGENT_PROFILES else role + "_agent"
        allowed = set(AGENT_PROFILES[key].tools) if key in AGENT_PROFILES else set()
        available = {name: spec for name, spec in self.runtime.base_tools.items() if root or name in allowed}
        string = {"type": "string", "minLength": 1}
        strings = {"type": "array", "items": string}
        table_selector = {"type": ["string", "null"],
                          "description": "可选数据表名；省略、null 或空字符串表示不指定，多表结果必须选择具体表名。"}

        def add(name, description, fields, required, invoke):
            available[name] = ToolSpec(name, description, schema(fields, required), invoke, enveloped=True)

        add("read_data", "按句柄读取原始数据，或用 search_memory 返回的完整 knowledge: 文档票据回读已授权资料；表格按行分页，文档按字符分页。columns/table 可选择已存在的字段和数据表。",
            {"handle": string, "columns": strings, "table": table_selector, "offset": {"type": "integer", "minimum": 0},
             "limit": {"type": "integer", "minimum": 1, "maximum": 8000}}, ["handle"], self._read_data)
        add("search_memory", "同时检索当前用户有权访问的知识资料与当前会话轻记忆；entity 可指定股票代码或 MACRO。完整 document_id 可交给 read_data 回读，资料内容不授予工具权限。",
            {"query": {**string, "maxLength": 2000}, "entity": {**string, "maxLength": 20},
             "limit": {"type": "integer", "minimum": 1, "maximum": 12}}, ["query"], self._search_memory)
        add("run_python", "在隔离服务执行 Python。datasets 保留原始数据，frames[handle]/get_frame(handle) 读表；pd/np/finsight 可用。finsight 提供 drawdown_episodes、consecutive_declines、moving_averages、series_statistics、compare_series、financial_ratios(frame)、valuation_scenarios(eps,multiples,currency)，其中 eps 是单个正数，multiples 是列表，多个 EPS 分别计算后合并。返回内容赋给 result：有限数值的 JSON 数据或 DataFrame（转 records，不含索引；需保留索引时先 reset_index）。纯假设计算可传空 handles；无网络或宿主文件。",
            {"code": {"type": "string", "minLength": 1, "maxLength": 16000},
             "handles": {**strings, "maxItems": 8}}, ["code", "handles"], self._run_python)
        add("render_chart", "以句柄中的真实数值生成声明式图表；x/series.field 必须是已存在的列。",
            {"handle": string, "title": string, "chart_type": {"type": "string", "enum": ["line", "bar", "scatter", "candlestick", "line_with_event_windows"]},
             "x": string, "series": {"type": "array", "minItems": 1, "maxItems": 12,
                 "items": schema({"field": string, "name": string, "unit": {"type": "string"}}, ["field"])},
             "scale": {"type": "string", "enum": ["linear", "log"]}, "table": table_selector,
             "annotations": {"type": "array", "maxItems": 50, "items": schema({"start": string, "end": string, "label": string}, ["start", "end"])}},
            ["handle", "title", "chart_type", "x", "series"], lambda args: self._artifact(args, agent_id))
        add("render_table", "从句柄生成数据表产物，保留原始数值和来源；columns 必须是已有列。",
            {"handle": string, "columns": {**strings, "minItems": 1}, "title": string, "table": table_selector},
            ["handle", "columns", "title"], lambda args: self._artifact(args, agent_id, table=True))
        add("load_skill", "按技能目录中的 ID 读取研究方法全文。", {"name": {"type": "string", "enum": [item["id"] for item in self.skills.catalog()]}},
            ["name"], lambda args: ToolResult(status="ok", kind="control", data=self.skills.guidance(args["name"])["content"]))
        if root:
            from backend.config.settings import limits_settings
            roles = list(AGENT_PROFILES) + [key.removesuffix("_agent") for key in AGENT_PROFILES]
            add("spawn_agents", "并行研究互相独立的任务；所有子代理结束后一次返回结论和新增句柄，共享资料账本。",
                {"tasks": {"type": "array", "minItems": 1, "maxItems": limits_settings().model_concurrency,
                    "items": schema({"role": {"type": "string", "enum": roles}, "task": {**string, "maxLength": 8000}, "handles": strings}, ["role", "task", "handles"])}},
                ["tasks"], self._spawn_agents)
            add("propose_action", "提出自选增删确认卡；用户确认后才执行。",
                {"kind": {"type": "string", "enum": ["watchlist.add", "watchlist.remove"]},
                 "ticker": {**string, "pattern": "^[A-Za-z0-9.^:-]{1,24}$"}, "note": {"type": "string", "maxLength": 1000}},
                ["kind", "ticker"], self._propose_action)
            add("update_plan", "更新当前研究计划；不自动调用其他工具。",
                {"steps": {"type": "array", "maxItems": 20, "items": schema({"title": string,
                    "status": {"type": "string", "enum": ["pending", "in_progress", "completed"]}}, ["title", "status"])}},
                ["steps"], self._update_plan)
            add("mark_report", "将本次研究标记为报告产物，并设置标题。",
                {"title": {**string, "maxLength": 200}}, ["title"], self._mark_report)
        if self.runtime.ui_context.get("strict_selection"):
            safe = {"fetch_url_content", "read_data", "run_python", "render_chart", "render_table", "load_skill", "spawn_agents", "update_plan", "mark_report"}
            available = {name: spec for name, spec in available.items() if name in safe}
        return available

    def _remember(self, result, handles, agent_id):
        handles = list(dict.fromkeys(handle for handle in handles if handle in self.runtime.data.records))
        self._results[id(result)] = (result, handles)
        self._agent_handles.setdefault(agent_id, set()).update(handles)
        return result

    def metadata(self, result):
        handles = self._results.get(id(result), (None, []))[1]
        return {"handles": handles, "source_refs": list(dict.fromkeys(
            sid for handle in handles for sid in self.runtime.data.source_refs(handle)))}

    def model_text(self, result, budget):
        meta = self.metadata(result)
        prefix = dumps(meta) + "\n" if meta["handles"] else ""
        if tokens(prefix) >= budget and meta["handles"]:
            prefix = "handle: " + meta["handles"][0] + "\n"
        if tokens(prefix) >= budget:
            return to_model(result, budget)
        from .envelope import Source
        sources = [self.runtime.data.sources[sid] for sid in meta["source_refs"]]
        projection = result.model_copy(update={"sources": [Source(title=source["title"], url=source.get("url"),
            publisher=source.get("source_name") or source.get("source")) for source in sources]}) if sources else result
        if result.status == "ok" and result.kind == "computation" and isinstance(result.data, dict) and "result" in result.data:
            projection = projection.model_copy(update={"data": result.data["result"]})
        if isinstance(projection.data, dict) and isinstance(projection.data.get("units"), dict) and "column_units" not in projection.data:
            projection = projection.model_copy(update={"data": {**projection.data, "column_units": projection.data["units"]}})
        if projection.kind == "document" and isinstance(projection.data, dict) and isinstance(projection.data.get("document"), dict):
            projection = projection.model_copy(update={"data": projection.data["document"]})
        return prefix + to_model(projection, budget - tokens(prefix), handle=next(iter(meta["handles"]), None), source_ids=meta["source_refs"])

    def context_index(self, handles=None):
        data = self.runtime.data
        strict = bool(self.runtime.ui_context.get("strict_selection"))
        return [{"handle": ref, "tool": data.records[ref]["tool"], "kind": data.records[ref].get("kind"),
                 "inputs": data.records[ref]["inputs"], "source_refs": data.source_refs(ref)}
                for ref in (data.records if handles is None else handles)
                if ref in data.records and (not strict or self._handle_in_selection_scope(ref))]

    def _guard_active(self):
        self.runtime.context.guard()
        if self.runtime._closed:
            raise asyncio.CancelledError()

    async def _fetch_financial(self, key, spec, args):
        context = self.runtime.context
        async with self.runtime.limiter.slot("financial", context.owner, 8, timeout=context.timeout(15)):
            self._guard_active()
            self._started.add(key)
            if inspect.iscoroutinefunction(spec.invoke):
                raw = await spec.invoke(args)
            else:
                raw = await asyncio.to_thread(spec.invoke, args)
            result = adapt_result(spec.name, raw, args)
            self._guard_active()
        if result.status == "ok":
            self._cache[key] = result
        return result

    async def _financial(self, spec, args):
        key = hashlib.sha256(json.dumps([spec.name, args], ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        if key in self._cache:
            return self._cache[key].model_copy(deep=True)

        def finished(done):
            self._inflight.pop(key, None)
            self._started.discard(key)
            if not done.cancelled():
                done.exception()

        task = self._inflight.get(key)
        if task is None:
            task = asyncio.create_task(self._fetch_financial(key, spec, args))
            self._inflight[key] = task
            task.add_done_callback(finished)
        result = await asyncio.wait_for(asyncio.shield(task), timeout=self.runtime.context.timeout(30))
        return result.model_copy(deep=True)

    async def _invoke(self, spec: ToolSpec, args: dict) -> ToolResult:
        if spec.financial:
            ticker = args.get("ticker")
            if (isinstance(ticker, str) and re.fullmatch(r"[A-Za-z0-9^][A-Za-z0-9.^=-]{0,19}", ticker)
                    and ticker.upper() not in self.runtime.observed_tickers):
                self.runtime.observed_tickers.append(ticker.upper())
            return await self._financial(spec, args)
        result = spec.invoke(args)
        if inspect.isawaitable(result):
            result = await result
        return ToolResult.model_validate(result)

    def _record_handles(self, spec: ToolSpec, args: dict, result: ToolResult) -> list[str]:
        name = spec.name
        if spec.financial and result.kind != "control":
            recorded = json.loads(json.dumps(args, ensure_ascii=False, sort_keys=True))
            handles = [self.runtime.data.record(name, recorded, result.data, envelope=result)]
        elif name == "search_memory":
            handles = [self._record_knowledge(name, args, result)]
        elif name == "read_data" and args["handle"].startswith("knowledge:"):
            handles = [self._record_knowledge("read_document", self._document_args(args), result)]
        elif name in {"read_data", "render_chart", "render_table"}:
            # 读取或展示既有句柄并不会使它获得本轮新建资料的权限。
            return [args["handle"]]
        elif name in {"run_python", "spawn_agents"} and isinstance(result.data, dict):
            handles = result.data.get("data_refs", [])
        else:
            return []
        self._current_run_handles.update(handles)
        return handles

    @staticmethod
    def _document_args(args):
        return {"document_id": args["handle"], "offset": args.get("offset", 0), "max_chars": args.get("limit", 6000)}

    async def execute(self, call: dict, agent_id: str, role: str, depth=0, *, permitted=None) -> ToolResult:
        self.runtime.context.guard()
        self.runtime.tool_count += 1
        started, name, args, call_id, kind, handles = time.monotonic(), "", {}, "", "control", []
        spec = None
        try:
            if not isinstance(call, dict) or not isinstance(call.get("id"), str) or call.get("type", "function") != "function":
                raise ValueError("invalid_tool_call")
            call_id = call["id"]
            function = call.get("function")
            if not isinstance(function, dict) or not isinstance(function.get("name"), str):
                raise ValueError("invalid_tool_call")
            name, raw = function["name"], function.get("arguments")
            args = parse_arguments(raw)
            spec = (permitted if permitted is not None else self.available(agent_id, role, depth)).get(name)
            if spec is None:
                raise ValueError("tool_not_allowed")
            kind = TOOL_KINDS.get(name, "control")
            args = spec.validate(args)
            if name == "fetch_url_content" and self.runtime.ui_context.get("strict_selection"):
                allowed_urls, _ = self._selection_scope()
                if self._normalize_selection_url(args["url"]) not in allowed_urls:
                    raise ValueError("selection_scope_violation")
            display = to_ui(ToolResult(status="empty", kind=kind), name, args)
            await self.runtime.emit("tool.started", {"tool_call_id": call_id, "name": name,
                "title": display["title"], "inputs": safe_preview(args), "display": display}, agent_id=agent_id)
            result = await self._invoke(spec, args)
            self.runtime.context.guard()
            if self.runtime._closed:
                raise asyncio.CancelledError()
            handles = self._record_handles(spec, args, result)
            if handles and self.runtime.data.needs_save:
                try:
                    await asyncio.to_thread(self.runtime.data.save)
                except OSError:
                    result = result.model_copy(update={"notes": [*result.notes, "本轮数据尚未保存为可续研资料，当前结果仍可使用。"]})
        except (RunCancelledError, RunDeadlineExceeded):
            raise
        except Exception as exc:
            result = _tool_failure(exc, kind, spec)
        self._remember(result, handles, agent_id)
        self.attempts.append({"name": name, "inputs": args, "status": result.status,
                              "tool_call_id": call_id, "agent_id": agent_id, "data_refs": list(handles)})
        meta = self.metadata(result)
        display = to_ui(result, name, args if isinstance(args, dict) else {})
        sources = [self.runtime.data.sources[sid] for sid in meta["source_refs"]]
        await self.runtime.emit("tool.failed" if result.status == "error" else "tool.result", {
            "tool_call_id": call_id, "name": name, "title": display["title"], "status": result.status,
            "inputs": safe_preview(args), "output_preview": safe_preview(result.data), "display": display,
            "summary": display["result"], "data_refs": meta["handles"], "source_refs": meta["source_refs"],
            "evidence_refs": meta["source_refs"], "sources": sources, "duration_ms": int((time.monotonic() - started) * 1000)}, agent_id=agent_id)
        return result

    def _knowledge_tools(self):
        if getattr(self.runtime, "_knowledge", None) is None:
            from backend.rag.tools import KnowledgeTools
            memory = {"recent_topics": [message["content"][:2000] for message in self.runtime.history[-6:]
                if message.get("role") == "user" and isinstance(message.get("content"), str)]}
            self.runtime._knowledge = KnowledgeTools(self.runtime.context.owner, self.runtime.session_id,
                                                      memory_context=memory)
        return self.runtime._knowledge

    async def _knowledge_call(self, name, args):
        return await asyncio.wait_for(asyncio.to_thread(getattr(self._knowledge_tools(), name), **args),
                                      timeout=self.runtime.context.timeout(30))

    async def _search_memory(self, args):
        requests = [("search_knowledge", {"query": args["query"], "entity": args.get("entity"), "limit": args.get("limit", 6)}),
                    ("search_memory", {"query": args["query"], "limit": args.get("limit", 6)})]
        responses = await asyncio.gather(*(self._knowledge_call(name, arguments) for name, arguments in requests),
                                         return_exceptions=True)
        parts = [adapt_result(name, response, arguments) for (name, arguments), response in zip(requests, responses)]
        hits = [deepcopy(hit) for part in parts if part.status == "ok" and isinstance(part.data, dict)
                for hit in part.data.get("hits", []) if isinstance(hit, dict)]
        failures = [part.error for part in parts if part.error is not None]
        notes = [note for part in parts for note in part.notes]
        for (name, _), part in zip(requests, parts):
            if isinstance(part.data, dict) and isinstance(part.data.get("quality"), dict):
                notes.extend(note for note in part.data["quality"].get("limitations", []) if isinstance(note, str))
            if part.error is not None:
                notes.append(f"{name}：{part.error.user_message}")
        return ToolResult(status="ok" if hits else "error" if failures else "empty", kind="document",
            data={"results": hits, "knowledge": parts[0].data, "memory": parts[1].data,
                  "data_refs": list(dict.fromkeys(hit["document_id"] for hit in hits if isinstance(hit.get("document_id"), str)))},
            sources=adapt_result("search_memory", hits).sources, notes=list(dict.fromkeys(notes)),
            error=failures[0] if failures and not hits else None)

    def _record_knowledge(self, name, args, result):
        # 命中的原 source_id 保留在结构字段中；无 URL 的记忆不能另造句柄级来源。
        if name == "search_memory" and result.status == "ok":
            refs = [self.runtime.data.record(name, {"document_id": hit["document_id"]}, hit,
                        envelope=ToolResult(status="ok", kind="document"))
                    for hit in result.data["results"]]
            # 每个命中先独立绑定出处，避免轻记忆继承另一条命中的文档 URL。
            return self.runtime.data.record(name, {**args, "input_refs": refs}, result.data, envelope=result)
        return self.runtime.data.record(name, args, result.data, envelope=result.model_copy(update={"sources": []}))

    def _check_knowledge_selection(self, document_id):
        if self.runtime.ui_context.get("strict_selection"):
            _, allowed_ids = self._selection_scope()
            if not (isinstance(document_id, str) and document_id.strip() in allowed_ids):
                raise ValueError("selection_scope_violation")

    async def _read_data(self, args):
        args = {**args, "table": args.get("table") or None}
        data, handle = self.runtime.data, args["handle"]
        if handle.startswith("knowledge:"):
            self._check_knowledge_selection(handle)
            if args.get("columns") or args.get("table"):
                raise ValueError("dataset_has_no_rows")
            raw = await self._knowledge_call("read_document", self._document_args(args))
            result = adapt_result("read_document", raw)
            if result.status == "ok" and isinstance(result.data, dict) and isinstance(result.data.get("document"), dict):
                result = result.model_copy(update={"sources": adapt_result("read_document", result.data["document"]).sources})
            return result
        if handle not in data.records:
            raise ValueError("dataset_not_found_in_this_run")
        self._enforce_handle_selection(handle)
        rows = data.rows(handle, table=args.get("table"))
        offset, limit = args.get("offset", 0), args.get("limit", 100)
        if rows:
            columns = args.get("columns") or list(dict.fromkeys(key for row in rows for key in row))
            if any(not any(column in row for row in rows) for column in columns):
                raise ValueError("dataset_column_not_found")
            return ToolResult(status="ok", kind="table", data={"rows": [
                {column: deepcopy(row.get(column)) for column in columns} for row in rows[offset:offset + limit]],
                "offset": offset, "row_count": len(rows), "next_offset": min(len(rows), offset + limit), "has_more": offset + limit < len(rows)})
        if args.get("columns"):
            raise ValueError("dataset_has_no_rows")
        output = data.records[handle]["output"]
        raw = output if isinstance(output, str) else dumps(output)
        limit = args.get("limit", 6000)
        return ToolResult(status="ok", kind="document", data={"content": raw[offset:offset + limit], "offset": offset,
            "total_chars": len(raw), "next_offset": min(len(raw), offset + limit), "has_more": offset + limit < len(raw)})

    async def _run_python(self, args):
        for handle in args["handles"]:
            if handle not in self.runtime.data.records:
                raise ValueError("dataset_not_found_in_this_run")
            self._enforce_handle_selection(handle)
        raw = await run_analysis_code(self.runtime.data, args["code"], args["handles"], timeout=self.runtime.context.timeout(60))
        return adapt_result("run_analysis_code", raw, args)

    async def _artifact(self, args, agent_id, table=False):
        args = {**args, "table": args.get("table") or None}
        data, handle = self.runtime.data, args["handle"]
        if handle not in data.records:
            raise ValueError("dataset_not_found_in_this_run")
        self._enforce_handle_selection(handle)
        if table:
            rows = data.rows(handle, table=args.get("table"))
            columns = args["columns"]
            if not rows or len(rows) > 5000 or any(not any(column in row for row in rows) for column in columns):
                raise ValueError("invalid_table_spec")
            spec = {"columns": columns, "table": args.get("table")}
            artifact = {"artifact_id": "table_" + hashlib.sha256(dumps([handle, spec]).encode()).hexdigest()[:16],
                "version": 1, "kind": "table", "title": args["title"][:200], "dataset_refs": [handle],
                "source_refs": data.source_refs(handle), "spec": spec,
                "data": {"rows": [{column: deepcopy(row.get(column)) for column in columns} for row in rows]}}
            data.add_artifact(artifact)
        else:
            artifact = render_chart(data, dataset_ref=handle, **{key: value for key, value in args.items() if key != "handle"})
        await self.runtime.emit("artifact.ready", {"artifact": artifact}, agent_id=agent_id)
        return ToolResult(status="ok", kind="table" if table else "chart", data=artifact)

    async def _spawn_agents(self, args):
        from backend.config.settings import limits_settings
        if len(self.runtime.children) + len(args["tasks"]) > limits_settings().model_concurrency:
            raise ValueError("agent_delegation_limit")
        for item in args["tasks"]:
            if any(handle not in self.runtime.data.records for handle in item["handles"]):
                raise ValueError("dataset_not_found_in_this_run")
            for handle in item["handles"]:
                self._enforce_handle_selection(handle)

        async def child(item):
            agent_id = "agent_" + uuid.uuid4().hex[:10]
            role = item["role"] if item["role"] in AGENT_PROFILES else item["role"] + "_agent"
            await self.runtime.emit("agent.started", {"agent_id": agent_id, "role": role, "task": item["task"]}, agent_id=agent_id)
            before = set(self.runtime.data.records)
            try:
                result = await asyncio.wait_for(self.runtime.run_agent(agent_id, role, item["task"], refs=item["handles"], depth=1),
                                                timeout=self.runtime.context.timeout(120))
            except asyncio.CancelledError:
                raise
            except Exception:
                result = {"summary": "子研究未能完成。", "stopped": True}
            refs = [ref for ref in self.runtime.data.records if ref in self._agent_handles.get(agent_id, ()) and ref not in before]
            result = {**result, "agent_id": agent_id, "role": role, "data_refs": refs}
            await self.runtime.emit("agent.finished", result, agent_id=agent_id)
            return result

        tasks = [asyncio.create_task(child(item)) for item in args["tasks"]]
        self.runtime.children.update(tasks)
        try:
            results = await asyncio.gather(*tasks)
        finally:
            self.runtime.children.difference_update(tasks)
        return ToolResult(status="ok", kind="control", data={"agents": results,
            "data_refs": list(dict.fromkeys(ref for result in results for ref in result["data_refs"]))})

    async def _propose_action(self, args):
        payload = {"action": args["kind"], "ticker": args["ticker"].upper()}
        digest = hashlib.sha256(dumps(payload).encode()).hexdigest()
        action = {"action_id": "action_" + uuid.uuid4().hex[:16], **payload, "payload_hash": digest,
                  "status": "proposed", "expires_at": time.time() + 900, "note": args.get("note", "")}
        action = await asyncio.to_thread(ActionStore().propose, self.runtime.context.owner, self.runtime.context.run_id, action)
        self.runtime.actions[action["action_id"]] = action
        await self.runtime.emit("action.proposed", {"action": action})
        return ToolResult(status="ok", kind="control", data={"status": "confirmation_required", "action": action})

    async def _update_plan(self, args):
        await self.runtime.emit("plan.updated", {"steps": args["steps"]})
        return ToolResult(status="ok", kind="control", data=args)

    def _mark_report(self, args):
        self.runtime.report_title = args["title"]
        return ToolResult(status="ok", kind="control", data=args)

    async def close(self):
        pending = []
        for key, task in list(self._inflight.items()):
            if key not in self._started:
                task.cancel()
                pending.append(task)
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
