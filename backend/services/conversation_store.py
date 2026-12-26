# -*- coding: utf-8 -*-
from __future__ import annotations

import json
from threading import Lock
from typing import Any

from sqlalchemy import text

from backend.services.database import create_core_engine, resolve_core_postgres_dsn


_STORE_LOCK = Lock()
_STORE_SINGLETON: "PostgresConversationStore | UnavailableConversationStore | None" = None


def _strip_nul(value: Any) -> Any:
    if isinstance(value, str):
        return value.replace("\x00", "")
    if isinstance(value, dict):
        return {(_strip_nul(key) if isinstance(key, str) else key): _strip_nul(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_strip_nul(item) for item in value]
    return value


def jsonb_text(value: Any) -> str:
    """PostgreSQL jsonb 拒绝 NUL 字符（如工具读到的二进制 PDF 片段）；入库前递归移除 NUL，避免整轮回答保存失败。"""
    return json.dumps(_strip_nul(value), ensure_ascii=False, default=lambda item: str(item).replace("\x00", ""))


def _sanitize_message(item: Any) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    role = str(item.get("role") or "").strip().lower()
    if role not in {"user", "assistant", "system", "tool"}:
        return None
    content = str(item.get("content") or "").strip()
    if not content:
        return None
    row: dict[str, Any] = {
        "role": role,
        "content": content[:20000],
    }
    message_id = str(item.get("id") or "").strip()
    if message_id:
        row["id"] = message_id[:128]
    timestamp = item.get("timestamp")
    if isinstance(timestamp, (int, float)):
        row["timestamp"] = timestamp
    return row


def _sanitize_messages(value: Any) -> list[dict[str, Any]]:
    rows = value if isinstance(value, list) else []
    messages: list[dict[str, Any]] = []
    for item in rows[-200:]:
        message = _sanitize_message(item)
        if message:
            messages.append(message)
    return messages


def _derive_title(messages: list[dict[str, Any]], fallback: str = "新对话") -> str:
    for item in messages:
        if item.get("role") != "user":
            continue
        content = str(item.get("content") or "").strip()
        if content:
            return content.replace("\n", " ").strip()[:20] or fallback
    return fallback


def _derive_preview(messages: list[dict[str, Any]]) -> str:
    for item in reversed(messages):
        content = str(item.get("content") or "").strip()
        if content:
            return content.replace("\n", " ").strip()[:90]
    return ""


class ConversationStoreUnavailable(RuntimeError):
    pass


class ConversationVersionConflict(ValueError):
    """客户端快照版本已过期，需读回最新会话再合并。"""


class UnavailableConversationStore:
    def __getattr__(self, _name: str):
        def unavailable(*_args, **_kwargs):
            raise ConversationStoreUnavailable("conversation postgres unavailable")

        return unavailable


def _authenticated_user_id(user_id: str) -> str:
    normalized = str(user_id or "").strip()
    if not normalized or normalized == "public":
        raise ConversationStoreUnavailable("conversation store requires authenticated user")
    return normalized


def _epoch(value: Any) -> float:
    if hasattr(value, "timestamp"):
        return float(value.timestamp())
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def _is_thread_tombstone(item: Any) -> bool:
    return isinstance(item, dict) and (item.get("deleted") is True or item.get("role") == "tombstone")


def _conversation_row(row: Any, *, include_tombstones: bool = False) -> dict[str, Any]:
    data = dict(row)
    messages = data.get("messages")
    if isinstance(messages, str):
        try:
            messages = json.loads(messages)
        except Exception:
            messages = []
    msg_list = messages if isinstance(messages, list) else []
    if not include_tombstones:
        visible = [m for m in msg_list if not _is_thread_tombstone(m)]
        msg_list = visible
    return {
        "session_id": str(data.get("session_id") or ""),
        "title": str(data.get("title") or "新对话"),
        "messages": msg_list,
        "message_count": len(msg_list) if not include_tombstones else int(data.get("message_count") or 0),
        "last_message_preview": str(data.get("last_message_preview") or ""),
        "pinned": bool(data.get("pinned")),
        "archived": bool(data.get("archived")),
        "created_at": _epoch(data.get("created_at")),
        "updated_at": _epoch(data.get("updated_at")),
        "version": int(data.get("version") or 0),
    }


_THREAD_COLUMNS = (
    "user_id,session_id,title,messages,message_count,last_message_preview,"
    "pinned,archived,created_at,updated_at,version"
)


def _configure_owner(conn: Any, owner: str) -> None:
    # SET LOCAL 随事务结束清除，不把租户身份留在连接池中。
    conn.execute(text("SELECT set_config('app.current_user_id', :owner, true), "
                      "set_config('lock_timeout', '5s', true), "
                      "set_config('statement_timeout', '15s', true)"), {"owner": owner})


def _locked_thread(conn: Any, owner: str, sid: str, *, create: bool = True) -> dict[str, Any] | None:
    if create:
        conn.execute(text("INSERT INTO conversation_threads (user_id,session_id,title) "
                          "VALUES (:owner,:sid,'新对话') ON CONFLICT (user_id,session_id) DO NOTHING"),
                     {"owner": owner, "sid": sid})
    row = conn.execute(text(f"SELECT {_THREAD_COLUMNS} FROM conversation_threads "
                            "WHERE user_id=:owner AND session_id=:sid FOR UPDATE"),
                       {"owner": owner, "sid": sid}).mappings().first()
    return _conversation_row(row, include_tombstones=True) if row else None


_PRESERVED_MESSAGE_KEYS = (
    "blocks", "thinking", "evidence_pool", "price_levels", "report",
    "reviews", "report_revision", "review_revision", "run_id", "reply_to",
    "run_sequence", "run_status", "answer_status", "quality", "publishable",
    "canRetry", "error", "report_index", "has_transient_images",
    "context_usage", "compaction_checkpoint", "research_tracking", "prediction_ids",
    "tickers", "research_ref", "followups",
)


def _merge_messages(
    current: list[dict[str, Any]], incoming: list[dict[str, Any]], authoritative: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """快照只补充消息；权威消息最后覆盖同 ID，墓碑与全源 run_sequence 阻止旧消息/旧快照复活。"""
    deleted_ids: set[str] = set()
    deleted_reply_max_seq: dict[str, int] = {}
    for group in (current, authoritative):
        for message in group:
            if not _is_thread_tombstone(message):
                continue
            mid = str(message.get("id") or "").strip()
            if mid:
                deleted_ids.add(mid)
            reply_to = str(message.get("reply_to") or "").strip()
            deleted_role = str(message.get("deleted_role") or message.get("role") or "").strip().lower()
            if deleted_role == "assistant" and reply_to:
                seq = int(message.get("run_sequence") or 0)
                if reply_to not in deleted_reply_max_seq or seq > deleted_reply_max_seq[reply_to]:
                    deleted_reply_max_seq[reply_to] = seq

    def _is_tombstoned(message: dict[str, Any]) -> bool:
        if _is_thread_tombstone(message):
            return True
        mid = str(message.get("id") or "").strip()
        if mid and mid in deleted_ids:
            return True
        reply_to = str(message.get("reply_to") or "").strip()
        if message.get("role") == "assistant" and reply_to in deleted_reply_max_seq:
            return int(message.get("run_sequence") or 0) <= deleted_reply_max_seq[reply_to]
        return False

    result: list[dict[str, Any]] = []
    ranks: list[int] = []
    positions: dict[tuple[Any, ...], int] = {}
    for source_rank, source_kind, group in (
        (0, "current", current),
        (1, "incoming", incoming),
        (2, "authoritative", authoritative),
    ):
        for message in group:
            if not isinstance(message, dict) or _is_tombstoned(message):
                continue
            key = ("id", message["id"]) if message.get("id") else (
                "legacy", message.get("role"), message.get("content"), message.get("timestamp"),
            )
            if key in positions:
                idx = positions[key]
                merged = dict(message)
                if source_kind == "incoming":
                    prev = result[idx]
                    for preserved in _PRESERVED_MESSAGE_KEYS:
                        if preserved not in merged and preserved in prev:
                            merged[preserved] = prev[preserved]
                result[idx] = merged
                ranks[idx] = max(ranks[idx], source_rank)
            else:
                positions[key] = len(result)
                result.append(dict(message))
                ranks.append(source_rank)

    # 全源按 reply_to + run_sequence 去重，只保留该用户消息的最新有效回复并紧随其后。
    winners: dict[str, tuple[tuple[int, int, int], dict[str, Any]]] = {}
    for idx, message in enumerate(result):
        reply_to = str(message.get("reply_to") or "").strip()
        if message.get("role") != "assistant" or not reply_to:
            continue
        score = (int(message.get("run_sequence") or 0), ranks[idx], idx)
        best = winners.get(reply_to)
        if best is None or score > best[0]:
            winners[reply_to] = (score, message)
    if winners:
        reply_targets = set(winners.keys())
        filtered: list[dict[str, Any]] = []
        placed: set[str] = set()
        for message in result:
            reply_to = str(message.get("reply_to") or "").strip()
            if message.get("role") == "assistant" and reply_to in reply_targets:
                continue
            filtered.append(message)
            msg_id = str(message.get("id") or "").strip()
            if message.get("role") == "user" and msg_id in winners and msg_id not in placed:
                filtered.append(dict(winners[msg_id][1]))
                placed.add(msg_id)
        for reply_to, (_score, winner_msg) in winners.items():
            if reply_to not in placed:
                filtered.append(dict(winner_msg))
        result = filtered
    return result


def _canonical_messages(conn: Any, owner: str, sid: str) -> list[dict[str, Any]]:
    rows = conn.execute(text("SELECT payload FROM conversation_messages "
                             "WHERE user_id=:owner AND session_id=:sid ORDER BY created_at,message_id"),
                        {"owner": owner, "sid": sid}).scalars().all()
    return [json.loads(row) if isinstance(row, str) else dict(row) for row in rows]


def _canonical_message(conn: Any, owner: str, sid: str, message_id: str) -> dict[str, Any]:
    if not message_id:
        return {}
    row = conn.execute(
        text(
            "SELECT payload FROM conversation_messages "
            "WHERE user_id=:owner AND session_id=:sid AND message_id=:message_id"
        ),
        {"owner": owner, "sid": sid, "message_id": message_id},
    ).scalar_one_or_none()
    if row is None:
        return {}
    return json.loads(row) if isinstance(row, str) else dict(row)


def _write_thread(
    conn: Any, owner: str, sid: str, current: dict[str, Any],
    messages: list[dict[str, Any]], changes: dict[str, Any] | None = None,
    *,
    extra_tombstones: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    data = changes or {}
    visible_messages = [m for m in messages if isinstance(m, dict) and not _is_thread_tombstone(m)]
    tombstones_by_id: dict[str, dict[str, Any]] = {}
    for item in [*(current.get("messages") or []), *(extra_tombstones or [])]:
        if not _is_thread_tombstone(item):
            continue
        mid = str(item.get("id") or "").strip()
        if mid:
            tombstones_by_id[mid] = dict(item)
    # 不做固定数量淘汰，避免删除超过 200 条旧消息后迟到的无版本快照复活已删消息。
    preserved_tombstones = list(tombstones_by_id.values())
    stored_messages = [*visible_messages, *preserved_tombstones]

    title = str(data.get("title") or current.get("title") or "").strip()[:20]
    if not title or title == "新对话":
        title = _derive_title(visible_messages)
    row = conn.execute(text(
        "UPDATE conversation_threads SET title=:title,messages=CAST(:messages AS jsonb),"
        "message_count=:count,last_message_preview=:preview,pinned=:pinned,archived=:archived,"
        f"version=version+1,updated_at=now() WHERE user_id=:owner AND session_id=:sid RETURNING {_THREAD_COLUMNS}"
    ), {
        "owner": owner, "sid": sid, "title": title,
        "messages": jsonb_text(stored_messages), "count": len(visible_messages),
        "preview": _derive_preview(visible_messages), "pinned": bool(data.get("pinned", current.get("pinned", False))),
        "archived": bool(data.get("archived", current.get("archived", False))),
    }).mappings().one()
    return _conversation_row(row)


def update_research_message(conn: Any, owner: str, sid: str, mid: str, update) -> dict:
    """持有会话行锁，核对删除、重试和归属后同步权威消息与快照。"""
    _configure_owner(conn, owner)
    current = _locked_thread(conn, owner, sid, create=False)
    if current is None or current.get("archived"):
        raise LookupError("研究不可用")
    canonical = _canonical_messages(conn, owner, sid)
    messages = _merge_messages(current["messages"], [], canonical)
    target = next((m for m in messages if m.get("id") == mid and m.get("role") == "assistant"), None)
    if not target or target.get("error") or target.get("isLoading") or target.get("run_status") == "running":
        raise LookupError("原回答已不可用")
    update(target)
    conn.execute(text(
        "UPDATE conversation_messages SET payload=CAST(:payload AS jsonb) "
        "WHERE user_id=:owner AND session_id=:sid AND message_id=:mid"
    ), {"owner": owner, "sid": sid, "mid": mid, "payload": jsonb_text(target)})
    # 仅修改个人标注，保持对话排序、正文版本和正在进行的流式保存语义。
    stored = [target if item.get("id") == mid else item for item in current["messages"]]
    conn.execute(text(
        "UPDATE conversation_threads SET messages=CAST(:messages AS jsonb) "
        "WHERE user_id=:owner AND session_id=:sid"
    ), {"owner": owner, "sid": sid, "messages": jsonb_text(stored)})
    return target


class PostgresConversationStore:
    """按 ``user_id`` 隔离的 PostgreSQL 会话快照存储。"""

    def __init__(self, *, dsn: str | None = None, engine: Any | None = None) -> None:
        self._engine = engine if engine is not None else create_core_engine(dsn=dsn)

    def search(self, user_id: str, **filters) -> dict:
        from backend.services.research_library import search_research

        owner = _authenticated_user_id(user_id)
        where = "user_id=:owner AND archived=false"
        if filters.get("tracked"):
            where += " AND jsonb_path_exists(messages, '$[*].research_tracking')"
        with self._engine.begin() as conn:
            _configure_owner(conn, owner)
            rows = conn.execution_options(yield_per=20).execute(text(
                f"SELECT session_id,title,messages,updated_at FROM conversation_threads WHERE {where}"
            ), {"owner": owner}).mappings()
            return search_research((_conversation_row(row) for row in rows), owner, **filters)

    def track(self, user_id: str, session_id: str, message_id: str, changes: dict) -> dict | None:
        from backend.services.research_library import apply_tracking

        owner = _authenticated_user_id(user_id)
        with self._engine.begin() as conn:
            target = update_research_message(conn, owner, session_id, message_id,
                                             lambda message: apply_tracking(message, changes))
            return target.get("research_tracking")

    def get(self, session_id: str, user_id: str = "public") -> dict[str, Any] | None:
        sid = str(session_id or "").strip()
        if not sid:
            return None
        owner = _authenticated_user_id(user_id)
        with self._engine.connect() as conn:
            row = conn.execute(
                text(
                    f"SELECT {_THREAD_COLUMNS} FROM conversation_threads "
                    "WHERE user_id=:user_id AND session_id=:session_id"
                ),
                {"user_id": owner, "session_id": sid},
            ).mappings().first()
        return _conversation_row(row) if row else None

    def list(
        self,
        *,
        include_archived: bool = False,
        user_id: str = "public",
    ) -> list[dict[str, Any]]:
        owner = _authenticated_user_id(user_id)
        where = "user_id=:user_id"
        if not include_archived:
            where += " AND archived=false"
        with self._engine.connect() as conn:
            rows = conn.execute(
                text(f"SELECT {_THREAD_COLUMNS} FROM conversation_threads WHERE {where} ORDER BY updated_at DESC"),
                {"user_id": owner},
            ).mappings().all()
        return [_conversation_row(row) for row in rows]

    def list_summaries(
        self,
        *,
        include_archived: bool = False,
        user_id: str = "public",
    ) -> list[dict[str, Any]]:
        owner = _authenticated_user_id(user_id)
        sql = """
            SELECT
                t.session_id,
                t.title,
                t.last_message_preview,
                t.created_at,
                t.updated_at,
                stats.visible_count AS message_count,
                stats.run_status,
                stats.answer_status
            FROM conversation_threads t
            CROSS JOIN LATERAL (
                SELECT
                    COUNT(*) AS visible_count,
                    (ARRAY_AGG(msg->>'run_status' ORDER BY ord DESC)
                     FILTER (WHERE msg->>'role' = 'assistant'))[1] AS run_status,
                    (ARRAY_AGG(msg->>'answer_status' ORDER BY ord DESC)
                     FILTER (WHERE msg->>'role' = 'assistant'))[1] AS answer_status
                FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(t.messages) = 'array' THEN t.messages ELSE '[]'::jsonb END
                ) WITH ORDINALITY AS elem(msg, ord)
                WHERE jsonb_typeof(msg) = 'object'
                  AND (msg->>'role') IN ('user', 'assistant')
                  AND COALESCE(msg->>'id', '') <> 'welcome'
            ) AS stats
            WHERE t.user_id = :user_id
              AND (:include_archived OR t.archived = false)
              AND stats.visible_count > 0
            ORDER BY t.updated_at DESC, t.session_id DESC
        """
        with self._engine.connect() as conn:
            rows = conn.execute(
                text(sql),
                {"user_id": owner, "include_archived": bool(include_archived)},
            ).mappings().all()
        return [
            {
                "session_id": str(row.get("session_id") or ""),
                "title": str(row.get("title") or "新对话"),
                "message_count": int(row.get("message_count") or 0),
                "last_message_preview": str(row.get("last_message_preview") or ""),
                "created_at": _epoch(row.get("created_at")),
                "updated_at": _epoch(row.get("updated_at")),
                "run_status": row.get("run_status"),
                "answer_status": row.get("answer_status"),
            }
            for row in rows
        ]

    def upsert(
        self,
        session_id: str,
        payload: dict[str, Any] | None = None,
        user_id: str = "public",
    ) -> dict[str, Any]:
        sid = str(session_id or "").strip()
        if not sid:
            raise ValueError("session_id required")
        owner = _authenticated_user_id(user_id)
        data = payload if isinstance(payload, dict) else {}
        with self._engine.begin() as conn:
            _configure_owner(conn, owner)
            current = _locked_thread(conn, owner, sid)
            expected = data.get("expected_version")
            if expected is not None and (not isinstance(expected, int) or expected != current["version"]):
                raise ConversationVersionConflict("conversation version changed")
            messages = _merge_messages(
                current["messages"], _sanitize_messages(data.get("messages")), _canonical_messages(conn, owner, sid),
            )
            return _write_thread(conn, owner, sid, current, messages, data)

    def patch(
        self,
        session_id: str,
        payload: dict[str, Any],
        user_id: str = "public",
    ) -> dict[str, Any]:
        sid = str(session_id or "").strip()
        if not sid:
            raise ValueError("session_id required")
        owner = _authenticated_user_id(user_id)
        allowed = {key: value for key, value in dict(payload or {}).items() if key in {"title", "messages", "pinned", "archived", "expected_version"}}
        return self.upsert(sid, allowed, owner)

    def delete_message(
        self,
        session_id: str,
        message_id: str,
        user_id: str = "public",
        *,
        expected_version: int | None = None,
    ) -> dict[str, Any] | None:
        sid = str(session_id or "").strip()
        mid = str(message_id or "").strip()
        if not sid or not mid:
            return None
        owner = _authenticated_user_id(user_id)
        with self._engine.begin() as conn:
            _configure_owner(conn, owner)
            current = _locked_thread(conn, owner, sid, create=False)
            if current is None:
                return None
            if expected_version is not None and (not isinstance(expected_version, int) or expected_version != current["version"]):
                raise ConversationVersionConflict("conversation version changed")

            visible_thread = [item for item in current["messages"] if not _is_thread_tombstone(item)]
            canonical = _canonical_messages(conn, owner, sid)
            thread_match = next(
                (item for item in visible_thread if str(item.get("id") or "") == mid),
                None,
            )
            active_canonical = next(
                (item for item in canonical if str(item.get("id") or "") == mid and item.get("deleted") is not True),
                None,
            )
            if thread_match is None and active_canonical is None:
                return None

            positions = {str(item.get("id") or ""): idx for idx, item in enumerate(visible_thread) if item.get("id")}
            deleted_idx = positions.get(mid)

            def _should_invalidate(msg: dict[str, Any]) -> bool:
                checkpoint = msg.get("compaction_checkpoint")
                if not isinstance(checkpoint, dict):
                    return False
                covered_id = str(checkpoint.get("covered_through_message_id") or "")
                covered_idx = positions.get(covered_id)
                return deleted_idx is None or covered_idx is None or deleted_idx <= covered_idx

            deleted_source = active_canonical or thread_match or {}
            deleted_role = str(deleted_source.get("role") or "").strip().lower()
            deleted_reply_to = str(deleted_source.get("reply_to") or "").strip()
            deleted_seq = int(deleted_source.get("run_sequence") or 0)

            def _tombstone(item: dict[str, Any]) -> dict[str, Any]:
                tomb = {k: item[k] for k in ("id", "role", "run_id", "reply_to", "run_sequence") if k in item}
                tomb["deleted"] = True
                return tomb

            def _thread_tombstone(item: dict[str, Any]) -> dict[str, Any]:
                tomb = {k: item[k] for k in ("id", "run_id", "reply_to", "run_sequence") if k in item}
                tomb["role"] = "tombstone"
                tomb["deleted_role"] = str(item.get("role") or deleted_role or "")
                tomb["deleted"] = True
                return tomb

            superseded_ids: set[str] = {mid}
            canonical_ids: set[str] = set()
            updated_canonical: list[dict[str, Any]] = []
            for item in canonical:
                item_id = str(item.get("id") or "")
                canonical_ids.add(item_id)
                should_tombstone = item_id == mid or (
                    deleted_role == "assistant"
                    and bool(deleted_reply_to)
                    and item.get("role") == "assistant"
                    and str(item.get("reply_to") or "").strip() == deleted_reply_to
                    and int(item.get("run_sequence") or 0) <= deleted_seq
                    and item.get("deleted") is not True
                )
                if should_tombstone:
                    superseded_ids.add(item_id)
                    tomb = _tombstone(item)
                    conn.execute(
                        text(
                            "UPDATE conversation_messages SET payload=CAST(:payload AS jsonb) "
                            "WHERE user_id=:owner AND session_id=:sid AND message_id=:message_id"
                        ),
                        {"owner": owner, "sid": sid, "message_id": item_id, "payload": jsonb_text(tomb)},
                    )
                    updated_canonical.append(tomb)
                elif _should_invalidate(item):
                    cleaned = {k: v for k, v in item.items() if k != "compaction_checkpoint"}
                    conn.execute(
                        text(
                            "UPDATE conversation_messages SET payload=CAST(:payload AS jsonb) "
                            "WHERE user_id=:owner AND session_id=:sid AND message_id=:message_id"
                        ),
                        {"owner": owner, "sid": sid, "message_id": item_id, "payload": jsonb_text(cleaned)},
                    )
                    updated_canonical.append(cleaned)
                else:
                    updated_canonical.append(item)

            legacy_tombstones: list[dict[str, Any]] = []
            remaining_thread = []
            for item in visible_thread:
                item_id = str(item.get("id") or "")
                is_superseded_thread = item_id in superseded_ids or (
                    deleted_role == "assistant"
                    and bool(deleted_reply_to)
                    and item.get("role") == "assistant"
                    and str(item.get("reply_to") or "").strip() == deleted_reply_to
                    and int(item.get("run_sequence") or 0) <= deleted_seq
                )
                if is_superseded_thread:
                    superseded_ids.add(item_id)
                    if item_id and item_id not in canonical_ids:
                        legacy_tombstones.append(_thread_tombstone(item))
                    continue
                if _should_invalidate(item):
                    remaining_thread.append({k: v for k, v in item.items() if k != "compaction_checkpoint"})
                else:
                    remaining_thread.append(item)
            if mid not in canonical_ids and not any(t.get("id") == mid for t in legacy_tombstones):
                legacy_tombstones.append(_thread_tombstone(deleted_source or {"id": mid}))
            messages = _merge_messages(remaining_thread, [], updated_canonical)
            return _write_thread(conn, owner, sid, current, messages, extra_tombstones=legacy_tombstones)

    def save_compaction_checkpoint(
        self,
        session_id: str,
        target_message_id: str,
        checkpoint: dict[str, Any],
        user_id: str = "public",
        *,
        expected_version: int | None = None,
        expected_covered_ids: list[str] | None = None,
    ) -> dict[str, Any] | None:
        sid = str(session_id or "").strip()
        mid = str(target_message_id or "").strip()
        if not sid or not mid:
            return None
        owner = _authenticated_user_id(user_id)
        with self._engine.begin() as conn:
            _configure_owner(conn, owner)
            current = _locked_thread(conn, owner, sid, create=False)
            if current is None:
                return None
            if expected_version is not None and (not isinstance(expected_version, int) or expected_version != current["version"]):
                raise ConversationVersionConflict("conversation version changed")

            canonical = _canonical_messages(conn, owner, sid)
            merged_live = _merge_messages(current["messages"], [], canonical)
            covered_id = str(checkpoint.get("covered_through_message_id") or mid).strip()
            active_ids = {str(item.get("id") or "") for item in merged_live if item.get("id") and not _is_thread_tombstone(item)}
            if mid not in active_ids or covered_id not in active_ids:
                return None

            cp_digest = checkpoint.get("coverage_digest")
            if expected_covered_ids is not None or (isinstance(cp_digest, str) and bool(cp_digest)):
                from backend.agent_runtime.history_compaction import _coverage_digest, filter_valid_history
                valid_live = filter_valid_history(merged_live)
                covered_idx = next(
                    (idx for idx, item in enumerate(valid_live) if str(item.get("id") or "") == covered_id),
                    None,
                )
                if covered_idx is None:
                    raise ConversationVersionConflict("compaction coverage changed")
                covered_slice = valid_live[:covered_idx + 1]
                if expected_covered_ids is not None:
                    live_covered_ids = [str(item.get("id")) for item in covered_slice if item.get("id")]
                    if live_covered_ids != list(expected_covered_ids):
                        raise ConversationVersionConflict("compaction coverage changed")
                if isinstance(cp_digest, str) and cp_digest and cp_digest != _coverage_digest(covered_slice):
                    raise ConversationVersionConflict("compaction coverage changed")

            existing = next((item for item in canonical if str(item.get("id") or "") == mid and item.get("deleted") is not True), None)
            if existing:
                updated = {**existing, "compaction_checkpoint": checkpoint}
                conn.execute(
                    text(
                        "UPDATE conversation_messages SET payload=CAST(:payload AS jsonb) "
                        "WHERE user_id=:owner AND session_id=:sid AND message_id=:mid"
                    ),
                    {"owner": owner, "sid": sid, "mid": mid, "payload": jsonb_text(updated)},
                )
                canonical = [
                    updated if str(item.get("id") or "") == mid else item
                    for item in canonical
                ]
            patched_thread = []
            found = False
            for item in current["messages"]:
                if str(item.get("id") or "") == mid:
                    patched_thread.append({**item, "compaction_checkpoint": checkpoint})
                    found = True
                else:
                    patched_thread.append(item)
            if not found and not existing:
                return None
            messages = _merge_messages(patched_thread, [], canonical)
            return _write_thread(conn, owner, sid, current, messages)

    def delete(self, session_id: str, user_id: str = "public") -> bool:
        sid = str(session_id or "").strip()
        if not sid:
            return False
        owner = _authenticated_user_id(user_id)
        with self._engine.begin() as conn:
            _configure_owner(conn, owner)
            locked = _locked_thread(conn, owner, sid, create=False)
            if locked is None:
                return False
            if conn.execute(text("SELECT to_regclass('reports')")).scalar() is not None:
                from backend.services.report_index import delete_session_on_connection
                delete_session_on_connection(conn, session_id=sid, user_id=owner)
            result = conn.execute(
                text(
                    "DELETE FROM conversation_threads "
                    "WHERE user_id=:user_id AND session_id=:session_id"
                ),
                {"user_id": owner, "session_id": sid},
            )
        return bool(result.rowcount)


ConversationStore = PostgresConversationStore


def get_conversation_store() -> PostgresConversationStore | UnavailableConversationStore:
    global _STORE_SINGLETON
    with _STORE_LOCK:
        if _STORE_SINGLETON is None:
            dsn = resolve_core_postgres_dsn(required=False)
            try:
                _STORE_SINGLETON = PostgresConversationStore(dsn=dsn) if dsn else UnavailableConversationStore()
            except Exception:
                _STORE_SINGLETON = UnavailableConversationStore()
        return _STORE_SINGLETON


def reset_conversation_store_cache() -> None:
    global _STORE_SINGLETON
    with _STORE_LOCK:
        _STORE_SINGLETON = None


__all__ = [
    "ConversationStore",
    "ConversationStoreUnavailable",
    "ConversationVersionConflict",
    "PostgresConversationStore",
    "get_conversation_store",
    "reset_conversation_store_cache",
]
