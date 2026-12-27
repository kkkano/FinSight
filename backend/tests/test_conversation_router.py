# -*- coding: utf-8 -*-
from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
import pytest

from backend.api.conversation_router import ConversationRouterDeps, create_conversation_router


def test_visible_research_search_paginates_and_ignores_private_fields():
    client, _ = _build_client()
    sid = "public:user:thread"
    client.post("/api/conversations", json={"session_id": sid, "title": "苹果", "messages": [
        {"id": "user1", "role": "user", "content": "放缓一半呢"},
        {"id": "a", "role": "assistant", "reply_to": "user1", "content": "假设放缓一半",
         "tickers": ["AAPL", "MSFT"], "thinking": [{"content": "内部过程"}]},
        {"role": "system", "content": "内部过程"},
        {"role": "assistant", "deleted": True, "content": "内部过程"},
        {"role": "user", "content": "最近一轮"},
    ]})
    url = "/api/conversations/search"
    first = client.get(url, params={"q": "放缓一半", "limit": 1, "symbol": "MSFT"}).json()
    assert first["items"][0]["message_id"] == "a" and first["next_cursor"] == 1
    assert client.get(url, params={"q": "放缓一半", "cursor": 1}).json()["items"][0]["message_id"] == "user1"
    assert client.get(url, params={"q": "内部过程"}).json()["items"] == []
    assert client.get(url, headers={"x-test-user": "other"}).json()["items"] == []
    assert client.get(url, headers={"x-test-user": "public"}).status_code == 401


def test_tracking_read_is_idempotent_and_cannot_revive_cancelled_follow():
    from backend.services.research_library import apply_tracking

    message = {}
    apply_tracking(message, {"action": "follow", "focus": "收入变化", "symbol": "aapl"})
    for action in ("later", "read", "read", "pause"):
        apply_tracking(message, {"action": action, "event": "filing-1"})
    tracking = message["research_tracking"]
    assert tracking["paused"] and tracking["read"] == ["filing-1"] and tracking["later"] == []
    apply_tracking(message, {"action": "cancel"})
    with pytest.raises(LookupError):
        apply_tracking(message, {"action": "read", "event": "filing-1"})


def test_research_reference_requires_owned_visible_message_and_artifact(monkeypatch):
    from backend.services.research_library import message_basis

    message = {"id": "a", "role": "assistant", "content": "原判断", "tickers": ["AAPL"], "run_id": "v2",
               "blocks": [{"kind": "artifact", "artifact": {"artifact_id": "chart", "spec": {
                   "series": [{"field": "margin", "unit": "%"}]}}}], "thinking": [{"private": "内部记录"}]}

    class Store:
        def get(self, sid, user_id):
            assert sid == "public:user:thread" and user_id == "user"
            return {"messages": [{"role": "user", "content": "原问题"}, message]}

    monkeypatch.setattr("backend.services.conversation_store.get_conversation_store", Store)
    ref = {"session_id": "public:user:thread", "message_id": "a", "run_id": "v2", "artifact_id": "chart"}
    basis = message_basis("user", ref, "AAPL")
    assert basis["question"] == "原问题" and basis["artifact"]["series"][0]["unit"] == "%"
    assert "内部记录" not in str(basis)
    for owner, symbol, patch in [("other", "AAPL", {}), ("user", "MSFT", {}), ("user", "AAPL", {"run_id": "v1"}),
                                 ("user", "AAPL", {"artifact_id": "missing"})]:
        with pytest.raises(LookupError):
            message_basis(owner, {**ref, **patch}, symbol)
    message["deleted"] = True
    with pytest.raises(LookupError):
        message_basis("user", ref)


@pytest.mark.asyncio
async def test_changes_filter_future_reprints_and_independent_source_failure(monkeypatch):
    from backend.services import research_library

    def unavailable(symbol):
        raise TimeoutError

    event = {"id": "quarter", "published_at": "2026-01-01", "url": "https://example.org/q"}
    monkeypatch.setattr(research_library, "_news_changes", unavailable)
    monkeypatch.setattr(research_library, "_filing_changes", lambda symbol: [
        event, event, {**event, "id": "restated"}, {**event, "id": "future", "published_at": "2099-01-01"},
        {**event, "id": "unknown", "published_at": None}])
    result = await research_library.load_research_changes("AAPL")
    assert result["unavailable"] == ["新闻"]
    assert [item["id"] for item in result["items"]] == ["quarter", "restated"]


def test_us_filing_changes_include_material_8k_items_and_skip_routine_8k(monkeypatch):
    from backend.services import research_library

    routine_8ks = [
        {"form": "8-K", "items": ["5.07"], "accession_number": f"acc-507-{i}",
         "filing_date": "2025-05-01", "acceptance_datetime": "2025-05-01T18:00:00Z",
         "filing_url": f"https://www.sec.gov/Archives/edgar/data/1/acc507{i}/vote.htm"}
        for i in range(15)
    ]
    material_8ks = [
        {"form": "8-K", "items": ["2.02", "9.01"], "accession_number": "acc-202",
         "filing_date": "2025-05-28", "acceptance_datetime": "2025-05-28T20:20:00Z",
         "filing_url": "https://www.sec.gov/Archives/edgar/data/1/acc202/q1.htm"},
        {"form": "8-K", "items": ["8.01"], "accession_number": "acc-801",
         "filing_date": "2025-04-15", "acceptance_datetime": "2025-04-15T21:22:00Z",
         "filing_url": "https://www.sec.gov/Archives/edgar/data/1/acc801/h20.htm"},
    ]
    periodic = [
        {"form": "10-Q", "items": [], "accession_number": "acc-10q", "report_date": "2025-04-27",
         "filing_date": "2025-05-28", "acceptance_datetime": "2025-05-28T21:00:00Z",
         "filing_url": "https://www.sec.gov/Archives/edgar/data/1/acc10q/10q.htm"},
    ]

    def fake_sec(symbol, forms=None, limit=12):
        form_set = set(forms or [])
        if form_set == {"8-K", "8-K/A"}:
            # 模拟 15 份例行 8-K 排在前面，实质 8-K 排在后面
            return {"ticker": symbol, "error": None, "filings": [*routine_8ks, *material_8ks][:limit]}
        assert "10-Q" in form_set and "8-K" not in form_set
        return {"ticker": symbol, "error": None, "filings": periodic[:limit]}

    monkeypatch.setattr("backend.tools.sec.get_sec_filings", fake_sec)
    items = research_library._filing_changes("NVDA")
    assert [row["id"] for row in items] == ["filing:acc-202", "filing:acc-801", "filing:acc-10q"]
    assert "业绩快报 Item 2.02" in items[0]["title"]
    assert "重大事项 Item 8.01" in items[1]["title"]


class _FakeContext:
    def __init__(self) -> None:
        self._state = {
            "turns": 2,
            "current_focus": "AAPL",
            "pending_clarification": False,
            "cached_data_keys": ["price:AAPL"],
        }

    def get_state(self) -> dict:
        return dict(self._state)


def _build_client() -> tuple[TestClient, list[tuple[str, str]]]:
    cleared: list[tuple[str, str]] = []
    contexts = {"public:user:thread": _FakeContext()}
    records: dict[tuple[str, str], dict] = {
        ("user", "public:user:thread"): {"session_id": "public:user:thread"},
    }

    def resolve_thread_id(session_id: str | None) -> str:
        return session_id or "public:anonymous:new-thread"

    def get_session_context(session_id: str):
        return contexts.setdefault(session_id, _FakeContext())

    def list_session_contexts():
        return [
            {
                "session_id": session_id,
                "turns": context.get_state()["turns"],
                "current_focus": context.get_state()["current_focus"],
                "last_access": 123.0,
            }
            for session_id, context in contexts.items()
        ]

    async def clear_session_context(session_id: str, user_id: str):
        cleared.append((session_id, user_id))
        contexts.pop(session_id, None)
        return {"context": True, "reports": 1, "rag_collections": 2}

    def upsert_record(session_id: str, payload: dict, user_id: str):
        record = {"session_id": session_id, **payload}
        records[(user_id, session_id)] = record
        return dict(record)

    app = FastAPI()

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.user_id = request.headers.get("x-test-user", "user")
        return await call_next(request)

    app.include_router(
        create_conversation_router(
            ConversationRouterDeps(
                resolve_thread_id=resolve_thread_id,
                get_session_context=get_session_context,
                list_session_contexts=list_session_contexts,
                clear_session_context=clear_session_context,
                list_conversation_records=lambda user_id: [
                    dict(record)
                    for (owner, _), record in records.items()
                    if owner == user_id
                ],
                get_conversation_record=lambda session_id, user_id: records.get((user_id, session_id)),
                upsert_conversation_record=upsert_record,
                delete_conversation_record=lambda session_id, user_id: records.pop(
                    (user_id, session_id), None
                ) is not None,
            )
        )
    )
    return TestClient(app), cleared


def _build_store_client() -> tuple[TestClient, dict[tuple[str, str], dict]]:
    contexts = {"public:user:thread": _FakeContext()}
    records: dict[tuple[str, str], dict] = {}

    def resolve_thread_id(session_id: str | None) -> str:
        return session_id or "public:anonymous:new-thread"

    def get_session_context(session_id: str):
        return contexts.setdefault(session_id, _FakeContext())

    def list_session_contexts():
        return [{"session_id": session_id, "turns": context.get_state()["turns"]} for session_id, context in contexts.items()]

    def upsert_record(session_id: str, payload: dict, user_id: str):
        key = (user_id, session_id)
        current = dict(records.get(key) or {"session_id": session_id, "messages": []})
        if "title" in payload:
            current["title"] = payload["title"]
        if "messages" in payload:
            current["messages"] = payload["messages"]
            current["message_count"] = len(payload["messages"])
        records[key] = current
        return dict(current)

    app = FastAPI()

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.user_id = request.headers.get("x-test-user", "user")
        return await call_next(request)

    app.include_router(
        create_conversation_router(
            ConversationRouterDeps(
                resolve_thread_id=resolve_thread_id,
                get_session_context=get_session_context,
                list_session_contexts=list_session_contexts,
                clear_session_context=lambda session_id, _user_id: {
                    "context": contexts.pop(session_id, None) is not None
                },
                list_conversation_records=lambda user_id: [
                    dict(record)
                    for (owner, _), record in records.items()
                    if owner == user_id
                ],
                get_conversation_record=lambda session_id, user_id: records.get((user_id, session_id)),
                upsert_conversation_record=upsert_record,
                delete_conversation_record=lambda session_id, user_id: records.pop(
                    (user_id, session_id), None
                ) is not None,
            )
        )
    )
    return TestClient(app), records


def test_conversation_router_create_get_list_and_delete_flow():
    client, cleared = _build_client()

    created = client.post("/api/conversations", json={}).json()
    assert created["success"] is True
    assert created["session_id"] == "public:user:new-thread"
    assert created["conversation"]["turns"] == 2

    listed = client.get("/api/conversations").json()
    assert listed["success"] is True
    assert listed["count"] >= 1
    assert any(item["session_id"] == "public:user:new-thread" for item in listed["items"])

    detail = client.get("/api/conversations/public:user:thread").json()
    assert detail["success"] is True
    assert detail["conversation"]["current_focus"] == "AAPL"

    deleted = client.delete("/api/conversations/public:user:thread").json()
    assert deleted["success"] is True
    assert deleted["session_id"] == "public:user:thread"
    assert deleted["cleared"] == {
        "context": True,
        "reports": 1,
        "rag_collections": 2,
        "conversation_store": 1,
    }
    assert cleared == [("public:user:thread", "user")]


def test_conversation_router_persists_messages_and_deletes_record():
    client, records = _build_store_client()

    created = client.post(
        "/api/conversations",
        json={
            "session_id": "public:user:thread",
            "title": "Google follow-up",
            "messages": [{"role": "user", "content": "GOOGL news"}],
        },
    ).json()

    assert created["success"] is True
    assert created["conversation"]["title"] == "Google follow-up"
    assert created["conversation"]["message_count"] == 1
    assert records[("user", "public:user:thread")]["messages"][0]["content"] == "GOOGL news"

    listed = client.get("/api/conversations").json()
    assert any(
        item["session_id"] == "public:user:thread" and item["title"] == "Google follow-up"
        for item in listed["items"]
    )

    deleted = client.delete("/api/conversations/public:user:thread").json()
    assert deleted["cleared"]["conversation_store"] == 1
    assert ("user", "public:user:thread") not in records


def test_conversation_sidebar_lists_saved_threads_without_loading_bodies_into_the_response():
    client, records = _build_store_client()
    sid = "public:user:stored-thread"
    welcome = {"id": "welcome", "role": "assistant", "content": "Welcome"}
    answer = {"id": "answer", "role": "assistant", "content": "Stored answer",
              "run_status": "completed", "answer_status": "partial"}
    records[("user", sid)] = {"session_id": sid, "title": "INTC analysis", "messages": [
        welcome, {"id": "question", "role": "user", "content": "Analyze INTC"}, answer]}
    records[("user", "public:user:empty")] = {"session_id": "public:user:empty", "messages": [welcome]}
    records[("other", "public:other:private")] = {"session_id": "public:other:private", "messages": [answer]}

    response = client.get("/api/conversations", params={"summary_only": True}).json()
    assert response["count"] == 1
    summary = response["items"][0]
    assert (summary["session_id"], summary["message_count"], summary["run_status"], summary["answer_status"]) == (
        sid, 2, "completed", "partial")
    assert "messages" not in summary and "Stored answer" not in str(summary)
    assert client.get("/api/conversations/" + sid).json()["conversation"]["messages"][-1] == answer


def test_conversation_router_rejects_bad_session_id():
    def resolve_thread_id(_session_id: str | None) -> str:
        raise ValueError("session_id format invalid")

    app = FastAPI()

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.user_id = "user"
        return await call_next(request)

    app.include_router(
        create_conversation_router(
            ConversationRouterDeps(
                resolve_thread_id=resolve_thread_id,
                get_session_context=lambda _session_id: object(),
                list_session_contexts=lambda: [],
                clear_session_context=lambda _session_id, _user_id: {},
            )
        )
    )

    response = TestClient(app).delete("/api/conversations/bad")

    assert response.status_code == 422
    assert "session_id" in response.text


def test_conversation_router_rejects_anonymous_and_cross_user_session_access():
    client, records = _build_store_client()
    alice = {"x-test-user": "alice"}
    bob = {"x-test-user": "bob"}

    anonymous = client.get("/api/conversations", headers={"x-test-user": "public"})
    assert anonymous.status_code == 401
    assert anonymous.json()["detail"]["code"] == "auth_required"

    created = client.post(
        "/api/conversations",
        headers=bob,
        json={"session_id": "public:bob:thread", "title": "Bob private"},
    )
    assert created.status_code == 200
    assert ("bob", "public:bob:thread") in records

    forged_create = client.post(
        "/api/conversations",
        headers=alice,
        json={"session_id": "public:bob:thread", "title": "Forged"},
    )
    forged_get = client.get("/api/conversations/public:bob:thread", headers=alice)
    forged_delete = client.delete("/api/conversations/public:bob:thread", headers=alice)
    missing_get = client.get("/api/conversations/public:alice:missing", headers=alice)
    missing_delete = client.delete("/api/conversations/public:alice:missing", headers=alice)

    assert forged_create.status_code == 404
    assert forged_get.status_code == 404
    assert forged_delete.status_code == 404
    assert missing_get.status_code == 200
    assert missing_get.json()["conversation"] == {"session_id": "public:alice:missing"}
    assert missing_delete.status_code == 404
    assert ("alice", "public:bob:thread") not in records
    assert ("bob", "public:bob:thread") in records
