from __future__ import annotations

import asyncio
import inspect
from dataclasses import dataclass
import os
from typing import Any, Callable, Literal, Optional

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field
from backend.api.schemas import ChatMessage
from backend.services.conversation_store import ConversationVersionConflict


class CompactConversationRequest(BaseModel):
    focus: str | None = Field(None, max_length=1000)
    history: list[ChatMessage] | None = None
    expected_version: int | None = None
    model_config = {"extra": "ignore"}


class ResearchChange(BaseModel):
    id: str = Field(min_length=1, max_length=512)
    kind: Literal["news", "filing", "prediction"]
    title: str = Field(min_length=1, max_length=500)
    published_at: str = Field(max_length=64)
    source: str = Field(max_length=160)
    url: str | None = Field(None, pattern=r"^https?://", max_length=2048)
    prediction_id: str | None = Field(None, max_length=64)


class ResearchChanges(BaseModel):
    items: list[ResearchChange]
    unavailable: list[str]


class TrackingRequest(BaseModel):
    action: Literal["follow", "pause", "resume", "cancel", "read", "later"]
    symbol: str | None = Field(None, max_length=32, pattern=r"^[a-zA-Z0-9^][a-zA-Z0-9.^=-]*$")
    focus: str | None = Field(None, max_length=500)
    event: str | None = Field(None, max_length=512)
    snapshot: ResearchChange | None = None


class ResearchTracking(BaseModel):
    symbol: str
    focus: str
    since: int
    paused: bool
    read: list[str]
    later: list[str]
    saved: list[ResearchChange] = Field(default_factory=list)


class ResearchHit(BaseModel):
    session_id: str
    message_id: str | None
    message_index: int
    run_id: str | None
    role: Literal["user", "assistant"]
    title: str
    question: str
    snippet: str
    timestamp: int
    symbols: list[str]
    status: str
    report_id: str | None
    tracking: ResearchTracking | None
    prediction_ids: list[str]


class ResearchPage(BaseModel):
    items: list[ResearchHit]
    next_cursor: int | None


def _accepts_kwarg(fn: Any, name: str) -> bool:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return False
    return name in sig.parameters or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())


@dataclass(frozen=True)
class ConversationRouterDeps:
    resolve_thread_id: Callable[[Optional[str]], str]
    get_session_context: Callable[[str], Any]
    list_session_contexts: Callable[[], list[dict[str, Any]]]
    clear_session_context: Callable[[str, str], Any]
    list_conversation_records: Callable[[str], list[dict[str, Any]]] | None = None
    list_conversation_summaries: Callable[[str], list[dict[str, Any]]] | None = None
    get_conversation_record: Callable[[str, str], dict[str, Any] | None] | None = None
    upsert_conversation_record: Callable[[str, dict[str, Any], str], dict[str, Any]] | None = None
    delete_conversation_record: Callable[[str, str], bool] | None = None
    delete_conversation_message: Callable[[str, str, str], dict[str, Any] | None] | None = None
    save_compaction_checkpoint: Callable[[str, str, dict[str, Any], str], dict[str, Any] | None] | None = None
    check_user_quota: Callable[[str], None] | None = None
    search_research: Callable[..., dict] | None = None
    track_research: Callable[..., dict | None] | None = None


def _context_summary(session_id: str, manager: Any) -> dict[str, Any]:
    state: dict[str, Any] = {}
    get_state = getattr(manager, "get_state", None)
    if callable(get_state):
        try:
            value = get_state()
            if isinstance(value, dict):
                state = value
        except Exception:
            state = {}

    return {
        "session_id": session_id,
        "turns": int(state.get("turns") or 0),
        "current_focus": state.get("current_focus"),
        "current_focus_name": state.get("current_focus_name"),
        "current_focus_market": state.get("current_focus_market"),
        "pending_clarification": bool(state.get("pending_clarification")),
        "cached_data_keys": state.get("cached_data_keys") if isinstance(state.get("cached_data_keys"), list) else [],
    }


def _merge_conversation(
    *,
    session_id: str,
    context: dict[str, Any] | None = None,
    record: dict[str, Any] | None = None,
) -> dict[str, Any]:
    merged: dict[str, Any] = {"session_id": session_id}
    if isinstance(record, dict):
        merged.update(record)
    if isinstance(context, dict):
        merged.update({k: v for k, v in context.items() if k not in {"session_id"}})
        merged["backend_context"] = context
    merged["session_id"] = session_id
    return merged


def create_conversation_router(deps: ConversationRouterDeps) -> APIRouter:
    router = APIRouter(tags=["Conversations"])

    def _resolve_or_422(session_id: Optional[str]) -> str:
        if session_id is not None and not isinstance(session_id, str):
            raise HTTPException(status_code=422, detail="session_id must be a string")
        try:
            return deps.resolve_thread_id(session_id)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    def _authenticated_user(request: Request) -> str:
        user_id = str(getattr(request.state, "user_id", "public") or "public").strip()
        if not user_id or user_id == "public":
            raise HTTPException(
                status_code=401,
                detail={"code": "auth_required", "message": "登录后才能访问会话"},
            )
        return user_id

    def _belongs_to_user(session_id: str, user_id: str) -> bool:
        parts = str(session_id or "").split(":")
        return len(parts) == 3 and parts[1] == user_id

    def _owned_session(
        session_id: Optional[str],
        request: Request,
        *,
        generate_when_missing: bool = False,
    ) -> tuple[str, str]:
        user_id = _authenticated_user(request)
        normalized = _resolve_or_422(session_id)
        if generate_when_missing and not str(session_id or "").strip():
            parts = normalized.split(":")
            if len(parts) != 3:
                raise HTTPException(status_code=422, detail="session_id format invalid")
            parts[1] = user_id
            normalized = _resolve_or_422(":".join(parts))
        if not _belongs_to_user(normalized, user_id):
            # 对不存在与无权访问统一返回 404，避免泄露其他用户的线程标识。
            raise HTTPException(status_code=404, detail="conversation not found")
        return normalized, user_id

    @router.get("/api/conversations")
    async def list_conversations(request: Request, summary_only: bool = False):
        user_id = _authenticated_user(request)
        context_items = deps.list_session_contexts()
        context_by_session = {
            str(item.get("session_id") or ""): item
            for item in context_items
            if _belongs_to_user(str(item.get("session_id") or "").strip(), user_id)
        }
        if summary_only and deps.list_conversation_summaries is not None:
            summaries = await asyncio.to_thread(deps.list_conversation_summaries, user_id)
            items = []
            for summary in summaries:
                if not isinstance(summary, dict):
                    continue
                session_id = str(summary.get("session_id") or "").strip()
                if not session_id or not _belongs_to_user(session_id, user_id):
                    continue
                items.append({
                    "session_id": session_id,
                    "title": summary.get("title"),
                    "message_count": int(summary.get("message_count") or 0),
                    "last_message_preview": summary.get("last_message_preview"),
                    "created_at": summary.get("created_at"),
                    "updated_at": summary.get("updated_at"),
                    "current_focus": context_by_session.get(session_id, {}).get("current_focus"),
                    "run_status": summary.get("run_status"),
                    "answer_status": summary.get("answer_status"),
                })
            return {
                "success": True,
                "items": items,
                "count": len(items),
            }
        records = await asyncio.to_thread(deps.list_conversation_records, user_id) if deps.list_conversation_records else []
        items: list[dict[str, Any]] = []
        for record in records:
            if not isinstance(record, dict):
                continue
            session_id = str(record.get("session_id") or "").strip()
            if not session_id or not _belongs_to_user(session_id, user_id):
                continue
            if summary_only:
                messages = record.get("messages") or []
                visible = [message for message in messages if isinstance(message, dict)
                           and message.get("role") in {"user", "assistant"} and message.get("id") != "welcome"]
                if not visible:
                    continue
                last_answer = next((message for message in reversed(visible) if message["role"] == "assistant"), {})
                items.append({
                    "session_id": session_id,
                    "title": record.get("title"),
                    "message_count": len(visible),
                    "last_message_preview": record.get("last_message_preview"),
                    "created_at": record.get("created_at"),
                    "updated_at": record.get("updated_at"),
                    "current_focus": context_by_session.get(session_id, {}).get("current_focus"),
                    "run_status": last_answer.get("run_status"),
                    "answer_status": last_answer.get("answer_status"),
                })
                continue
            items.append(
                _merge_conversation(
                    session_id=session_id,
                    context=context_by_session.get(session_id),
                    record=record,
                )
            )
        return {
            "success": True,
            "items": items,
            "count": len(items),
        }

    @router.post("/api/conversations")
    async def create_conversation(http_request: Request, request: dict | None = None):
        payload = request if isinstance(request, dict) else {}
        session_id, user_id = _owned_session(
            payload.get("session_id"),
            http_request,
            generate_when_missing=True,
        )
        manager = deps.get_session_context(session_id)
        try:
            record = (
                await asyncio.to_thread(deps.upsert_conversation_record, session_id, payload, user_id)
                if deps.upsert_conversation_record else None
            )
        except ConversationVersionConflict as exc:
            raise HTTPException(409, detail={"code": "conversation_version_conflict", "message": "会话已更新，请读取最新内容后再保存。"}) from exc
        return {
            "success": True,
            "session_id": session_id,
            "conversation": _merge_conversation(
                session_id=session_id,
                context=_context_summary(session_id, manager),
                record=record,
            ),
        }

    @router.get("/api/conversations/search", response_model=ResearchPage)
    async def search_conversations(
        request: Request, q: str = Query("", max_length=256), symbol: str = Query("", max_length=32),
        status: str = Query("", max_length=32), tracked: bool = False,
        cursor: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
    ):
        owner = _authenticated_user(request)
        filters = dict(q=q, symbol=symbol, status=status, tracked=tracked, cursor=cursor, limit=limit)
        if deps.search_research:
            return await asyncio.to_thread(deps.search_research, owner, **filters)
        from backend.services.research_library import search_research
        records = await asyncio.to_thread(deps.list_conversation_records, owner) if deps.list_conversation_records else []
        return search_research(records, owner, **filters)

    @router.get("/api/conversations/changes", response_model=ResearchChanges)
    async def research_changes(request: Request, symbol: str = Query(
        min_length=1, max_length=32, pattern=r"^[a-zA-Z0-9^][a-zA-Z0-9.^=-]*$",
    )):
        from backend.services.research_library import load_research_changes

        _authenticated_user(request)
        return await load_research_changes(symbol.upper())

    @router.patch("/api/conversations/{session_id}/messages/{message_id}/tracking")
    async def update_tracking(session_id: str, message_id: str, payload: TrackingRequest, request: Request):
        sid, owner = _owned_session(session_id, request)
        if not deps.track_research:
            raise HTTPException(503, detail="跟踪服务暂不可用")
        try:
            tracking = await asyncio.to_thread(deps.track_research, owner, sid, message_id, payload.model_dump())
        except LookupError as exc:
            raise HTTPException(404, detail="找不到所选研究") from exc
        except ValueError as exc:
            raise HTTPException(422, detail=str(exc)) from exc
        return {"tracking": tracking}

    @router.get("/api/conversations/{session_id}")
    async def get_conversation(session_id: str, request: Request):
        normalized, user_id = _owned_session(session_id, request)
        record = await asyncio.to_thread(deps.get_conversation_record, normalized, user_id) if deps.get_conversation_record else None
        manager = deps.get_session_context(normalized) if record is not None else None
        return {
            "success": True,
            "session_id": normalized,
            "conversation": _merge_conversation(
                session_id=normalized,
                context=_context_summary(normalized, manager) if manager is not None else None,
                record=record,
            ),
        }

    @router.delete("/api/conversations/{session_id}")
    async def delete_conversation(session_id: str, request: Request):
        normalized, user_id = _owned_session(session_id, request)
        owned_record = (
            await asyncio.to_thread(deps.get_conversation_record, normalized, user_id)
            if deps.get_conversation_record
            else None
        )
        if deps.get_conversation_record and owned_record is None:
            raise HTTPException(status_code=404, detail="conversation not found")
        cleared: dict[str, Any] = {}
        deleted_store = 0
        if deps.delete_conversation_record:
            deleted_store = (
                1 if await asyncio.to_thread(deps.delete_conversation_record, normalized, user_id) else 0
            )
        if owned_record is not None:
            clear_result = deps.clear_session_context(normalized, user_id)
            if inspect.isawaitable(clear_result):
                clear_result = await clear_result
            if isinstance(clear_result, dict):
                cleared = clear_result
        if deps.delete_conversation_record:
            cleared = dict(cleared)
            cleared["conversation_store"] = deleted_store
        return {
            "success": True,
            "session_id": normalized,
            "cleared": cleared,
        }

    @router.delete("/api/conversations/{session_id}/messages/{message_id}")
    async def delete_conversation_message_endpoint(
        session_id: str,
        message_id: str,
        request: Request,
        expected_version: int | None = None,
    ):
        normalized, user_id = _owned_session(session_id, request)
        mid = str(message_id or "").strip()
        if not mid or len(mid) > 128:
            raise HTTPException(status_code=422, detail="message_id invalid")
        record = None
        if deps.delete_conversation_message:
            kwargs = {"expected_version": expected_version} if (
                expected_version is not None and _accepts_kwarg(deps.delete_conversation_message, "expected_version")
            ) else {}
            try:
                record = await asyncio.to_thread(deps.delete_conversation_message, normalized, mid, user_id, **kwargs)
            except ConversationVersionConflict as exc:
                raise HTTPException(
                    status_code=409,
                    detail={"code": "conversation_version_conflict", "message": "会话已更新，请刷新后重试。"},
                ) from exc
        return {
            "success": True,
            "session_id": normalized,
            "message_id": mid,
            "deleted": record is not None,
            **({"conversation": record} if record is not None else {}),
        }

    @router.post("/api/conversations/{session_id}/compact")
    async def compact_conversation_endpoint(
        session_id: str,
        http_request: Request,
        payload: CompactConversationRequest | None = None,
    ):
        from backend.agent_runtime.config import resolve_model
        from backend.agent_runtime.history_compaction import (
            compact_conversation_history,
            estimate_root_prompt_overhead,
            make_compaction_model,
        )
        from backend.agent_runtime.limits import CapacityExceeded
        from backend.agent_runtime.model import ModelProtocolError
        from backend.services.run_context import RunContext, run_context_scope

        normalized, user_id = _owned_session(session_id, http_request)
        if deps.check_user_quota is not None:
            try:
                deps.check_user_quota(user_id)
            except Exception as exc:
                status_code = 429 if "limit" in type(exc).__name__.lower() else 503
                raise HTTPException(status_code=status_code, detail=str(exc)) from exc
        record = (
            await asyncio.to_thread(deps.get_conversation_record, normalized, user_id)
            if deps.get_conversation_record
            else None
        )
        if deps.save_compaction_checkpoint and record is None:
            if payload is not None and payload.expected_version is not None:
                raise HTTPException(
                    status_code=409,
                    detail={"code": "conversation_version_conflict", "message": "压缩前会话已更新，请刷新后重试。"},
                )
            if deps.upsert_conversation_record and payload and payload.history:
                try:
                    record = await asyncio.to_thread(
                        deps.upsert_conversation_record,
                        normalized,
                        {"messages": [item.model_dump(exclude_none=True) for item in payload.history]},
                        user_id,
                    )
                except ConversationVersionConflict as exc:
                    raise HTTPException(
                        status_code=409,
                        detail={"code": "conversation_version_conflict", "message": "压缩前会话已更新，请刷新后重试。"},
                    ) from exc
            if record is None:
                raise HTTPException(
                    status_code=409,
                    detail={"code": "conversation_not_synced", "message": "当前会话尚未同步到服务器，暂无法保存压缩结果，请稍后重试。"},
                )
        read_version = record.get("version") if isinstance(record, dict) else None
        if (
            payload is not None
            and payload.expected_version is not None
            and isinstance(read_version, int)
            and payload.expected_version != read_version
        ):
            raise HTTPException(
                status_code=409,
                detail={"code": "conversation_version_conflict", "message": "压缩前会话已更新，请刷新后重试。"},
            )
        raw_messages = list((record or {}).get("messages") or [])
        if not raw_messages and payload and payload.history and payload.expected_version is None:
            raw_messages = [item.model_dump(exclude_none=True) for item in payload.history]
        try:
            model_cfg = resolve_model()
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        budget_limit = int(os.getenv("FINSIGHT_AGENT_TOKEN_BUDGET", "0"))
        run_context = RunContext.create(owner=user_id, entry="compact", budget_seconds=90.0)
        run_status = "failed"
        try:
            with run_context_scope(run_context):
                compaction_model = make_compaction_model(
                    model_cfg,
                    run_context,
                    budget_limit=budget_limit if budget_limit > 0 else None,
                )
                schema_tokens, system_prompt_tokens = estimate_root_prompt_overhead()
                result = await compact_conversation_history(
                    raw_messages,
                    model_config=model_cfg,
                    trigger="manual",
                    focus=payload.focus if payload else None,
                    run_budget_limit=budget_limit if budget_limit > 0 else None,
                    schema_tokens=schema_tokens,
                    system_prompt_tokens=system_prompt_tokens,
                    budgeted_model=compaction_model,
                    run_context=run_context,
                )
            run_status = "completed"
        except CapacityExceeded as exc:
            raise HTTPException(
                status_code=429,
                detail={"code": "compaction_budget_exceeded", "message": "当前压缩额度不足，请稍后重试。"},
            ) from exc
        except ModelProtocolError as exc:
            if getattr(exc, "code", "") == "provider_local_quota_exhausted" or getattr(exc, "status", None) == 429:
                raise HTTPException(
                    status_code=429,
                    detail={"code": exc.code, "message": "模型服务暂时限流，请稍后重试。"},
                ) from exc
            raise HTTPException(
                status_code=502,
                detail={"code": "compaction_failed", "message": "压缩上下文失败，请稍后重试。"},
            ) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail={"code": "compaction_failed", "message": "压缩上下文失败，请稍后重试。"},
            ) from exc
        finally:
            run_context.finish(run_status)
            try:
                await run_context.archive_usage()
            except Exception:
                pass

        version = read_version
        if result["status"] == "compacted" and deps.save_compaction_checkpoint:
            save_kwargs: dict[str, Any] = {}
            if isinstance(read_version, int) and _accepts_kwarg(deps.save_compaction_checkpoint, "expected_version"):
                save_kwargs["expected_version"] = read_version
            if _accepts_kwarg(deps.save_compaction_checkpoint, "expected_covered_ids"):
                save_kwargs["expected_covered_ids"] = result.get("covered_message_ids")
            try:
                saved = await asyncio.to_thread(
                    deps.save_compaction_checkpoint,
                    normalized,
                    result["target_message_id"],
                    result["compaction"],
                    user_id,
                    **save_kwargs,
                )
            except ConversationVersionConflict as exc:
                raise HTTPException(
                    status_code=409,
                    detail={"code": "conversation_version_conflict", "message": "压缩期间会话已更新，请重新压缩。"},
                ) from exc
            if saved is None:
                raise HTTPException(
                    status_code=409,
                    detail={"code": "compaction_save_failed", "message": "压缩结果未能保存，会话消息可能已变更，请刷新后重试。"},
                )
            version = saved.get("version")
        return {
            "success": True,
            **result,
            **({"conversation_version": version} if version is not None else {}),
        }

    return router
