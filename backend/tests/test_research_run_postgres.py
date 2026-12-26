"""只允许在 finsight_test_* 隔离数据库运行的真实 PostgreSQL 事务验收。

FINSIGHT_TEST_POSTGRES_DSN 未设置时跳过，不读取任何生产 DSN。
建议用拥有测试库的非 superuser 角色运行，以同时验证 FORCE RLS。
"""
from __future__ import annotations

import importlib.util
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from backend.services.conversation_store import ConversationVersionConflict, PostgresConversationStore
from backend.services.database import normalize_sync_postgres_dsn
from backend.services.report_index import ReportIndexStore, ReportIndexStoreUnavailable
from backend.services.research_run_store import PostgresResearchRunStore, ResearchRunConflict, request_fingerprint


@pytest.fixture
def stores():
    raw = os.getenv("FINSIGHT_TEST_POSTGRES_DSN", "")
    if not raw:
        pytest.skip("未配置隔离 FINSIGHT_TEST_POSTGRES_DSN")
    dsn = normalize_sync_postgres_dsn(raw)
    if not str(make_url(dsn).database or "").startswith("finsight_test_"):
        pytest.fail("只允许 finsight_test_* 数据库，拒绝在业务数据库执行验收")
    schema = "delivery_" + uuid.uuid4().hex
    admin = create_engine(dsn)
    with admin.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(dsn, connect_args={"options": f"-csearch_path={schema}"})
    try:
        with engine.begin() as conn:
            conn.execute(text("""
                CREATE TABLE conversation_threads (
                    user_id TEXT NOT NULL,session_id TEXT NOT NULL,title TEXT NOT NULL,
                    messages JSONB NOT NULL DEFAULT '[]'::jsonb,message_count INTEGER NOT NULL DEFAULT 0,
                    last_message_preview TEXT NOT NULL DEFAULT '',pinned BOOLEAN NOT NULL DEFAULT false,
                    archived BOOLEAN NOT NULL DEFAULT false,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(user_id,session_id)
                )
            """))
            conn.execute(text("""
                CREATE TABLE reports (
                    report_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    session_id TEXT NOT NULL,
                    ticker TEXT NULL,
                    title TEXT NULL,
                    summary TEXT NULL,
                    tags JSONB NULL,
                    generated_at TIMESTAMPTZ NULL,
                    confidence_score DOUBLE PRECISION NULL,
                    trace_digest JSONB NOT NULL DEFAULT '{}'::jsonb,
                    report JSONB NOT NULL,
                    quality_state TEXT NOT NULL DEFAULT 'pass',
                    publishable BOOLEAN NOT NULL DEFAULT true,
                    quality_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
                    source_type TEXT NOT NULL DEFAULT 'ai_generated',
                    filing_type TEXT NULL,
                    publisher TEXT NULL,
                    share_token TEXT NULL,
                    shared_at TIMESTAMPTZ NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """))
            conn.execute(text("""
                CREATE TABLE report_citations (
                    id BIGSERIAL PRIMARY KEY,
                    report_id TEXT NOT NULL REFERENCES reports(report_id) ON DELETE CASCADE,
                    user_id TEXT NOT NULL,
                    session_id TEXT NOT NULL,
                    source_id TEXT NULL,
                    title TEXT NULL,
                    url TEXT NULL,
                    snippet TEXT NULL,
                    published_date TEXT NULL,
                    confidence DOUBLE PRECISION NULL,
                    citation JSONB NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    UNIQUE(report_id,source_id)
                )
            """))
            # 升级前先写真实旧行，验证新增迁移不重写历史。
            conn.execute(text("INSERT INTO conversation_threads(user_id,session_id,title,messages,message_count) "
                              "VALUES ('alice','public:alice:legacy','旧会话','[{\"role\":\"user\",\"content\":\"历史正文\"}]',1)"))
            path = Path(__file__).resolve().parents[2] / "migrations/versions/20261003_0005_research_delivery.py"
            spec = importlib.util.spec_from_file_location("delivery_migration_test", path)
            migration = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(migration)
            migration.op = SimpleNamespace(execute=lambda sql: conn.execute(text(sql)))
            migration.upgrade()
        yield PostgresResearchRunStore(engine=engine), PostgresConversationStore(engine=engine), engine
    finally:
        engine.dispose()
        with admin.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        admin.dispose()


def begin(store, *, run="run-1", user_message="u-1", assistant_message="a-1", owner="alice", query="真实问题"):
    return store.begin(user_id=owner, run_id=run, session_id=f"public:{owner}:thread", query=query,
                       fingerprint=request_fingerprint({"query": query}), user_message_id=user_message,
                       assistant_message_id=assistant_message)


def finish(store, *, run="run-1", answer="完整答案", owner="alice"):
    return store.finish(run, {"type": "done", "response": answer, "publishable": True, "answer_status": "answered"}, user_id=owner)


def test_upgrade_preserves_history_and_enables_owner_rls(stores):
    _runs, conversations, engine = stores
    old = conversations.get("public:alice:legacy", "alice")
    assert old["messages"] == [{"role": "user", "content": "历史正文"}]
    assert old["version"] == 0
    with engine.connect() as conn:
        policies = conn.execute(text("SELECT tablename FROM pg_policies WHERE schemaname=current_schema() ORDER BY tablename")).scalars().all()
        assert policies == ["conversation_messages", "research_runs"]
        flags = conn.execute(text("SELECT relrowsecurity,relforcerowsecurity FROM pg_class "
                                  "WHERE relnamespace=current_schema()::regnamespace AND relname IN ('research_runs','conversation_messages')")).all()
        assert flags == [(True, True), (True, True)]


def test_atomic_final_message_duplicate_done_and_stale_snapshot(stores):
    runs, conversations, _engine = stores
    row, created = begin(runs)
    assert created and row["status"] == "running"
    placeholder = conversations.get("public:alice:thread", "alice")
    assert placeholder["messages"][1]["isLoading"] is True
    assert placeholder["messages"][1]["run_id"] == "run-1"
    done = finish(runs)
    duplicate = finish(runs, answer="不允许覆盖已冻结的答案")
    assert duplicate == done
    assert done["persistence_status"] == "saved"
    assert done["assistant_message"]["content"] == "完整答案"
    conversations.upsert("public:alice:thread", {"messages": [{"id": "u-1", "role": "user", "content": "真实问题"},
                         {"id": "a-1", "role": "assistant", "content": "被截断的旧快照"}]}, "alice")
    restored = conversations.get("public:alice:thread", "alice")
    assert len(restored["messages"]) == 2 and restored["messages"][1]["content"] == "完整答案"
    with pytest.raises(ConversationVersionConflict):
        conversations.upsert("public:alice:thread", {"messages": [], "expected_version": 0}, "alice")


def test_tracked_research_survives_stale_snapshots_and_respects_visibility(stores):
    runs, conversations, engine = stores
    sid = "public:alice:thread"
    begin(runs)
    finish(runs, answer="服务收入增速放缓一半")
    old = conversations.get(sid, "alice")
    other_device = PostgresConversationStore(engine=engine)
    conversations.track("alice", sid, "a-1", {"action": "follow", "symbol": "AAPL", "focus": "服务收入"})
    other_device.track("alice", sid, "a-1", {"action": "read", "event": "filing:123"})
    conversations.upsert(sid, {"messages": old["messages"]}, "alice")

    hits = other_device.search("alice", q="放缓一半", symbol="AAPL", tracked=True)["items"]
    assert [hit["message_id"] for hit in hits] == ["a-1"]
    assert hits[0]["tracking"]["read"] == ["filing:123"]
    assert conversations.search("bob", q="放缓一半")["items"] == []
    with pytest.raises(LookupError):
        conversations.track("bob", sid, "a-1", {"action": "cancel"})

    other_device.track("alice", sid, "a-1", {"action": "cancel"})
    assert conversations.search("alice", tracked=True)["items"] == []
    other_device.delete_message(sid, "a-1", "alice")
    assert conversations.search("alice", q="放缓一半")["items"] == []
    with pytest.raises(LookupError):
        conversations.track("alice", sid, "a-1", {"action": "resume"})


def test_message_id_conflict_rolls_back_run_and_does_not_mutate_history(stores):
    runs, conversations, _engine = stores
    begin(runs)
    before = conversations.get("public:alice:thread", "alice")
    with pytest.raises(ResearchRunConflict):
        begin(runs, run="conflicting", assistant_message="a-2", query="different")
    assert runs.get("conflicting", user_id="alice") is None
    assert conversations.get("public:alice:thread", "alice") == before


def test_two_workers_racing_same_run_pay_only_once(stores):
    runs, conversations, _engine = stores
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: begin(runs), range(2)))
    assert sorted(created for _row, created in results) == [False, True]
    assert len(conversations.get("public:alice:thread", "alice")["messages"]) == 2


def test_retry_replaces_visible_reply_and_late_old_run_cannot_overwrite(stores):
    runs, conversations, _engine = stores
    begin(runs)
    begin(runs, run="retry-run", assistant_message="retry-assistant")
    finish(runs, run="retry-run", answer="新回答")
    finish(runs, answer="迟到旧回答")
    visible = conversations.get("public:alice:thread", "alice")["messages"]
    assert [message["id"] for message in visible] == ["u-1", "retry-assistant"]
    assert visible[1]["content"] == "新回答"
    assert runs.get("run-1", user_id="alice")["final_payload"]["response"] == "迟到旧回答"


def test_expired_lease_becomes_interrupted_and_cannot_resume_paid_work(stores):
    runs, conversations, engine = stores
    begin(runs)
    with engine.begin() as conn:
        conn.execute(text("SELECT set_config('app.current_user_id','alice',true)"))
        conn.execute(text("UPDATE research_runs SET lease_expires_at=now()-interval '1 second' WHERE user_id='alice' AND run_id='run-1'"))
    recovered = runs.get("run-1", user_id="alice")
    assert recovered["status"] == "interrupted"
    assert recovered["final_payload"]["code"] == "run_interrupted"
    assert conversations.get("public:alice:thread", "alice")["messages"][1]["canRetry"] is True
    row, created = begin(runs)
    assert not created and row["status"] == "interrupted"
    assert finish(runs)["run_status"] == "interrupted"


def test_owner_isolation_and_delete_cascade(stores):
    runs, conversations, _engine = stores
    begin(runs)
    assert runs.get("run-1", user_id="bob") is None
    assert conversations.get("public:alice:thread", "bob") is None
    with pytest.raises(ResearchRunConflict):
        runs.finish("run-1", {"type": "done", "response": "forged"}, user_id="bob")
    assert conversations.delete("public:alice:thread", "alice")
    assert runs.get("run-1", user_id="alice") is None


def test_missing_rls_owner_cannot_read_messages_for_non_superuser(stores):
    runs, _conversations, engine = stores
    begin(runs)
    with engine.begin() as conn:
        if conn.execute(text("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user")).scalar_one():
            pytest.skip("需非 superuser/BYPASSRLS 测试角色验证数据库拒绝跨租户查询")
        assert conn.execute(text("SELECT count(*) FROM research_runs")).scalar_one() == 0
        conn.execute(text("SELECT set_config('app.current_user_id','bob',true)"))
        assert conn.execute(text("SELECT count(*) FROM conversation_messages")).scalar_one() == 0


def test_terminal_with_nul_in_tool_output_is_saved_instead_of_failing(stores):
    # 港股公告 PDF 二进制片段会把 NUL 带进工具输出；jsonb 拒收会让整轮回答丢失
    runs, conversations, _engine = stores
    begin(runs)
    nul = chr(0)
    done = runs.finish("run-1", {"type": "done", "response": "腾讯财报摘要", "publishable": True, "answer_status": "answered",
                                 "sources": [{"snippet": "%PDF" + nul + "binary"}],
                                 "blocks": [{"type": "text", "text": "正文" + nul}]}, user_id="alice")
    assert done["persistence_status"] == "saved"
    assert conversations.get("public:alice:thread", "alice")["messages"][1]["content"] == "腾讯财报摘要"


def _publishable_report(owner: str, run_id: str, session_id: str) -> dict:
    from backend.agent_runtime.finalize import _report_id
    return {
        "report_id": _report_id(owner, run_id),
        "title": f"{owner} 深度研报",
        "ticker": "NVDA",
        "generated_at": "2026-12-13T00:00:00+00:00",
        "synthesis_report": "完整研报正文 [1]",
        "summary": "完整研报摘要",
        "sections": [{"title": "核心结论", "order": 1, "contents": [{"type": "text", "content": "完整研报正文 [1]"}]}],
        "citations": [{"source_id": "1", "title": "SEC 10-K", "url": "https://sec.gov/10k", "snippet": "营收增长"}],
        "quality": {"state": "pass", "reasons": [], "answer_status": "answered"},
        "meta": {"run_id": run_id, "session_id": session_id, "reviews": [{"review_id": "rev_1", "verdict": "pass"}], "artifacts": []},
    }


def test_atomic_report_commit_cross_tenant_id_and_atomic_delete(stores):
    runs, conversations, engine = stores
    reports = ReportIndexStore(engine=engine)
    # 两个不同用户使用相同 run_id 发布报告，零主键冲突
    for owner in ("alice", "bob"):
        sid = f"public:{owner}:thread"
        begin(runs, run="shared-run-id", user_message=f"u-{owner}", assistant_message=f"a-{owner}", owner=owner)
        report = _publishable_report(owner, "shared-run-id", sid)
        done = runs.finish(
            "shared-run-id",
            {
                "type": "done",
                "response": "完整研报正文 [1]",
                "publishable": True,
                "answer_status": "answered",
                "report": report,
                "reviews": [{"review_id": "rev_1", "verdict": "pass"}],
                "report_revision": {"original": "初稿"},
            },
            user_id=owner,
        )
        assert done["persistence_status"] == "saved"
        assert done["report_index"] == {
            "indexed": True,
            "report_id": report["report_id"],
            "session_id": sid,
        }
        saved_report = reports.get_report_by_id(report_id=report["report_id"], user_id=owner)
        assert saved_report is not None and saved_report["synthesis_report"] == "完整研报正文 [1]"
        replay = reports.get_report_replay(session_id=sid, report_id=report["report_id"], user_id=owner)
        assert replay is not None and replay["report"]["report_id"] == report["report_id"]
        msg = conversations.get(sid, owner)["messages"][-1]
        assert msg["reviews"][0]["review_id"] == "rev_1"
        assert msg["report_revision"]["original"] == "初稿"

    # 原子删除 alice 会话：reports + report_citations + research_runs + thread 一起清理，不影响 bob
    assert conversations.delete("public:alice:thread", "alice") is True
    with engine.connect() as conn:
        alice_reports = conn.execute(text("SELECT count(*) FROM reports WHERE user_id='alice'")).scalar_one()
        alice_cites = conn.execute(text("SELECT count(*) FROM report_citations WHERE user_id='alice'")).scalar_one()
        bob_reports = conn.execute(text("SELECT count(*) FROM reports WHERE user_id='bob'")).scalar_one()
    assert alice_reports == 0 and alice_cites == 0 and bob_reports == 1


def test_report_index_failure_rolls_back_all_four_tables_and_expire_lease_converges(stores, monkeypatch):
    runs, conversations, engine = stores
    begin(runs, run="rollback-run", user_message="u-rb", assistant_message="a-rb", owner="alice")
    report = _publishable_report("alice", "rollback-run", "public:alice:thread")

    def boom(*_args, **_kwargs):
        raise ReportIndexStoreUnavailable("injected_index_failure")

    monkeypatch.setattr("backend.services.research_run_store.upsert_report_on_connection", boom)
    with pytest.raises(ReportIndexStoreUnavailable):
        runs.finish(
            "rollback-run",
            {"type": "done", "response": "正文", "publishable": True, "answer_status": "answered", "report": report},
            user_id="alice",
        )
    # 四表全部回滚：run 仍为 running（未误标 completed），reports/citations 为 0，assistant_message 仍为 loading
    with engine.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM reports WHERE report_id=:rid"), {"rid": report["report_id"]}).scalar_one() == 0
        assert conn.execute(text("SELECT count(*) FROM report_citations WHERE report_id=:rid"), {"rid": report["report_id"]}).scalar_one() == 0
    assert runs.get("rollback-run", user_id="alice")["status"] == "running"
    assert conversations.get("public:alice:thread", "alice")["messages"][-1]["isLoading"] is True

    # 调用 expire_lease 后立即收敛为 interrupted，无需等待 90s 租约
    assert runs.expire_lease("rollback-run", user_id="alice") is True
    converged = runs.get("rollback-run", user_id="alice")
    assert converged["status"] == "interrupted"
    assert conversations.get("public:alice:thread", "alice")["messages"][-1]["canRetry"] is True


def test_list_summaries_and_recent_run_ids_in_real_postgres(stores):
    runs, conversations, _engine = stores
    # 创建仅含 welcome 的会话，不应出现在 list_summaries 中
    conversations.upsert(
        "public:alice:welcome-only",
        {"messages": [{"id": "welcome", "role": "assistant", "content": "欢迎使用"}]},
        "alice",
    )
    # 创建两轮研究记录验证 recent_run_ids 倒序与 list_summaries 字段投影
    begin(runs, run="r-1", user_message="u-1", assistant_message="a-1", owner="alice", query="第一轮")
    finish(runs, run="r-1", answer="第一轮回答", owner="alice")
    begin(runs, run="r-2", user_message="u-2", assistant_message="a-2", owner="alice", query="第二轮")
    finish(runs, run="r-2", answer="第二轮回答", owner="alice")
    begin(runs, run="r-3", user_message="u-3", assistant_message="a-3", owner="alice", query="第三轮")

    recent = runs.recent_run_ids("public:alice:thread", "r-3", user_id="alice", limit=5)
    assert recent == ["r-2", "r-1"]
    assert runs.recent_run_ids("public:alice:thread", "r-3", user_id="bob", limit=5) == []

    summaries = conversations.list_summaries(user_id="alice")
    session_ids = [item["session_id"] for item in summaries]
    assert "public:alice:welcome-only" not in session_ids
    assert "public:alice:thread" in session_ids
    thread_summary = next(item for item in summaries if item["session_id"] == "public:alice:thread")
    assert thread_summary["message_count"] == 6
    assert thread_summary["run_status"] == "running"
