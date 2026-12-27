"""依据结构事实交付并持久化；正文始终是模型实际生成的原文。"""
import asyncio
import json
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import inspect
import logging
import re
import time

from backend.services.run_context import RunCancelledError, RunContext, run_context_scope

from .citations import references
from .context import dumps, tokens
from .events import AnswerStream
from .loop import AgentSpec, run
from .limits import CapacityExceeded
from .presentation import published_artifacts, review_view
from .verifier import REVIEW_TIMEOUT_SECONDS, review_answer, should_review

logger = logging.getLogger(__name__)


def _report_id(owner: str, run_id: str) -> str:
    material = f"{owner}:{run_id}".encode("utf-8")
    return f"rpt_{hashlib.sha256(material).hexdigest()[:24]}"


def _extract_summary(response: str, limit: int = 240) -> str:
    in_fence = False
    lines: list[str] = []
    for raw in str(response or "").splitlines():
        stripped = raw.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence or not stripped or stripped.startswith("|") or stripped.startswith("---"):
            if lines:
                break
            continue
        if stripped.startswith("#"):
            if lines:
                break
            continue
        cleaned = re.sub(r"^\s*[-*+]\s+", "", stripped)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if cleaned:
            lines.append(cleaned)
        if sum(len(item) for item in lines) >= limit:
            break
    summary = " ".join(lines).strip()
    if not summary:
        summary = re.sub(r"\s+", " ", str(response or "")).strip()
    return summary[:limit]


async def _within_budget(runtime, seconds, operation):
    """阶段预算只缩短原截止时间；身份、用量和取消信号保持共享。"""
    parent = runtime.context
    context = RunContext(owner=parent.owner, entry=parent.entry, run_id=parent.run_id,
        deadline=min(parent.deadline, time.monotonic() + seconds), selected_model=parent.selected_model,
        cancelled=parent.cancelled, quota_checker=parent.quota_checker)
    context.usage = parent.usage
    runtime.context = context
    try:
        with run_context_scope(context):
            async with asyncio.timeout(context.remaining_seconds):
                return await operation()
    finally:
        runtime.context = parent


async def initial_answer(runtime):
    if should_review(runtime):
        with runtime.budget.hold_for_review():
            return await _generate_answer(runtime)
    return await _generate_answer(runtime)


async def _generate_answer(runtime):
    remaining = runtime.context.remaining_seconds
    reserve = min(REVIEW_TIMEOUT_SECONDS, remaining * .25) if should_review(runtime) else 0.0
    try:
        return await _within_budget(runtime, remaining - reserve, runtime.run_agent)
    except (TimeoutError, CapacityExceeded) as exc:
        if isinstance(exc, CapacityExceeded) and str(exc) != "run_token_budget_exhausted":
            raise
        if not runtime.root_content:
            raise
        if runtime._stream_text:
            partial = runtime._stream_text
            runtime._answer_parts.append((partial, "length"))
            runtime._stream_text = ""
            runtime.transcripts["root"].append({"role": "assistant", "content": partial})
        stopped = "token_budget" if isinstance(exc, CapacityExceeded) else "deadline"
        return {"stopped": stopped, "summary": runtime.root_content}


async def _review(runtime, answer):
    review = await review_answer(review_view(runtime), answer, model=runtime.role_models.get("reviewer"),
                                 max_seconds=min(REVIEW_TIMEOUT_SECONDS, runtime.context.remaining_seconds))
    runtime.reviews.append(review)
    return review


async def _continue_answer(runtime, review, pending, revise):
    agent_id = "report_revision" if revise else "root"
    transcript = runtime.transcripts["root"]
    instruction = "只追加交付新增要求，不重复、不改写之前已交付的文字。需要的资料与产物由你调用工具取得。"
    if revise:
        instruction = "根据核查意见修订报告，保留有依据的内容；可以继续调用工具，输出完整修订稿。"
        transcript = deepcopy(transcript)
        runtime.compactors[agent_id] = runtime.compactors["root"]
    elif review:
        instruction = "只追加交付尚未完成的事项和新增要求，不重复、不改写之前已交付的文字。需要的资料与产物由你调用工具取得。"
    task = {"instruction": instruction, "existing_answer": runtime.root_content, "additional_user_messages": pending}
    if review:
        task["review"] = review
    spec = AgentSpec(agent_id=agent_id, max_turns=4, emit_reasoning=not revise,
                     tools=runtime.registry.available("root", "research_lead"))
    return await _within_budget(runtime, min(120, runtime.context.remaining_seconds * .65),
                                lambda: run(runtime, spec, dumps(task), transcript=transcript))


async def _commit_revision(runtime, stream, review_id, sink):
    originals = [key for key, block in sink.blocks.items()
                 if block["kind"] in {"text", "artifact"} and block.get("content_phase") != "progress"]
    version = {"revision_id": "report_revision_" + review_id, "revision_of": originals,
               "review_id": review_id, "revision": 1, "content_phase": "answer"}
    blocks = [{**block, **version} for block in stream.blocks.values() if block.get("content_phase") != "progress"]
    artifact_ids = [block["artifact"]["artifact_id"] for block in blocks if block["kind"] == "artifact"]
    content = stream.content
    runtime.data.commit_artifact_revision(stream.data, artifact_ids)
    runtime.unknown_artifact_refs.extend(stream.assembler.unknown_artifact_refs)
    runtime.report_revision = {**version, "content": content, "original": runtime.root_content}
    # 兼容只识别单段修订事件的客户端，新客户端按 blocks 一次切换整组。
    first_text_id = next(block["id"] for block in blocks if block["kind"] == "text")
    await runtime.emit("content.revised", {**version, "block_id": first_text_id,
                                            "text": content, "blocks": blocks})


async def review_delivery(runtime, result, sink):
    """核查与追加共享一次交付机会，最后一次取走追加要求后关闭入口。"""
    review = None
    if should_review(runtime):
        await runtime.emit("answer.completed", {"status": "completed", "review_pending": True})
        review = await _review(runtime, runtime.root_content)
    runtime.accepting_instructions = False
    pending = runtime.drain("root")
    complete = review is not None and review["status"] == "completed"
    missing = complete and any(not item["met"] for item in review.get("coverage", []))
    revise = bool(complete and runtime.report_title and review.get("findings"))
    if runtime.ui_context.get("retry_review_only") or not (pending or missing or revise):
        return result
    phase = "revision" if revise else "continuation"
    if revise:
        stream = runtime.revision_stream = AnswerStream(runtime, revision=True)
    try:
        continuation = await _continue_answer(runtime, review, pending, revise)
    except RunCancelledError:
        raise
    except TimeoutError:
        return {**result, "stopped": f"{phase}_deadline"}
    except CapacityExceeded as exc:
        if str(exc) != "run_token_budget_exhausted":
            raise
        return {**result, "stopped": f"{phase}_token_budget"}
    except Exception as exc:
        if not revise:
            raise
        logger.warning("修订未完成，保留原版报告 error_type=%s", type(exc).__name__)
        return {**result, "stopped": "revision_failed"}
    finally:
        runtime.revision_stream = None
    if review is None:
        return continuation
    if revise:
        if continuation["stopped"] != "completed":
            return {**result, "stopped": continuation["stopped"]}
        if not stream.content.strip():
            return {**result, "stopped": "revision_empty"}
        await _commit_revision(runtime, stream, review["review_id"], sink)
    answer = runtime.report_revision["content"] if runtime.report_revision else runtime.root_content
    await _review(runtime, answer)
    return continuation


def _research_tickers(runtime) -> list[str]:
    context = runtime.ui_context
    symbols = []
    if context.get("source_view") == "dashboard" and context.get("source_tab") == "compare":
        selections = context.get("selections") or [context.get("selection")]
        for item in selections[:2]:
            if isinstance(item, dict) and item.get("type") == "doc":
                symbols.append(item.get("id"))
    symbols.extend(runtime.observed_tickers)
    if not symbols:
        symbols.append(context.get("active_symbol"))
    return list(dict.fromkeys(symbol.upper() for symbol in symbols
                              if isinstance(symbol, str) and re.fullmatch(r"[A-Za-z0-9^][A-Za-z0-9.^=-]{0,31}", symbol)))


def build_report(runtime, response, quality):
    citations = [{"source_id": str(key), "title": source.get("title", ""), "url": source.get("url") or "",
                  "published_date": str(source.get("published_date") or source.get("as_of") or "")}
                 for key, source in runtime.data.sources.items()]
    generated_at = datetime.now(timezone.utc).isoformat()
    return {"report_id": _report_id(runtime.context.owner, runtime.context.run_id),
            "ticker": ", ".join(_research_tickers(runtime)) or "RESEARCH",
            "company_name": "", "title": runtime.report_title or "研究报告",
            "summary": _extract_summary(response),
            "generated_at": generated_at,
            "synthesis_report": response,
            "sentiment": "unknown", "confidence_score": None,
            "sections": [{"title": runtime.report_title or "研究报告", "order": 0,
                          "contents": [{"type": "text", "content": response,
                                        "citation_refs": references(response, runtime.data.sources)["resolved"]}]}],
            "citations": citations, "report_quality": quality,
            "meta": {"runtime": "agent_runtime", "model": runtime.model.config.model,
                     "run_id": runtime.context.run_id, "session_id": runtime.session_id,
                     "artifacts": deepcopy(published_artifacts(runtime.data)),
                     "reviews": deepcopy(runtime.reviews),
                     "report_revision": deepcopy(runtime.report_revision),
                     "source_count": len(citations), "report_quality": quality}}


def _context_breakdown(runtime) -> dict | None:
    """优先返回实际模型请求发包前采集的上下文分项及供应商 usage；缺省时回退到 transcript 统计，并合并历史裁剪状态。"""
    from .turn_budget import AUTO_COMPACT_RATIO, compute_effective_input_budget

    projection = getattr(runtime, "history_projection", None)

    def _with_projection(payload: dict) -> dict:
        if isinstance(projection, dict) and projection.get("truncated_for_window"):
            payload["truncated_for_window"] = True
            if projection.get("fallback_reason"):
                payload["fallback_reason"] = projection["fallback_reason"]
            if isinstance(projection.get("omitted_messages"), int):
                payload["omitted_messages"] = projection["omitted_messages"]
        return payload

    captured = getattr(runtime, "last_turn_context", None)
    if isinstance(captured, dict) and isinstance(captured.get("context_window"), int) and captured["context_window"] > 0:
        return _with_projection(deepcopy(captured))
    model_cfg = getattr(getattr(runtime, "model", None), "config", None)
    window = getattr(model_cfg, "context_window", None)
    transcripts = getattr(runtime, "transcripts", None)
    root_messages = transcripts.get("root") if isinstance(transcripts, dict) else None
    if not isinstance(window, int) or window <= 0 or not isinstance(root_messages, list):
        return None
    system_tokens = 0
    history_tokens = 0
    tool_tokens = 0
    assistant_tokens = 0
    for msg in root_messages:
        if not isinstance(msg, dict):
            continue
        role = msg.get("role")
        count = tokens(msg)
        if role == "system":
            system_tokens += count
        elif role == "user":
            history_tokens += count
        elif role == "tool":
            tool_tokens += count
        elif role == "assistant":
            if msg.get("tool_calls"):
                tool_tokens += count
            else:
                assistant_tokens += count
    used = system_tokens + history_tokens + tool_tokens + assistant_tokens
    max_output = getattr(model_cfg, "max_output", 8192) or 8192
    run_budget_max = getattr(getattr(runtime, "budget", None), "maximum", 0) or 0
    output_mode = (getattr(runtime, "ui_context", None) or {}).get("output_mode")
    if not output_mode and getattr(runtime, "report_title", None):
        output_mode = "report"
    effective_budget = compute_effective_input_budget(
        window=window,
        max_output=int(max_output),
        system_tokens=system_tokens,
        run_budget_limit=run_budget_max if run_budget_max > 0 else None,
        output_mode=output_mode,
        review_enabled=should_review(runtime),
    )
    return _with_projection({
        "context_window": window,
        "max_output": getattr(model_cfg, "max_output", None),
        "effective_input_budget": effective_budget,
        "history_budget": effective_budget,
        "auto_compact_ratio": AUTO_COMPACT_RATIO,
        "auto_compact_threshold": int(effective_budget * AUTO_COMPACT_RATIO),
        "history_budget_ratio": round(min(1.0, history_tokens / max(1, effective_budget)), 4),
        "used_tokens": used,
        "estimated_input_tokens": used,
        "system_tokens": system_tokens,
        "history_tokens": history_tokens,
        "tool_tokens": tool_tokens,
        "current_input_tokens": 0,
        "assistant_tokens": assistant_tokens,
        "measurement_source": "estimated_input",
        "model": getattr(model_cfg, "model", None),
        "effort": getattr(model_cfg, "effort", None),
        "session_id": getattr(runtime, "session_id", None),
        "run_id": getattr(getattr(runtime, "context", None), "run_id", None),
    })


async def completed_event(runtime, result, sink, deps):
    result = await review_delivery(runtime, result, sink)
    response = runtime.report_revision["content"] if runtime.report_revision else runtime.root_content
    review = runtime.reviews[-1] if runtime.reviews else None
    cited = references(response, runtime.data.sources)
    selected = set(cited["resolved"])
    for artifact in published_artifacts(runtime.data):
        for value in artifact.get("source_refs", []):
            key = str(value)
            if key in runtime.data.sources:
                selected.add(key)
    # 按执行顺序与结构化类别/目标口径判定未恢复失败；仅外部资料缺口触发前端“补取缺失资料”。
    from .adapters.catalog import classify_tool_attempt
    series_tools = {
        "get_stock_historical_data", "get_price_history", "get_us_extended_hours", "get_market_benchmark_history",
    }
    search_tools = {
        "search", "web_search", "search_news",
    }

    def _first_str(inputs: dict, fields: tuple[str, ...]) -> str | None:
        for field in fields:
            value = inputs.get(field)
            if isinstance(value, str) and value.strip():
                return value.strip()
        return None

    def _classify_attempt(row: dict) -> str:
        return classify_tool_attempt(
            str(row.get("name") or ""),
            kind=row.get("kind"),
            financial=bool(row.get("financial")),
            explicit_category=row.get("category"),
        )

    def _attempt_scope(row: dict, category: str) -> tuple:
        name = row.get("name")
        inputs = row.get("inputs") if isinstance(row.get("inputs"), dict) else {}
        if category == "compute":
            # 不同计算脚本即便使用同一批 handles 也不能互相抵消，只接受显式 retry_of。
            return (category, name, "call", row.get("tool_call_id"))
        if category == "render":
            return (
                category,
                name,
                _first_str(inputs, ("handle",)),
                _first_str(inputs, ("chart_type",)),
                _first_str(inputs, ("title",)),
                _first_str(inputs, ("replaces_artifact_id",)),
            )
        if category == "control":
            if name == "propose_action":
                ticker = _first_str(inputs, ("ticker",))
                return (category, name, inputs.get("kind"), ticker.upper() if ticker else None)
            return (category, name, dumps(inputs))
        if name in series_tools:
            target = _first_str(inputs, ("ticker", "symbol", "benchmark", "index"))
            return (
                category,
                name,
                target.upper() if target else None,
                inputs.get("period"),
                inputs.get("interval"),
                inputs.get("session"),
                inputs.get("start_date"),
                inputs.get("end_date"),
            )
        if name == "data_api_call":
            endpoint = _first_str(inputs, ("endpoint",))
            params = inputs.get("params") if isinstance(inputs.get("params"), dict) else {}
            return (category, name, endpoint, dumps(params))
        if name in {"fetch_url_content", "fetch_url"}:
            return (category, name, _first_str(inputs, ("url",)))
        if name in search_tools:
            from backend.config.ticker_mapping import normalize_ticker
            task = _first_str(inputs, ("search_task_id", "task_id"))
            target = _first_str(inputs, ("ticker", "symbol", "entity", "target"))
            query_text = _first_str(inputs, ("query",))
            key = " ".join(query_text.lower().split()) if query_text else row.get("tool_call_id")
            return (category, name, row.get("agent_id"), task, normalize_ticker(target) if target else None, key)
        target = _first_str(inputs, ("ticker", "symbol", "endpoint", "indicator", "series_id", "cik", "holder"))
        qualifier = _first_str(inputs, ("period", "statement", "form", "table", "report_type", "frequency", "metric"))
        return (category, name, target.upper() if target else None, qualifier)

    attempts = list(getattr(runtime.registry, "attempts", []) or [])
    annotated = []
    for row in attempts:
        category = _classify_attempt(row)
        annotated.append((row, category, _attempt_scope(row, category)))

    def _is_strictly_later_turn(earlier: dict, later: dict) -> bool:
        t_earlier = earlier.get("turn_index")
        t_later = later.get("turn_index")
        if type(t_earlier) is int and type(t_later) is int:
            return t_later > t_earlier
        return True

    def _retry_target(row: dict) -> str | None:
        direct = row.get("retry_of")
        if isinstance(direct, str) and direct.strip():
            return direct.strip()
        inputs = row.get("inputs")
        if isinstance(inputs, dict):
            raw = inputs.get("retry_of")
            if isinstance(raw, str) and raw.strip():
                return raw.strip()
        return None

    fallback_data_tools = search_tools | {"fetch_url_content", "fetch_url", "data_api_call"}

    def _is_cross_tool_data_fallback(earlier_name: str, later_name: str, category: str) -> bool:
        return (
            category == "data"
            and earlier_name not in fallback_data_tools
            and later_name in fallback_data_tools
        )

    def _compatible_retry_tool(earlier_name: str, later_name: str, category: str = "data") -> bool:
        if earlier_name == later_name:
            return True
        if earlier_name in search_tools and later_name in search_tools:
            return True
        if earlier_name in series_tools and later_name in series_tools:
            return True
        url_tools = {"fetch_url_content", "fetch_url"}
        if earlier_name in url_tools and later_name in url_tools:
            return True
        if _is_cross_tool_data_fallback(earlier_name, later_name, category):
            return True
        return False

    def _retry_matches_target(earlier: dict, later: dict, category: str, earlier_scope: tuple, later_scope: tuple) -> bool:
        earlier_agent = earlier.get("agent_id")
        later_agent = later.get("agent_id")
        if earlier_agent and later_agent and earlier_agent != later_agent:
            return False
        earlier_name = str(earlier.get("name") or "")
        later_name = str(later.get("name") or "")
        if not _compatible_retry_tool(earlier_name, later_name, category):
            return False
        if _is_cross_tool_data_fallback(earlier_name, later_name, category):
            from backend.config.ticker_mapping import normalize_ticker
            earlier_inputs = earlier.get("inputs") if isinstance(earlier.get("inputs"), dict) else {}
            later_inputs = later.get("inputs") if isinstance(later.get("inputs"), dict) else {}
            e_target = _first_str(earlier_inputs, ("ticker", "symbol", "benchmark", "index", "cik", "holder", "indicator", "series_id"))
            l_target = _first_str(later_inputs, ("target", "ticker", "symbol", "entity"))
            if e_target and l_target:
                return normalize_ticker(e_target) == normalize_ticker(l_target)
            if e_target and later_name in search_tools:
                query_text = (_first_str(later_inputs, ("query",)) or "").upper()
                norm_e = normalize_ticker(e_target).upper()
                base_e = norm_e.split(".")[0]
                return norm_e in query_text or (len(base_e) >= 2 and base_e in query_text)
            return True
        if category == "compute":
            # 计算任务必须使用相同输入 handles，避免无关数据集计算掩盖原失败。
            earlier_inputs = earlier.get("inputs") if isinstance(earlier.get("inputs"), dict) else {}
            later_inputs = later.get("inputs") if isinstance(later.get("inputs"), dict) else {}
            e_raw = earlier_inputs.get("handles") if isinstance(earlier_inputs.get("handles"), list) else earlier_inputs.get("dataset_refs")
            l_raw = later_inputs.get("handles") if isinstance(later_inputs.get("handles"), list) else later_inputs.get("dataset_refs")
            e_handles = tuple(sorted({str(h).strip() for h in (e_raw or []) if isinstance(h, str) and h.strip()}))
            l_handles = tuple(sorted({str(h).strip() for h in (l_raw or []) if isinstance(h, str) and h.strip()}))
            return e_handles == l_handles
        if earlier_name in search_tools:
            if earlier_scope[2:5] != later_scope[2:5]:
                return False
            # 仅在显式携带一致 search_task_id 时允许改写查询重试，否则要求规范化查询完全一致。
            return bool(earlier_scope[3] or earlier_scope[5] == later_scope[5])
        return earlier_scope == later_scope

    unresolved_by_input: dict[tuple, tuple[dict, str]] = {}
    # 倒序沿显式 retry_of 关系传递恢复，保留每一跳的角色、任务、主体与轮次先后检查。
    recovered_indices: set[int] = set()
    for index in reversed(range(len(annotated))):
        row, category, scope = annotated[index]
        if row.get("status") != "error":
            continue
        row_call_id = row.get("tool_call_id")
        recovered = any(
            (later.get("status") == "ok" or (later_index in recovered_indices and _retry_target(later) is not None))
            and later_category == category
            and _is_strictly_later_turn(row, later)
            and (
                (
                    isinstance(row_call_id, str)
                    and bool(row_call_id)
                    and _retry_target(later) == row_call_id
                    and _retry_matches_target(row, later, category, scope, later_scope)
                )
                or (_retry_target(later) is None and later_scope == scope)
            )
            for later_index, (later, later_category, later_scope) in enumerate(annotated[index + 1:], index + 1)
        )
        if recovered:
            recovered_indices.add(index)
            continue
        dedupe_key = (row.get("name"), dumps(row.get("inputs") if isinstance(row.get("inputs"), dict) else {}))
        unresolved_by_input.setdefault(dedupe_key, (row, category))

    data_errors = [row for row, category in unresolved_by_input.values() if category == "data"]
    compute_errors = [row for row, category in unresolved_by_input.values() if category == "compute"]
    render_errors = [row for row, category in unresolved_by_input.values() if category == "render"]
    control_errors = [row for row, category in unresolved_by_input.values() if category == "control"]
    subagent_errors = [row for row in control_errors if row.get("name") in {"spawn_agents", "delegate_research"}]
    action_errors = [row for row in control_errors if row.get("name") == "propose_action"]
    other_control_errors = [
        row for row in control_errors
        if row.get("name") not in {"spawn_agents", "delegate_research", "propose_action"}
    ]
    reasons = []
    if runtime.unknown_artifact_refs:
        reasons.append({"code": "unknown_artifact_refs", "severity": "warn",
                        "artifact_ids": list(dict.fromkeys(runtime.unknown_artifact_refs))})
    if cited["unknown"]:
        reasons.append({"code": "unknown_citations", "severity": "warn", "source_ids": cited["unknown"]})
    if data_errors:
        reasons.append({"code": "partial_tool_failure", "severity": "warn", "count": len(data_errors)})
    if compute_errors:
        reasons.append({"code": "partial_compute_failure", "severity": "warn", "count": len(compute_errors)})
    if render_errors:
        reasons.append({"code": "partial_render_failure", "severity": "warn", "count": len(render_errors)})
    if subagent_errors:
        reasons.append({"code": "subagent_execution_failed", "severity": "warn", "count": len(subagent_errors)})
    if action_errors:
        reasons.append({"code": "action_proposal_failed", "severity": "warn", "count": len(action_errors)})
    if other_control_errors:
        reasons.append({"code": "partial_control_failure", "severity": "warn", "count": len(other_control_errors)})
    if result["stopped"] in {"revision_failed", "revision_empty"}:
        reasons.append({"code": result["stopped"], "severity": "warn"})
    elif result["stopped"] != "completed":
        reasons.append({"code": "run_budget_exhausted", "severity": "warn"})
    coverage = review.get("coverage") if isinstance(review, dict) else None
    has_coverage = isinstance(coverage, list) and len(coverage) > 0
    if review:
        if review["status"] != "completed":
            reasons.append({"code": review["error_code"], "severity": "warn"})
        elif review["verdict"] != "pass" or review["findings"]:
            reasons.append({"code": "review_" + review["verdict"], "severity": "warn"})
        if has_coverage and any(not item.get("met") for item in coverage):
            reasons.append({"code": "unmet_requirements", "severity": "warn"})
    blocked = not response.strip() or bool(cited["unknown"])
    if runtime.report_title:
        if not selected:
            reasons.append({"code": "missing_citations", "severity": "block"})
            blocked = True
        if review and review.get("status") == "completed" and not has_coverage:
            reasons.append({"code": "missing_coverage", "severity": "block"})
            blocked = True
        if (not review or review["status"] != "completed" or review["verdict"] != "pass"
                or review.get("findings") or result["stopped"] != "completed"
                or not has_coverage or any(not item.get("met") for item in coverage)):
            blocked = True
    quality = {"state": "block" if blocked else "warn" if reasons else "pass",
               "answer_status": "blocked" if blocked else ("partial" if reasons else "answered"),
               "reasons": reasons,
               "source_count": len(runtime.data.sources), "evidence_ledger": list(runtime.data.sources.values()),
               "publishable": not blocked, "review": review}
    await asyncio.to_thread(runtime.data.save)
    report = build_report(runtime, response, quality) if runtime.report_title else None
    context_usage = _context_breakdown(runtime)
    model_cfg = getattr(getattr(runtime, "model", None), "config", None)
    metrics = {**runtime.context.usage.summary(), "tool_calls": runtime.tool_count,
               "runtime": "agent_runtime", "stopped": result["stopped"]}
    if model_cfg is not None:
        metrics.update({
            "model": getattr(model_cfg, "model", None),
            "effort": getattr(model_cfg, "effort", None),
            "context_window": getattr(model_cfg, "context_window", None),
            "max_output": getattr(model_cfg, "max_output", None),
        })
    if context_usage is not None:
        metrics["context_usage"] = context_usage
    tickers = _research_tickers(runtime)
    event = {**sink.snapshot(), "type": "done", "schema_version": "2", "run_id": runtime.context.run_id,
             "response": response, "reviews": deepcopy(runtime.reviews), "report_revision": deepcopy(runtime.report_revision),
             "review_revision": deepcopy(runtime.ui_context.get("review_revision")),
             "session_id": runtime.session_id, "message_id": sink.message_id, "success": True,
             "run_status": "completed", "answer_status": "partial" if blocked or reasons else "answered",
             "quality": quality, "report_quality": quality, "publishable": not blocked,
             "report": report if not blocked else None, "blocked_report": report if blocked else None,
             "quality_blocked": blocked, "tickers": tickers, "price_levels": [],
             "current_focus": next(iter(tickers), None), "actions": list(runtime.actions.values()),
             "evidence_pool": [source for key, source in runtime.data.sources.items() if str(key) in selected],
             "metrics": metrics}
    if runtime.ui_context.get("research_ref"):
        event["research_ref"] = deepcopy(runtime.ui_context["research_ref"])
    suggestions = (review or {}).get("followups") or getattr(runtime, "followups", [])
    followups = list(dict.fromkeys(item.strip()[:120] for item in suggestions if item.strip()))
    if followups:
        event["followups"] = followups[:3]
    if getattr(runtime, "compaction_checkpoint", None):
        event["compaction_checkpoint"] = deepcopy(runtime.compaction_checkpoint)
    if getattr(runtime, "ui_context", None) and runtime.ui_context.get("images"):
        event["has_transient_images"] = True
    return event


async def update_session_after_commit(runtime, committed, deps) -> None:
    updater = getattr(deps, "update_session_context", None)
    if not callable(updater):
        return
    if committed.get("type") != "done" or committed.get("persistence_status") not in {"saved", "ephemeral"}:
        return
    try:
        updated = updater(
            thread_id=runtime.session_id,
            original_query=runtime.query,
            response_markdown=str(committed.get("response") or ""),
            subject={"tickers": committed.get("tickers", list(runtime.observed_tickers))},
            skip_context=False,
        )
        if inspect.isawaitable(updated):
            await updated
    except Exception as exc:
        logger.warning("会话内存上下文更新失败 session_id=%s error_type=%s", runtime.session_id, type(exc).__name__)


async def persist_event(event, deps):
    if getattr(deps, "persist_run_event", None) is None:
        return {**event, "persistence_status": "ephemeral"}
    result = deps.persist_run_event(event)
    result = await result if inspect.isawaitable(result) else result
    if result.get("persistence_status") in {"failed", "unconfirmed"} or result.get("run_status") == "persistence_failed":
        return {**result, "type": "error", "run_status": "persistence_failed", "success": False,
                "publishable": False, "message": "回答已生成，但未保存成功"}
    return result
