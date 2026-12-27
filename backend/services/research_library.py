"""从本人可见的会话构建检索结果和续研依据。只投影公开正文与结构化标的。"""
from __future__ import annotations

import asyncio
import heapq
import time
from datetime import datetime, timezone
from typing import Any, Iterable


def apply_tracking(message: dict, changes: dict) -> None:
    action = changes["action"]
    if action == "cancel":
        message.pop("research_tracking", None)
        return
    tracking = dict(message.get("research_tracking") or {})
    if action == "follow":
        focus = str(changes.get("focus") or "").strip()
        symbol = str(changes.get("symbol") or "").strip().upper()
        if not focus or not symbol:
            raise ValueError("请选择股票并填写跟踪问题")
        original_symbols = message_symbols({**message, "research_tracking": None})
        if original_symbols and symbol not in original_symbols:
            raise ValueError("标的与原研究不一致")
        if tracking.get("symbol") != symbol:
            tracking = {"symbol": symbol, "since": int(time.time() * 1000), "read": [], "later": []}
        tracking.update(focus=focus, paused=False)
    elif not tracking:
        raise LookupError("跟踪已取消")
    elif action in {"pause", "resume"}:
        tracking["paused"] = action == "pause"
    elif action in {"read", "later"}:
        event = changes.get("event")
        if not event:
            raise ValueError("缺少变化记录")
        for field in ("read", "later"):
            tracking[field] = [key for key in tracking.get(field, []) if key != event]
        tracking[action] = [*tracking[action][-99:], event]
        snapshot = changes.get("snapshot")
        saved = [row for row in tracking.get("saved", []) if row["id"] in tracking["later"] and row["id"] != event]
        if action == "later" and snapshot and snapshot["id"] == event:
            saved.append(snapshot)
        tracking["saved"] = saved
    message["research_tracking"] = tracking


def message_symbols(message: dict) -> list[str]:
    values = list(message.get("tickers") or [])
    report = message.get("report") or {}
    if isinstance(report, dict):
        values.extend(str(report.get("ticker") or "").split(","))
    for step in message.get("thinking") or []:
        if not isinstance(step, dict):
            continue
        result = step.get("result") or {}
        payload = result.get("payload", result) if isinstance(result, dict) else {}
        inputs = payload.get("inputs") if isinstance(payload, dict) else None
        if isinstance(inputs, dict):
            values.extend([inputs.get("ticker"), inputs.get("symbol")])
    tracking = message.get("research_tracking") or {}
    values.append(tracking.get("symbol"))
    return list(dict.fromkeys(value.strip().upper() for value in values
                              if isinstance(value, str) and value.strip() and value.upper() != "RESEARCH"))


def _visible(message: Any) -> bool:
    return (isinstance(message, dict) and message.get("role") in {"user", "assistant"}
            and not message.get("deleted") and message.get("id") != "welcome")


def _time_ms(message: dict, record: dict) -> int:
    value = message.get("timestamp") or record.get("updated_at") or 0
    if not isinstance(value, (int, float)):
        return 0
    return int(value * 1000 if value < 10_000_000_000 else value)


def _matching_messages(records: Iterable[dict], owner: str, *, q: str, symbol: str,
                       status: str, tracked: bool) -> Iterable[dict]:
    needle = q.strip().casefold()
    ticker = symbol.strip().upper()
    for record in records:
        sid = str(record.get("session_id") or "")
        parts = sid.split(":")
        if len(parts) != 3 or parts[1] != owner or record.get("archived"):
            continue
        messages = [m for m in record.get("messages") or [] if _visible(m)]
        title = str(record.get("title") or "研究对话")
        replies = {m["reply_to"]: m for m in messages if m.get("reply_to")}
        question = ""
        for index, message in enumerate(messages):
            user = message["role"] == "user"
            content = str(message.get("content") or "")
            if user:
                question = content
                if tracked or not needle:
                    continue
            tracking = message.get("research_tracking")
            if tracked and not tracking:
                continue
            answer = replies.get(message.get("id"), message) if user else message
            symbols = message_symbols(answer)
            if ticker and ticker not in symbols:
                continue
            state = answer.get("run_status") or "saved"
            if answer.get("answer_status") == "partial":
                state = "partial"
            if status and state != status:
                continue
            offset = content.casefold().find(needle)
            if offset < 0 and needle.upper() not in symbols and not (index == 0 and needle in title.casefold()):
                continue
            start = max(0, offset - 42)
            yield {
                "session_id": sid, "message_id": message.get("id"), "message_index": index,
                "run_id": message.get("run_id"), "role": message["role"], "title": title,
                "question": question[:180], "snippet": content[start:start + 240],
                "timestamp": _time_ms(message, record), "symbols": symbols, "status": state,
                "report_id": (message.get("report_index") or message.get("report") or {}).get("report_id"),
                "tracking": tracking, "prediction_ids": message.get("prediction_ids") or [],
            }


def search_research(records: Iterable[dict], owner: str, *, q: str = "", symbol: str = "",
                    status: str = "", tracked: bool = False, cursor: int = 0, limit: int = 20) -> dict:
    end = cursor + limit
    matches = _matching_messages(records, owner, q=q, symbol=symbol, status=status, tracked=tracked)
    results = heapq.nlargest(end + 1, matches,
                             key=lambda row: (row["timestamp"], row["session_id"], row["message_index"]))
    return {"items": results[cursor:end], "next_cursor": end if end < len(results) else None}


def source_snapshot(items: list[dict] | None) -> list[dict]:
    keys = ("title", "url", "as_of", "source_id", "published_at", "source")
    return [{key: str(item[key])[:500] for key in keys if item.get(key)}
            for item in (items or [])[:12] if isinstance(item, dict)]


def message_basis(owner: str, reference: dict, symbol: str | None = None) -> dict:
    from backend.services.conversation_store import get_conversation_store

    sid = reference["session_id"]
    parts = sid.split(":")
    if not owner or owner == "public" or len(parts) != 3 or parts[1] != owner:
        raise LookupError("原研究不可用")
    record = get_conversation_store().get(sid, user_id=owner)
    if not record or record.get("archived"):
        raise LookupError("原研究不可用")
    question = ""
    for message in record["messages"]:
        if not _visible(message):
            continue
        if message["role"] == "user":
            question = str(message.get("content") or "")
            continue
        if message.get("id") != reference["message_id"]:
            continue
        if (message.get("error") or message.get("isLoading") or message.get("run_status") == "running"
                or (reference.get("run_id") and message.get("run_id") != reference["run_id"])):
            break
        symbols = message_symbols(message)
        if symbol and symbol.upper() not in symbols:
            raise LookupError("标的与原研究不一致")
        result = {
            "message_id": message.get("id"), "run_id": message.get("run_id"),
            "question": question[:2000], "answer": str(message.get("content") or "")[:10000],
            "timestamp_ms": _time_ms(message, record), "symbols": symbols,
            "sources": source_snapshot(message.get("evidence_pool")),
        }
        if reference.get("artifact_id"):
            artifacts = [block.get("artifact") for block in message.get("blocks") or []
                         if isinstance(block, dict) and block.get("kind") == "artifact"]
            artifact = next((a for a in artifacts if a and a.get("artifact_id") == reference["artifact_id"]), None)
            if not artifact:
                raise LookupError("原图表不可用")
            result["artifact"] = {key: artifact.get(key) for key in ("artifact_id", "title", "method", "limitations", "source_refs")}
            spec = artifact.get("spec") or {}
            result["artifact"]["series"] = [{key: series.get(key) for key in ("field", "label", "unit")}
                                            for series in (spec.get("series") or [])[:30] if isinstance(series, dict)]
        return result
    raise LookupError("找不到所选版本的原回答")


_TRACKED_8K_ITEMS: dict[str, str] = {
    "2.02": "业绩快报",
    "8.01": "重大事项",
    "7.01": "公开披露",
    "4.02": "财报重述提示",
    "2.01": "重大并购/资产处置",
    "1.01": "重大协议",
}


def _filing_changes(symbol: str) -> list[dict]:
    from backend.tools.sec import get_sec_filings

    local = symbol.endswith((".HK", ".SS", ".SZ", ".BJ"))
    if local:
        from backend.tools.local_disclosure import get_local_market_filings
        payload = get_local_market_filings(symbol, limit=6)
        if payload.get("error") or payload.get("ticker") != symbol:
            raise LookupError("财报来源暂不可用")
        rows = payload.get("filings", [])
        allowed_forms = {"annual_report", "quarterly_report", "interim_report"}
    else:
        periodic_forms = ["10-K", "10-Q", "10-K/A", "10-Q/A", "20-F", "20-F/A"]
        periodic_payload = get_sec_filings(symbol, forms=periodic_forms, limit=6)
        if periodic_payload.get("error") or periodic_payload.get("ticker") != symbol:
            raise LookupError("财报来源暂不可用")
        # 单独拉取近期 8-K 再按结构化项目号过滤，避免例行 8-K 挤掉 10-K/10-Q 定期财报。
        current_payload = get_sec_filings(symbol, forms=["8-K", "8-K/A"], limit=25)
        current_rows = []
        if not current_payload.get("error") and current_payload.get("ticker") == symbol:
            for row in current_payload.get("filings", []):
                items = [str(code).strip() for code in (row.get("items") or []) if str(code).strip()]
                if any(code in _TRACKED_8K_ITEMS for code in items):
                    current_rows.append(row)
                    if len(current_rows) >= 6:
                        break
        rows = [*current_rows, *(periodic_payload.get("filings") or [])]
        allowed_forms = {*periodic_forms, "8-K", "8-K/A"}

    changes = []
    for row in rows:
        form = row.get("form")
        if form not in allowed_forms or (local and not row.get("issuer_verified")):
            continue
        date = row.get("acceptance_datetime") or row.get("filing_date")
        url = str(row.get("filing_url") or "")
        if not date or not url.startswith(("https://", "http://")):
            continue
        items = [str(code).strip() for code in (row.get("items") or []) if str(code).strip()]
        if not local and form in {"8-K", "8-K/A"}:
            matched_items = [code for code in items if code in _TRACKED_8K_ITEMS]
            if not matched_items:
                continue
            item_desc = " / ".join(f"{_TRACKED_8K_ITEMS[code]} Item {code}" for code in matched_items[:2])
            default_label = f"{symbol} 披露 {form}（{item_desc}）"
        else:
            default_label = f"{symbol} 披露 {form} · 财期 {row.get('report_date') or '未注明'}"
        key = row.get("accession_number") or url
        label = row.get("title") or default_label
        changes.append({"id": f"filing:{key}"[:512], "kind": "filing", "title": label[:500],
                        "source": "交易所公告" if local else "SEC EDGAR", "url": url, "published_at": date})
    return changes


def _news_changes(symbol: str) -> list[dict]:
    from backend.tools.news import get_company_news

    articles = get_company_news(symbol, limit=15)
    if isinstance(articles, dict):
        if articles.get("status") == "empty":
            return []
        raise LookupError("新闻来源暂不可用")
    changes = []
    for item in articles:
        quality = item.get("event_quality") or {}
        url = str(item.get("url") or "")
        if (quality.get("usable_as_catalyst") is not True or quality.get("evidence_role") != "reported_news"
                or quality.get("subject_match") != "headline" or item.get("ticker") != symbol
                or not quality.get("event_id") or not quality.get("published_at")
                or not url.startswith(("https://", "http://"))):
            continue
        changes.append({"id": quality["event_id"], "kind": "news", "title": item["title"][:500],
                        "source": str(quality.get("source_domain") or item.get("source") or "媒体报道")[:160],
                        "url": url, "published_at": quality["published_at"]})
    return changes


async def load_research_changes(symbol: str) -> dict:
    """仅向行情源发送股票代码，跟踪问题、原文、预测留在账户内。"""
    sources = {"财报": _filing_changes, "新闻": _news_changes}
    results = await asyncio.gather(*(
        asyncio.wait_for(asyncio.to_thread(fetch, symbol), timeout=12) for fetch in sources.values()
    ), return_exceptions=True)
    events = {}
    unavailable = []
    for name, rows in zip(sources, results):
        if isinstance(rows, BaseException):
            unavailable.append(name)
            continue
        for row in rows:
            try:
                date = datetime.fromisoformat(row["published_at"].replace("Z", "+00:00"))
            except (AttributeError, ValueError):
                continue
            if not date.tzinfo:
                date = date.replace(tzinfo=timezone.utc)
            if date.timestamp() <= time.time() and len(row["url"]) <= 2048:
                events.setdefault(row["id"], row)
    return {"items": list(events.values()), "unavailable": unavailable}
