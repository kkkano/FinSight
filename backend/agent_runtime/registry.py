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
from .adapters import adapt_result, error_result
from .adapters.catalog import TOOL_KINDS, _RENDER_TOOL_NAMES as _RENDER_TOOLS, classify_tool_attempt
from .analysis import render_chart, run_analysis_code
from .context import dumps, tokens
from .data import DatasetRowsError
from .selection import SelectionScope, normalize_url
from .diagnostics import clean_text, error_info, safe_preview, visual_text
from .envelope import ToolError, ToolResult, to_model, to_ui
from .financial_tools import financial_tools as financial_tools, history_with_returns as history_with_returns
from .profiles import AGENT_PROFILES
from .svg_sanitizer import resolve_svg_bindings, sanitize_svg
from .tool_catalog import available_tools
from .tool_spec import ToolSpec, parse_arguments, schema as schema
from .skills import SkillCatalog, format_skills_index

def _attempt_category(name: str, spec: ToolSpec | None, result: ToolResult) -> str:
    return classify_tool_attempt(
        name,
        kind=result.kind,
        financial=bool(spec is not None and spec.financial),
    )


def _svg_handles(args: dict) -> list[str]:
    refs = list(args.get("data_refs") or [])
    refs.extend(binding["handle"] for binding in (args.get("bindings") or {}).values())
    return list(dict.fromkeys(refs))


def _svg_inputs(args: dict) -> dict:
    # 仅在参数校验成功后生成。画布与节点数等到重建成功再展示，避免二次解析源码。
    return {"title": visual_text(args["title"]), "alt": visual_text(args["alt"]),
            "svg_bytes": len(args["svg"].encode("utf-8")),
            "bindings_keys": sorted(visual_text(key) for key in args.get("bindings", {}) if isinstance(key, str))}


def _svg_output(result: ToolResult, inputs: dict) -> dict:
    if result.status == "ok":
        return {**inputs, **{key: result.data[key] for key in ("view_box", "node_count", "svg_bytes")}}
    if isinstance(result.data, dict) and result.data.get("violations"):
        return {"violations": [{key: visual_text(value) for key, value in item.items()}
                               for item in result.data["violations"]]}
    return {}


def _artifact_summary(result: ToolResult) -> ToolResult:
    if (result.status != "ok" or result.kind not in {"chart", "table"}
            or not isinstance(result.data, dict) or "artifact_id" not in result.data):
        return result
    summary = {key: result.data[key] for key in ("artifact_id", "kind", "dataset_refs", "source_refs")
               if key in result.data}
    summary["title"] = clean_text(str(result.data.get("title") or ""), 200)
    summary["summary"] = "已生成" + ("图表" if result.kind == "chart" else "表格") + "「" + summary["title"] + "」"
    return result.model_copy(update={"data": summary})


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
        self._enabled_tools: set[str] = set()
        self.attempts = []

    def _selection(self) -> SelectionScope | None:
        if self.runtime.ui_context.get("strict_selection"):
            return SelectionScope(self.runtime.ui_context, self.runtime.data, self._current_run_handles)
        return None

    def _available_handles(self) -> list[str]:
        """返回当前运行可供模型重试的资料句柄，不绕过选择范围。"""
        scope = self._selection()
        return [handle for handle, record in self.runtime.data.records.items()
                if record["status"] == "success" and (scope is None or scope.allows(handle))][-16:]

    def _require_handles(self, handles):
        scope = self._selection()
        for handle in handles:
            if handle not in self.runtime.data.records:
                raise ValueError("dataset_not_found_in_this_run")
            if scope and not scope.allows(handle):
                raise ValueError("selection_scope_violation")

    def skills_index(self):
        return format_skills_index(self.skills.catalog())

    def selected_skill_context(self):
        """显式选择的完整方法进入用户上下文，不模拟模型工具调用。"""
        return [self.skills.guidance(skill_id) for skill_id in self.skills.validate(self.runtime.ui_context.get("skill_ids"))]

    def available(self, agent_id, role, depth=0) -> dict[str, ToolSpec]:
        return available_tools(self, agent_id, role, depth)

    def _enable_tools(self, args: dict) -> ToolResult:
        requested = [str(name).strip() for name in (args.get("names") or []) if str(name).strip()]
        valid = [name for name in requested if name in self.runtime.base_tools]
        self._enabled_tools.update(valid)
        return ToolResult(
            status="ok",
            kind="control",
            data={"enabled": valid, "summary": f"已启用 {len(valid)} 项研究工具，可在下一轮直接调用。"},
        )

    def _remember(self, result, handles, agent_id):
        handles = list(dict.fromkeys(handle for handle in handles if handle in self.runtime.data.records))
        self._results[id(result)] = (result, handles)
        self._agent_handles.setdefault(agent_id, set()).update(handles)

    def _source_refs(self, handles):
        return list(dict.fromkeys(sid for handle in handles for sid in self.runtime.data.source_refs(handle)))

    def metadata(self, result):
        handles = self._results.get(id(result), (None, []))[1]
        return {"handles": handles, "source_refs": self._source_refs(handles)}

    def model_text(self, result, budget, *, tool_call_id: str | None = None,
                   tool_name: str | None = None, tool_target: str | None = None):
        meta = self.metadata(result)
        result = _artifact_summary(result)
        if isinstance(result.data, dict) and result.data.get("artifact_id"):
            # 工具资料可能有大量来源；先让模型读到定位 ID，再展示精简来源索引。
            return to_model(result, budget, tool_call_id=tool_call_id, tool_name=tool_name, tool_target=tool_target)
        prefix = dumps(meta) + "\n" if meta["handles"] else ""
        if tokens(prefix) >= budget and meta["handles"]:
            prefix = "handle: " + meta["handles"][0] + "\n"
        prefix_tokens = tokens(prefix)
        if prefix_tokens >= budget:
            return to_model(result, budget, tool_call_id=tool_call_id, tool_name=tool_name, tool_target=tool_target)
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
        return prefix + to_model(
            projection,
            budget - prefix_tokens,
            handle=next(iter(meta["handles"]), None),
            source_ids=meta["source_refs"],
            tool_call_id=tool_call_id,
            tool_name=tool_name,
            tool_target=tool_target,
        )

    def context_index(self, handles=None):
        data = self.runtime.data
        scope = self._selection()
        return [{"handle": ref, "tool": data.records[ref]["tool"], "kind": data.records[ref].get("kind"),
                 "inputs": data.records[ref]["inputs"], "source_refs": data.source_refs(ref)}
                for ref in (data.records if handles is None else handles)
                if ref in data.records and (not scope or scope.allows(ref))]

    def _guard_active(self):
        self.runtime.context.guard()
        if self.runtime._closed:
            raise asyncio.CancelledError()

    async def _fetch_financial(self, key, spec, args):
        context = self.runtime.context
        async with self.runtime.limiter.slot("financial", context.owner, 16, timeout=context.timeout(30)):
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
        cache_args = {k: v for k, v in args.items() if k != "retry_of"} if isinstance(args, dict) else args
        key = hashlib.sha256(json.dumps([spec.name, cache_args], ensure_ascii=False, sort_keys=True).encode()).hexdigest()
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
            clean_args = {k: v for k, v in args.items() if k != "retry_of"} if isinstance(args, dict) else args
            recorded = json.loads(json.dumps(clean_args, ensure_ascii=False, sort_keys=True))
            handles = [self.runtime.data.record(name, recorded, result.data, envelope=result)]
        elif name == "search_memory":
            handles = [self._record_knowledge(name, args, result)]
        elif name == "read_data" and args["handle"].startswith("knowledge:"):
            handles = [self._record_knowledge("read_document", self._document_args(args), result)]
        elif name in {"read_data", "render_chart", "render_table"}:
            # 读取或展示既有句柄并不会使它获得本轮新建资料的权限。
            return [args["handle"]]
        elif name == "render_svg":
            return _svg_handles(args) if result.status == "ok" else []
        elif name in {"run_python", "spawn_agents"} and isinstance(result.data, dict):
            handles = result.data.get("data_refs", [])
        else:
            return []
        self._current_run_handles.update(handles)
        return handles

    @staticmethod
    def _document_args(args):
        return {"document_id": args["handle"], "offset": args.get("offset", 0), "max_chars": args.get("limit", 6000)}

    async def execute_group(self, spec, compactor, messages, calls, permitted, window, turn_index) -> bool:
        self.runtime.stages[spec.agent_id] = "tool_execution"
        results = await asyncio.gather(*(
            self.execute(call, spec.agent_id, spec.role, spec.depth, permitted=permitted,
                         turn_index=turn_index, call_index=index)
            for index, call in enumerate(calls)
        ))
        submitted = False
        for call, result in zip(calls, results):
            compactor.bind(call["id"], self.metadata(result)["handles"], result)
            tool_target = None
            if result.status == "error":
                try:
                    parsed_args = parse_arguments((call.get("function") or {}).get("arguments"))
                except Exception:
                    parsed_args = {}
                if isinstance(parsed_args, dict):
                    for key in ("ticker", "symbol", "target", "entity", "benchmark", "index", "indicator", "series_id"):
                        val = parsed_args.get(key)
                        if isinstance(val, str) and val.strip():
                            tool_target = val.strip()
                            break
            messages.append({"role": "tool", "tool_call_id": call["id"],
                             "content": self.model_text(
                                 result,
                                 min(8000, int(window * .06)),
                                 tool_call_id=call.get("id"),
                                 tool_name=(call.get("function") or {}).get("name"),
                                 tool_target=tool_target,
                             )})
            if call["function"]["name"] in spec.terminal_tools and result.status == "ok":
                submitted = True
        return submitted

    async def execute(self, call: dict, agent_id: str, role: str, depth=0, *, permitted=None,
                      turn_index=0, call_index=0) -> ToolResult:
        self._guard_active()
        self.runtime.tool_count += 1
        started, name, inputs, call_id, kind, handles = time.monotonic(), "", {}, "", "control", []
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
            if name != "render_svg":
                inputs = args
            spec = (permitted if permitted is not None else self.available(agent_id, role, depth)).get(name)
            if spec is None:
                raise ValueError("tool_not_allowed")
            kind = TOOL_KINDS.get(name, "control")
            args = spec.validate(args)
            if name == "render_svg":
                inputs = _svg_inputs(args)
            if name == "fetch_url_content":
                scope = self._selection()
                if scope and normalize_url(args["url"]) not in scope.urls:
                    raise ValueError("selection_scope_violation")
            # 开始事件只有调用信息，尚未取得结果。
            preview = to_ui(ToolResult(status="empty", kind=kind), name, inputs)
            display = {key: preview[key] for key in ("kind", "title", "target")}
            await self.runtime.emit("tool.started", {"tool_call_id": call_id, "name": name,
                "title": display["title"], "inputs": safe_preview(inputs), "display": display}, agent_id=agent_id)
            # 排序坐标由循环分配，模型参数和工具记录只保留公开字段。
            invocation = {**args, "_position": (agent_id, turn_index, call_index)} if name in _RENDER_TOOLS else args
            result = await self._invoke(spec, invocation)
            self._guard_active()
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
        retry_of = (
            inputs.get("retry_of").strip()
            if isinstance(inputs, dict) and isinstance(inputs.get("retry_of"), str) and inputs.get("retry_of").strip()
            else None
        )
        self.attempts.append({
            "name": name,
            "kind": result.kind,
            "financial": bool(spec.financial) if spec is not None else False,
            "category": _attempt_category(name, spec, result),
            "inputs": inputs,
            "status": result.status,
            "error_code": result.error.code if result.error else None,
            "tool_call_id": call_id,
            "agent_id": agent_id,
            "turn_index": turn_index,
            "call_index": call_index,
            "retry_of": retry_of,
            "data_refs": list(handles),
        })
        meta = self.metadata(result)
        preview = _artifact_summary(result) if name in _RENDER_TOOLS else result
        display = to_ui(preview, name, inputs if isinstance(inputs, dict) else {})
        output = _svg_output(result, inputs) if name == "render_svg" else preview.data
        sources = [self.runtime.data.sources[sid] for sid in meta["source_refs"]]
        await self.runtime.emit("tool.failed" if result.status == "error" else "tool.result", {
            "tool_call_id": call_id, "name": name, "title": display["title"], "status": result.status,
            "inputs": safe_preview(inputs), "output_preview": safe_preview(output), "display": display,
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

    async def _read_data(self, args):
        args = {**args, "table": args.get("table") or None}
        data, handle = self.runtime.data, args["handle"]
        if handle.startswith("knowledge:"):
            scope = self._selection()
            if scope and handle.strip() not in scope.ids:
                raise ValueError("selection_scope_violation")
            if args.get("columns") or args.get("table"):
                raise ValueError("dataset_has_no_rows")
            raw = await self._knowledge_call("read_document", self._document_args(args))
            result = adapt_result("read_document", raw)
            if result.status == "ok" and isinstance(result.data, dict) and isinstance(result.data.get("document"), dict):
                result = result.model_copy(update={"sources": adapt_result("read_document", result.data["document"]).sources})
            return result
        self._require_handles([handle])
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
        self._require_handles(args["handles"])
        raw = await run_analysis_code(self.runtime.data, args["code"], args["handles"], timeout=self.runtime.context.timeout(60))
        return adapt_result("run_analysis_code", raw, args)

    def _artifact_data(self):
        revision = getattr(self.runtime, "revision_stream", None)
        return revision.data if revision else self.runtime.data

    async def _artifact(self, args, agent_id, table=False):
        args = {**args, "table": args.get("table") or None}
        agent_id, turn_index, call_index = args.pop("_position", (agent_id, 0, 0))
        replaces = args.pop("replaces_artifact_id", None)
        data = self._artifact_data()
        handle = args["handle"]
        self._require_handles([handle])
        if table:
            rows = data.rows(handle, table=args.get("table"))
            if not rows and not args.get("table"):
                raw_output = data.records[handle].get("output")
                if isinstance(raw_output, dict) and raw_output:
                    rows = [raw_output]
            columns = args["columns"]
            if not rows or len(rows) > 5000 or any(not any(column in row for row in rows) for column in columns):
                raise ValueError("invalid_table_spec")
            spec = {"columns": columns, "table": args.get("table")}
            artifact = {"artifact_id": "table_" + hashlib.sha256(dumps([handle, spec]).encode()).hexdigest()[:16],
                "version": 1, "kind": "table", "title": args["title"][:200], "dataset_refs": [handle],
                "source_refs": data.source_refs(handle), "spec": spec,
                "data": {"rows": [{column: deepcopy(row.get(column)) for column in columns} for row in rows]}}
        else:
            # 旧绘图函数会自行登记，隔离其写入后统一按实际调用位置暂存。
            artifact = render_chart(data.artifact_draft(), dataset_ref=handle,
                                    **{key: value for key, value in args.items() if key != "handle"})
        data.add_artifact(artifact, owner_agent_id=agent_id, turn_index=turn_index, call_index=call_index,
                          lifecycle="staged", replaces_artifact_id=replaces)
        return ToolResult(status="ok", kind="table" if table else "chart", data=artifact)

    async def _render_svg(self, args, agent_id, turn_index=0, call_index=0):
        agent_id, turn_index, call_index = args.get("_position", (agent_id, turn_index, call_index))
        data_refs = list(dict.fromkeys(args.get("data_refs") or []))
        bindings = args.get("bindings") or {}
        binding_handles = list(dict.fromkeys(binding["handle"] for binding in bindings.values()))

        # bindings 参与真实数值读取，必须严格验证。data_refs 只用于出处声明，
        # 失效时返回可恢复诊断，让模型删除失效出处后重试概念图。
        self._require_handles(binding_handles)
        records = self.runtime.data.records
        self._require_handles(ref for ref in data_refs if ref in records)
        if any(records[ref]["status"] != "success" for ref in binding_handles):
            raise ValueError("dataset_not_found_in_this_run")
        missing_data_refs = [ref for ref in data_refs if ref not in records or records[ref]["status"] != "success"]
        if missing_data_refs:
            return error_result("render_svg", "dataset_not_found_in_this_run", {
                "invalid_data_refs": missing_data_refs,
                "available_handles": self._available_handles(),
                "retry": {
                    "action": "remove_invalid_data_refs",
                    "remove": missing_data_refs,
                    "preserve_bindings": True,
                },
            }, retryable=True)
        handles = list(dict.fromkeys([*data_refs, *binding_handles]))
        diagram_mode = args.get("diagram_mode") or ("data_annotated" if bindings else "conceptual")
        if diagram_mode == "data_annotated" and not bindings:
            return error_result("render_svg", "svg_binding_required", {"violations": [{
                "code": "svg_binding_required",
                "path": "bindings",
                "detail": "diagram_mode 为 data_annotated 时必须通过 bindings 绑定已授权资料句柄，并在 <text>/<tspan> 中使用 {{key}} 占位符。",
            }]}, retryable=True)
        resolved, _, violations = resolve_svg_bindings(self.runtime.data, bindings, allowed_handles=set(handles))
        if violations:
            return error_result("render_svg", "svg_binding_unresolved", {"violations": violations[:10]}, retryable=True)

        res = sanitize_svg(
            args["svg"],
            resolved_bindings=resolved,
            enforce_bound_financial_numbers=True,
            require_bindings_used=(diagram_mode == "data_annotated"),
        )
        if not res.ok:
            codes = {item["code"] for item in res.violations}
            if "svg_unbound_numeric_literal" in codes:
                code = "svg_unbound_numeric_literal"
            elif "svg_binding_unresolved" in codes or "svg_binding_unused" in codes:
                code = "svg_binding_unresolved"
            else:
                code = "svg_validation_failed"
            return error_result("render_svg", code, {"violations": res.violations[:10]}, retryable=True)

        identity = dumps([args["title"], res.svg, sorted(handles)]).encode()
        dimensions = {"view_box": res.view_box, "node_count": res.node_count, "svg_bytes": res.svg_bytes}
        artifact = {
            "artifact_id": "svg_" + hashlib.sha256(identity).hexdigest()[:16],
            "version": 1, "kind": "svg", "title": args["title"][:200],
            "dataset_refs": handles, "source_refs": self._source_refs(handles),
            "data": {"svg": res.svg, "alt": args["alt"][:400], "caption": (args.get("caption") or "")[:400],
                     "diagram_mode": diagram_mode, **dimensions},
        }
        self._artifact_data().add_artifact(artifact, owner_agent_id=agent_id, turn_index=turn_index,
            call_index=call_index, lifecycle="staged", replaces_artifact_id=args.get("replaces_artifact_id"))
        return ToolResult(status="ok", kind="visual", data={
            "artifact_id": artifact["artifact_id"], "kind": "svg", "title": artifact["title"],
            **dimensions, "bindings_keys": sorted(bindings),
        })

    async def _spawn_agents(self, args):
        from backend.config.settings import limits_settings
        if len(self.runtime.children) + len(args["tasks"]) > limits_settings().model_concurrency:
            raise ValueError("agent_delegation_limit")
        self._require_handles(handle for item in args["tasks"] for handle in item["handles"])

        async def child(item):
            agent_id = "agent_" + uuid.uuid4().hex[:10]
            role = item["role"] if item["role"] in AGENT_PROFILES else item["role"] + "_agent"
            await self.runtime.emit("agent.started", {"agent_id": agent_id, "role": role, "task": item["task"]}, agent_id=agent_id)
            before = set(self.runtime.data.records)
            try:
                result = await asyncio.wait_for(self.runtime.run_agent(agent_id, role, item["task"], refs=item["handles"], depth=1),
                                                timeout=self.runtime.context.timeout(120))
            except Exception:
                result = {"summary": "子研究未能完成。", "stopped": True}
            refs = [ref for ref in self.runtime.data.records if ref in self._agent_handles.get(agent_id, ()) and ref not in before]
            data = self._artifact_data()
            artifact_ids = [item["artifact_id"] for item in data.fallback_stageable_artifacts(agent_id)]
            result = {**result, "agent_id": agent_id, "role": role, "data_refs": refs, "artifact_ids": artifact_ids}
            await self.runtime.emit("agent.finished", result, agent_id=agent_id)
            return result

        tasks = [asyncio.create_task(child(item)) for item in args["tasks"]]
        self.runtime.children.update(tasks)
        try:
            results = await asyncio.gather(*tasks)
        finally:
            self.runtime.children.difference_update(tasks)
        return ToolResult(status="ok", kind="control", data={
            "artifact_ids": list(dict.fromkeys(key for result in results for key in result["artifact_ids"])),
            "agents": results,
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
        steps = [{"title": clean_text(step["title"].strip()), "status": step["status"]} for step in args["steps"]]
        completed = steps and all(step["status"] == "completed" for step in steps)
        self.runtime.followups = [clean_text(item) for item in args.get("followups", [])] if completed else []
        await self.runtime.emit("plan.updated", {"steps": steps})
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
