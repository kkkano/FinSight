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
from .context import dumps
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
    if getattr(runtime, "report_title", None) or getattr(runtime, "ui_context", {}).get("review_revision"):
        with runtime.budget.hold_for_review():
            return await _generate_answer(runtime)
    return await _generate_answer(runtime)


async def _generate_answer(runtime):
    remaining = runtime.context.remaining_seconds
    reserve = min(REVIEW_TIMEOUT_SECONDS, remaining * .25)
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


def build_report(runtime, response, quality):
    citations = [{"source_id": str(key), "title": source.get("title", ""), "url": source.get("url") or "",
                  "published_date": str(source.get("published_date") or source.get("as_of") or "")}
                 for key, source in runtime.data.sources.items()]
    generated_at = datetime.now(timezone.utc).isoformat()
    return {"report_id": _report_id(runtime.context.owner, runtime.context.run_id),
            "ticker": ", ".join(runtime.observed_tickers) or "RESEARCH",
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
    # 同一工具/同标的的后续成功可视为已补齐前一次失败；本地计算/渲染失败与外部资料缺失分开记录，
    # 避免纯计算或绘图报错触发前端“补取缺失资料”。
    local_tools = {
        "run_python", "run_analysis_code", "render_table", "render_chart", "render_svg",
        "read_data", "update_plan", "load_skill",
    }

    def _attempt_scope(row: dict) -> tuple[str | None, str | None]:
        name = row.get("name")
        if name in local_tools:
            return (name, None)
        inputs = row.get("inputs") if isinstance(row.get("inputs"), dict) else {}
        for field in ("ticker", "symbol", "endpoint", "indicator"):
            target = inputs.get(field)
            if isinstance(target, str) and target.strip():
                return (name, target.strip().upper())
        return (name, None)

    succeeded_scopes = {
        _attempt_scope(row) for row in runtime.registry.attempts
        if row.get("status") != "error"
    }
    latest_attempts = {}
    for row in runtime.registry.attempts:
        key = (row.get("name"), json.dumps(row.get("inputs"), sort_keys=True, default=str))
        latest_attempts[key] = row
    unresolved_errors = [
        row for row in latest_attempts.values()
        if row.get("status") == "error" and _attempt_scope(row) not in succeeded_scopes
    ]
    local_errors = [row for row in unresolved_errors if row.get("name") in local_tools]
    data_errors = [row for row in unresolved_errors if row.get("name") not in local_tools]
    reasons = []
    if runtime.unknown_artifact_refs:
        reasons.append({"code": "unknown_artifact_refs", "severity": "warn",
                        "artifact_ids": list(dict.fromkeys(runtime.unknown_artifact_refs))})
    if cited["unknown"]:
        reasons.append({"code": "unknown_citations", "severity": "warn", "source_ids": cited["unknown"]})
    if data_errors:
        reasons.append({"code": "partial_tool_failure", "severity": "warn", "count": len(data_errors)})
    if local_errors:
        reasons.append({"code": "partial_compute_failure", "severity": "warn", "count": len(local_errors)})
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
    event = {**sink.snapshot(), "type": "done", "schema_version": "2", "run_id": runtime.context.run_id,
             "response": response, "reviews": deepcopy(runtime.reviews), "report_revision": deepcopy(runtime.report_revision),
             "review_revision": deepcopy(runtime.ui_context.get("review_revision")),
             "session_id": runtime.session_id, "message_id": sink.message_id, "success": True,
             "run_status": "completed", "answer_status": "partial" if blocked or reasons else "answered",
             "quality": quality, "report_quality": quality, "publishable": not blocked,
             "report": report if not blocked else None, "blocked_report": report if blocked else None,
             "quality_blocked": blocked, "tickers": list(runtime.observed_tickers), "price_levels": [],
             "current_focus": next(iter(runtime.observed_tickers), None), "actions": list(runtime.actions.values()),
             "evidence_pool": [source for key, source in runtime.data.sources.items() if str(key) in selected],
             "metrics": {**runtime.context.usage.summary(), "tool_calls": runtime.tool_count,
                         "runtime": "agent_runtime", "stopped": result["stopped"]}}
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
            subject={"tickers": list(runtime.observed_tickers)},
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
