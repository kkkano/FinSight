"""唯一研究入口与完成、取消、失败三类终态。"""
import asyncio
import logging
import os
from contextlib import suppress

logger = logging.getLogger(__name__)

from .config import resolve_model
from .diagnostics import error_info, exception_code
from .model import ModelTransport, ModelProtocolError, cached_tool_capability, verify_tool_capability
from .limits import LeaseLimiter, CapacityExceeded
from .events import EventSink
from .finalize import completed_event, initial_answer, persist_event, update_session_after_commit
from .loop import AgentRuntime


async def run_agent_pipeline(*, deps, query, thread_id, run_id, run_context, ui_context=None,
                             output_mode=None, checkpoint=None, message_id=None, initial_seq=0,
                             strict_selection=None, **_unused):
    from backend.services.run_context import run_context_scope
    queue, sentinel = asyncio.Queue(maxsize=256), object()
    sink = EventSink(queue, run_id=run_id, session_id=thread_id, message_id=message_id,
                     initial_seq=initial_seq, checkpoint=checkpoint)
    runtime, consumer_closed = None, False

    async def publish(event):
        if not consumer_closed:
            await queue.put(event)

    async def producer():
        nonlocal runtime
        with run_context_scope(run_context):
            try:
                ui = {**(ui_context or {}), "output_mode": output_mode}
                if strict_selection is not None:
                    ui["strict_selection"] = strict_selection
                chosen_model = resolve_model()
                auth_history = ui.get("authoritative_history")
                session_history = ui.get("session_history") or []
                stop_before_id = ui.get("stop_before_message_id")
                boundary = ui.get("history_boundary")
                if not isinstance(boundary, dict) or not isinstance(boundary.get("valid_messages"), list):
                    from .history_compaction import resolve_history_boundary
                    boundary = resolve_history_boundary(
                        auth_history if isinstance(auth_history, list) else None,
                        fallback_messages=session_history,
                        stop_before_message_id=stop_before_id,
                        current_run_id=run_id,
                    )
                prepared_history = list(boundary["valid_messages"])
                compacted_event_payload = None
                compaction_checkpoint = None

                from .context import tokens
                from .loop import AgentSpec, _initial_messages
                from .model import BudgetedModel
                runtime = AgentRuntime(
                    context=run_context,
                    session_id=thread_id,
                    query=query,
                    model=ModelTransport(chosen_model),
                    emit=sink.emit,
                    history=[],
                    ui_context=ui,
                )
                sink.runtime = runtime
                _ACTIVE[(run_context.owner, run_id)] = runtime
                if ui.get("resume_from_run_id"):
                    await asyncio.to_thread(runtime.data.restore, ui["resume_from_run_id"])
                else:
                    restore_candidates = (
                        ui["auto_restore_run_ids"]
                        if "auto_restore_run_ids" in ui
                        else boundary["allowed_restore_run_ids"]
                    )
                    for previous_run_id in restore_candidates or ():
                        if await asyncio.to_thread(runtime.data.restore, previous_run_id):
                            break

                if output_mode in {"report", "investment_report"}:
                    runtime.report_title = "研究报告"
                await sink.emit("run.accepted", {"runtime": "agent_runtime", "status": "running"})
                # 提前占取 root 并发槽，避免并发已满时仍先消耗自动摘要模型额度。
                max_active_runs = max(1, int(os.getenv("FINSIGHT_AGENT_MAX_ACTIVE_RUNS", "10")))
                max_runs_per_user = min(
                    max_active_runs,
                    max(1, int(os.getenv("FINSIGHT_AGENT_MAX_ACTIVE_RUNS_PER_USER", str(max_active_runs)))),
                )
                async with runtime.limiter.slot("root", run_context.owner,
                        max_active_runs,
                        owner_max=max_runs_per_user, timeout=1, ttl=run_context.remaining_seconds + 30):
                    if prepared_history and not ui.get("retry_review_only"):
                        from .history_compaction import prepare_history_for_run
                        from .verifier import should_review
                        root_spec = AgentSpec()
                        root_tools = runtime.registry.available(root_spec.agent_id, root_spec.role, root_spec.depth)
                        schema_tokens = tokens([tool.openai() for tool in root_tools.values()]) if root_tools else 0
                        init_msgs = _initial_messages(
                            runtime, root_spec, query, None, has_run_python="run_python" in root_tools
                        )
                        system_prompt_tokens = tokens(init_msgs[0]) if init_msgs else 0
                        current_input_tokens = tokens(init_msgs[1:]) if len(init_msgs) > 1 else 0
                        budget_limit = runtime.budget.maximum
                        compaction_model = BudgetedModel(
                            runtime,
                            AgentSpec(agent_id="history_compactor", role="history_compactor"),
                        )
                        prep = await prepare_history_for_run(
                            prepared_history,
                            model_config=chosen_model,
                            stop_before_message_id=None,
                            run_budget_limit=budget_limit if budget_limit > 0 else None,
                            schema_tokens=schema_tokens,
                            system_prompt_tokens=system_prompt_tokens,
                            current_input_tokens=current_input_tokens,
                            budgeted_model=compaction_model,
                            run_context=run_context,
                            output_mode=output_mode,
                            review_enabled=should_review(runtime),
                        )
                        prepared_history = prep["history"]
                        if prep.get("compacted") and isinstance(prep.get("compaction"), dict):
                            compaction_checkpoint = prep["compaction"]
                            compacted_event_payload = {
                                **compaction_checkpoint,
                                "target_message_id": prep.get("target_message_id"),
                                "context_usage": prep.get("context_usage"),
                            }
                        runtime.history_projection = {
                            "truncated_for_window": bool(prep.get("truncated_for_window")),
                            "fallback_reason": prep.get("fallback_reason"),
                            "omitted_messages": int(prep.get("omitted_messages") or 0),
                        }
                    runtime.history = prepared_history
                    if compaction_checkpoint is not None:
                        runtime.compaction_checkpoint = compaction_checkpoint
                    if compacted_event_payload is not None:
                        await sink.emit("context.compacted", compacted_event_payload)
                    if getattr(runtime, "history_projection", None) and runtime.history_projection.get("truncated_for_window"):
                        proj = runtime.history_projection
                        omitted_count = proj.get("omitted_messages") or 0
                        reason_code = proj.get("fallback_reason") or "window_limit"
                        summary_text = (
                            f"已按模型输入预算裁剪本轮视野，省略了较早的 {omitted_count} 条历史消息；原始对话仍完整保存。"
                            if omitted_count > 0
                            else "已按模型输入预算裁剪本轮历史视野；原始对话仍完整保存。"
                        )
                        await sink.emit("activity.updated", {
                            "activity_id": "history_compaction_fallback",
                            "title": "上下文视图已按预算调整",
                            "summary": summary_text,
                            "truncated_for_window": True,
                            "fallback_reason": reason_code,
                            "omitted_messages": omitted_count,
                        })
                    if ui.get("retry_review_only"):
                        # 路由已核对原运行、原消息、核查记录及正文摘要，只复查原文。
                        answer = ui["review_revision"]["answer"]
                        runtime.query = ui["review_query"]
                        runtime.accepting_instructions = False
                        runtime._answer_parts.append((answer, "stop"))
                        await runtime.emit("content.delta", {"block_id": "answer", "delta": answer, "content_phase": "answer"})
                        await runtime.emit("content.block_finished", {"block_id": "answer", "content_phase": "answer",
                                                                      "finish_reason": "stop", "completion_status": "complete"})
                        result = {"summary": answer, "stopped": "completed"}
                    else:
                        result = await initial_answer(runtime)
                    event = await completed_event(runtime, result, sink, deps)
            except asyncio.CancelledError:
                event = {**sink.snapshot(), "type": "cancelled", "run_id": run_id, "session_id": thread_id,
                         "run_status": "cancelled", "response": runtime.root_content if runtime else "",
                         "message": "已停止，保留已生成内容。", "publishable": False}
                if ui_context and ui_context.get("images"):
                    event["has_transient_images"] = True
            except Exception as exc:
                code = exception_code(exc)
                if code == "runtime_internal_error":
                    logger.exception("agent_runtime 未分类异常 run_id=%s error_type=%s", run_id, type(exc).__name__)
                else:
                    logger.warning("agent_runtime 执行中止 run_id=%s code=%s error_type=%s", run_id, code, type(exc).__name__)
                event = {**sink.snapshot(), "type": "error", "run_id": run_id, "session_id": thread_id,
                         "run_status": "failed", "response": runtime.root_content if runtime else "",
                         "publishable": False, "answer_status": "partial" if runtime and runtime.root_content else "unavailable",
                         "message": error_info(code)["reason"], **error_info(code),
                         "metrics": {**run_context.usage.summary(), "tool_calls": runtime.tool_count if runtime else 0}}
                if ui_context and ui_context.get("images"):
                    event["has_transient_images"] = True
            try:
                event.update(seq=sink.seq + 1, attempt_id=sink.epoch, stream_epoch=sink.epoch)
                committed = await asyncio.shield(persist_event(event, deps))
                if runtime is not None:
                    await update_session_after_commit(runtime, committed, deps)
                run_context.finish(committed.get("run_status", "failed"))
                await publish(committed)
            except Exception:
                run_context.finish("persistence_failed")
                await publish({**event, "type": "error", "run_status": "persistence_failed",
                                 "publishable": False, "persistence_status": "unconfirmed",
                                 "message": "回答已生成，但未保存成功"})
            finally:
                if runtime:
                    _ACTIVE.pop((run_context.owner, run_id), None)
                    with suppress(Exception):
                        await runtime.close()
                with suppress(Exception):
                    await run_context.archive_usage()
                await publish(sentinel)

    task = asyncio.create_task(producer())
    try:
        while True:
            event = await queue.get()
            if event is sentinel:
                return
            yield event
    finally:
        consumer_closed = True
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


_ACTIVE = {}

def cached_model_capability() -> dict | None:
    try:
        return cached_tool_capability(resolve_model())
    except RuntimeError:
        return None

async def preflight(context=None) -> dict:
    from fastapi import HTTPException
    try:
        model = resolve_model()
        if not model.model or not model.base_url.startswith("https://") or not model.api_key:
            raise ModelProtocolError("model_configuration_missing")
        cached = cached_tool_capability(model)
        if cached:
            return cached
        async with LeaseLimiter().slot("model", context.owner if context else "model-test",
                                       max(1, int(os.getenv("FINSIGHT_AGENT_MODEL_CONCURRENCY", "6"))),
                                       timeout=context.timeout(15) if context else 15, ttl=80):
            result = await verify_tool_capability(ModelTransport(model), timeout=context.timeout(65) if context else 65)
        return result
    except (RuntimeError, TimeoutError) as exc:
        code = getattr(exc, "code", "model_probe_timeout")
        status = 429 if isinstance(exc, CapacityExceeded) else (422 if code == "model_tool_calling_unsupported" else 503)
        message = "此模型不支持原生工具调用，请更换模型。" if status == 422 else "模型工具能力暂时无法验证，请检查配置或稍后重试。"
        raise HTTPException(status, detail={"code": code, "message": message}) from None

def add_instruction(owner: str, run_id: str, instruction: str, instruction_id: str):
    runtime = _ACTIVE.get((owner, run_id))
    if runtime is None:
        raise ValueError("run_not_active")
    return runtime.instruct(instruction, instruction_id)

async def confirm_action(owner: str, run_id: str, action_id: str, payload_hash: str, confirmed: bool,
                         *, notify_runtime: bool = True) -> dict:
    from .actions import ActionStore
    receipts = ActionStore()
    action, execute = await asyncio.to_thread(receipts.claim, owner, run_id, action_id, payload_hash, confirmed)
    if not execute:
        return action
    try:
        from backend.services.watchlist_store import get_watchlist_store
        store = get_watchlist_store()
        if action["action"] == "watchlist.add":
            await asyncio.to_thread(store.add_item, ticker=action["ticker"], user_id=owner)
        elif action["action"] == "watchlist.remove":
            await asyncio.to_thread(store.remove_item, ticker=action["ticker"], user_id=owner)
        else:
            raise ValueError("action_not_allowed")
        action["status"] = "completed"
    except Exception:
        action["status"] = "failed"
        action["error"] = "action_execution_failed"
    await asyncio.to_thread(receipts.finish, owner, run_id, action)
    runtime = _ACTIVE.get((owner, run_id))
    if runtime is not None and action_id in runtime.actions:
        runtime.actions[action_id].update(action)
        if notify_runtime:
            await runtime.emit("action.finished", {"action": action})
    return dict(action)
