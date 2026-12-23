r"""Phase 7 & Gate 2：12 条真实模型全链路验收脚本（显式开关 FINSIGHT_LIVE_MODEL_E2E=1 触发）。

接入真实的 FastAPI `/api/execute` SSE 聊天入口、真实的 `resume_from_run_id` 续研链路、
磁盘持久化 RunStore 与 `GET /api/execute/runs/{run_id}` 历史恢复入口，
按 12 条验收矩阵逐题严格校验预期产物与恢复一致性。

运行方式（PowerShell）:
  $env:FINSIGHT_LIVE_MODEL_E2E='1'
  .venv\Scripts\python.exe backend/tests/live_model_e2e_acceptance.py --queries 1,2,6,10,11,12
  # 或运行全部 12 条：
  .venv\Scripts\python.exe backend/tests/live_model_e2e_acceptance.py
"""
from __future__ import annotations

import argparse
import asyncio
from copy import deepcopy
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import time
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


TWELVE_QUERIES: list[dict[str, Any]] = [
    {"id": 1, "query": "QQQ 是什么？", "expect": "simple_direct", "desc": "简单问题直接回答，不强行画图或建计划"},
    {"id": 2, "query": "QQQ 最近反弹了，趋势怎么样？接下来有哪些事件值得关注？", "expect": "qqq_chart_events", "desc": "自主 TODO + 兜底取数 + 预热 MA20/50 + QQQ 图表 + 官方日程"},
    {"id": 3, "query": "英伟达和 AMD 今年谁表现更好？", "expect": "comparison_chart", "desc": "多曲线归一化收益率比较"},
    {"id": 4, "query": "苹果最近五年的收入结构有什么变化？", "expect": "financial_chart", "desc": "SEC 财报 + 堆叠柱状/构成图"},
    {"id": 5, "query": "纳指过去十年的最大回撤有多严重？", "expect": "drawdown_chart", "desc": "历史回撤分析与图表"},
    {"id": 6, "query": "为什么降息可能利好黄金？", "expect": "concept_svg", "desc": "自主生成宏观传导 render_svg"},
    {"id": 7, "query": "CUDA 的护城河是什么？", "expect": "concept_svg", "desc": "自主创作生态飞轮 render_svg"},
    {"id": 8, "query": "Transformer 是怎么工作的？", "expect": "concept_svg_no_finance", "desc": "跨领域技术架构 render_svg，不乱调金融工具"},
    {"id": 9, "query": "为什么飞机能够飞起来？", "expect": "concept_svg_no_finance", "desc": "自由路径与受力示意图 render_svg，不乱调金融工具"},
    {"id": 10, "query": "分析 QQQ 走势，并解释利率对它的影响", "expect": "mixed_chart_and_svg", "desc": "金融图表 + 自由 SVG + 文字混排"},
    {"id": 11, "query": "根据刚才的回答增加 MA50", "expect": "followup_ma50", "followup_of": 2, "desc": "经 resume_from_run_id 续研并输出含 MA50 的图表"},
    {"id": 12, "query": "__REPLAY_CHECK__", "expect": "snapshot_restore", "desc": "经真实落盘存储与 GET /api/execute/runs/{run_id} 恢复多图会话并校验不可变性"},
]

FINANCE_TOOL_PREFIXES = (
    "get_stock_", "get_sec_", "get_fred_", "get_company_", "get_technical_",
    "get_option_", "get_event_", "get_economic_", "get_earnings_", "get_financial",
    "get_market_", "get_performance_", "analyze_historical_",
)

ACCEPTANCE_USER_ID = "live-e2e-user"


class _DiskBackedRunStore:
    """实现 PostgresResearchRunStore 同等协议的磁盘持久化存储，支持真实续研与重启后恢复。"""

    def __init__(self, archive_dir: Path) -> None:
        self.archive_dir = archive_dir
        self.archive_dir.mkdir(parents=True, exist_ok=True)
        self.rows: dict[tuple[str, str], dict[str, Any]] = {}

    def _run_path(self, user_id: str, run_id: str) -> Path:
        safe_u = user_id.replace(":", "_")
        return self.archive_dir / f"{safe_u}__{run_id}.json"

    def _persist(self, user_id: str, run_id: str, row: dict[str, Any]) -> None:
        self._run_path(user_id, run_id).write_text(json.dumps(row, ensure_ascii=False, indent=2), encoding="utf-8")

    def get(self, run_id: str, *, user_id: str) -> dict[str, Any] | None:
        path = self._run_path(user_id, run_id)
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
        row = self.rows.get((user_id, run_id))
        return deepcopy(row) if row is not None else None

    def begin(
        self,
        *,
        user_id: str,
        run_id: str,
        session_id: str,
        query: str,
        fingerprint: str,
        user_message_id: str | None = None,
        assistant_message_id: str | None = None,
    ) -> tuple[dict[str, Any], bool]:
        existing = self.get(run_id, user_id=user_id)
        if existing is not None:
            return existing, False
        row = {
            "run_id": run_id,
            "user_id": user_id,
            "session_id": session_id,
            "query": query,
            "status": "running",
            "request_fingerprint": fingerprint,
            "user_message_id": user_message_id or f"u_{run_id}",
            "assistant_message_id": assistant_message_id or f"a_{run_id}",
            "final_payload": None,
        }
        self.rows[(user_id, run_id)] = row
        self._persist(user_id, run_id, row)
        return deepcopy(row), True

    def finish(self, run_id: str, event: dict[str, Any], *, user_id: str) -> dict[str, Any]:
        from backend.services.research_run_store import terminal_status

        row = self.rows.get((user_id, run_id)) or self.get(run_id, user_id=user_id)
        if row is None:
            raise KeyError(f"run_not_found:{run_id}")
        if row["status"] != "running" and row.get("final_payload"):
            return deepcopy(row["final_payload"])
        row["status"] = terminal_status(event)
        row["final_payload"] = {
            **deepcopy(event),
            "persistence_status": "saved",
            "run_status": row["status"],
            "conversation_version": 2,
            "user_message_id": row["user_message_id"],
            "assistant_message_id": row["assistant_message_id"],
            "assistant_message": {
                "id": row["assistant_message_id"],
                "role": "assistant",
                "content": event.get("response", ""),
                "blocks": deepcopy(event.get("blocks") or []),
                "artifacts": deepcopy(event.get("artifacts") or []),
            },
        }
        self.rows[(user_id, run_id)] = row
        self._persist(user_id, run_id, row)
        return deepcopy(row["final_payload"])

    def heartbeat(self, run_id: str, *, user_id: str) -> bool:
        row = self.rows.get((user_id, run_id)) or self.get(run_id, user_id=user_id)
        return bool(row and row.get("status") == "running")

    def save_checkpoint(self, *_args: Any, **_kwargs: Any) -> None:
        return None


def _evaluate_expectation(item: dict[str, Any], result: dict[str, Any]) -> tuple[bool, dict[str, bool], list[str]]:
    """按 12 题验收矩阵逐项严格判定，绝不因非空文本误判通过。"""
    expect = item["expect"]
    tools = [str(t.get("name") or "") for t in result.get("tools_called", [])]
    artifact_kinds = list(result.get("artifact_kinds") or [])
    artifacts = list(result.get("artifacts") or [])
    block_order = list(result.get("block_order") or [])
    response_text = str(result.get("response_full") or "")
    has_error = result.get("error") is not None

    checks: dict[str, bool] = {
        "no_runtime_error": not has_error,
        "non_empty_response": bool(response_text.strip()),
    }

    if expect == "simple_direct":
        checks["no_forced_artifacts"] = len(artifacts) == 0
        checks["no_forced_plan"] = "update_plan" not in tools
    elif expect == "qqq_chart_events":
        checks["has_chart_artifact"] = "chart" in artifact_kinds
        checks["used_market_or_event_tools"] = any(
            name in {"get_stock_historical_data", "get_technical_snapshot", "get_economic_events", "get_event_calendar"}
            for name in tools
        )
    elif expect == "comparison_chart":
        checks["has_chart_artifact"] = "chart" in artifact_kinds
        checks["queried_comparison_data"] = any(
            name in {"get_stock_historical_data", "get_performance_comparison", "get_stock_price"}
            for name in tools
        )
    elif expect == "financial_chart":
        checks["has_chart_or_table_artifact"] = ("chart" in artifact_kinds) or ("table" in artifact_kinds)
        checks["has_chart_artifact"] = "chart" in artifact_kinds
        checks["queried_financials"] = any("sec" in name or "financial" in name for name in tools)
    elif expect == "drawdown_chart":
        checks["has_chart_artifact"] = "chart" in artifact_kinds
        checks["queried_history_or_drawdown"] = any(
            name in {"get_stock_historical_data", "analyze_historical_drawdowns", "get_market_benchmark_history"}
            for name in tools
        )
    elif expect == "concept_svg":
        checks["has_svg_artifact"] = "svg" in artifact_kinds
    elif expect == "concept_svg_no_finance":
        checks["has_svg_artifact"] = "svg" in artifact_kinds
        checks["no_finance_tools"] = not any(name.startswith(FINANCE_TOOL_PREFIXES) for name in tools)
    elif expect == "mixed_chart_and_svg":
        checks["has_chart_artifact"] = "chart" in artifact_kinds
        checks["has_svg_artifact"] = "svg" in artifact_kinds
        checks["interleaved_blocks"] = (
            "artifact:chart" in block_order
            and "artifact:svg" in block_order
            and block_order.count("text") >= 2
        )
    elif expect == "followup_ma50":
        checks["used_resume_from_run_id"] = bool(result.get("resume_from_run_id"))
        checks["has_chart_artifact"] = "chart" in artifact_kinds
        has_ma50_series = any(
            a.get("kind") == "chart"
            and any(
                "ma50" in str(s.get("field") or "").lower() or "ma50" in str(s.get("name") or "").lower()
                for s in ((a.get("spec") or {}).get("series") or [])
            )
            for a in artifacts
        )
        checks["chart_contains_ma50"] = has_ma50_series

    failed = [name for name, passed in checks.items() if not passed]
    return len(failed) == 0, checks, failed


async def _run_via_execute_api(
    app,
    query_item: dict[str, Any],
    *,
    session_id: str,
    history: list[dict[str, str]] | None = None,
    resume_from_run_id: str | None = None,
) -> dict[str, Any]:
    import httpx

    for attempt in range(2):
        started = time.monotonic()
        run_id = f"live_q{query_item['id']}_{int(time.time())}_{attempt}"
        tools_called: list[dict[str, Any]] = []
        done_payload: dict[str, Any] = {}
        error_payload: dict[str, Any] | None = None

        request_body: dict[str, Any] = {
            "query": query_item["query"],
            "session_id": session_id,
            "run_id": run_id,
            "output_mode": "chat",
            "history": history or [],
        }
        if resume_from_run_id:
            request_body["resume_from_run_id"] = resume_from_run_id

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://acceptance.local", timeout=240.0) as client:
            async with client.stream("POST", "/api/execute", json=request_body) as response:
                if response.status_code != 200:
                    body_text = (await response.aread()).decode("utf-8", errors="replace")
                    error_payload = {"status_code": response.status_code, "body": body_text[:1000]}
                else:
                    async for line in response.aiter_lines():
                        if not line.startswith("data: "):
                            continue
                        raw_json = line[6:].strip()
                        if not raw_json:
                            continue
                        try:
                            event = json.loads(raw_json)
                        except json.JSONDecodeError:
                            continue
                        etype = event.get("runtime_type") or event.get("type")
                        payload = event.get("payload") if isinstance(event.get("payload"), dict) else event
                        if etype in {"tool.result", "tool.failed"}:
                            tools_called.append({
                                "name": payload.get("name"),
                                "status": payload.get("status"),
                                "ui_status": (payload.get("display") or {}).get("ui_status"),
                                "error_code": (payload.get("display") or {}).get("error", {}).get("code")
                                if isinstance((payload.get("display") or {}).get("error"), dict) else None,
                                "duration_ms": payload.get("duration_ms"),
                            })
                        elif etype == "done":
                            done_payload = event
                        elif etype == "error":
                            error_payload = event

        if (
            attempt == 0
            and isinstance(error_payload, dict)
            and error_payload.get("error_code") in {"model_connection_error", "model_timeout", "model_http_429"}
        ):
            print(f"  [Q{query_item['id']}] 遇到瞬时上游抖动 ({error_payload.get('error_code')})，自动重试 1 次...", flush=True)
            await asyncio.sleep(2.0)
            continue

        elapsed = round(time.monotonic() - started, 2)
        blocks = done_payload.get("blocks") or []
        artifacts = done_payload.get("artifacts") or []
        artifact_kinds = [a.get("kind") for a in artifacts if isinstance(a, dict)]
        block_order = [
            f"artifact:{(b.get('artifact') or {}).get('kind', '')}" if b.get("kind") == "artifact" else str(b.get("kind"))
            for b in blocks
            if isinstance(b, dict) and b.get("content_phase") != "progress" and b.get("kind") != "reasoning"
        ]
        response_text = str(done_payload.get("response") or "")
        result = {
            "id": query_item["id"],
            "run_id": run_id,
            "session_id": session_id,
            "resume_from_run_id": resume_from_run_id,
            "persistence_status": done_payload.get("persistence_status"),
            "query": query_item["query"],
            "expect": query_item["expect"],
            "elapsed_s": elapsed,
            "error": error_payload,
            "tools_called": tools_called,
            "artifact_kinds": artifact_kinds,
            "block_order": block_order,
            "response_preview": response_text[:360],
            "response_full": response_text,
            "response_len": len(response_text),
            "artifacts_count": len(artifacts),
            "blocks": blocks,
            "artifacts": artifacts,
        }
        ok, checks, failed = _evaluate_expectation(query_item, result)
        result["ok"] = ok
        result["checks"] = checks
        result["failure_reasons"] = failed
        return result

    raise RuntimeError("unreachable")


async def _verify_snapshot_restore(app, store: _DiskBackedRunStore, candidates: list[dict[str, Any]]) -> dict[str, Any]:
    """经真实 GET /api/execute/runs/{run_id} 端点从磁盘清除内存缓存后恢复非空多图会话，校验 100% 不可变。"""
    import httpx

    anchor = next(
        (c for c in candidates if c.get("id") == 10 and c.get("artifacts_count", 0) >= 2),
        next((c for c in candidates if c.get("artifacts_count", 0) >= 1 and len(c.get("blocks") or []) >= 2), None),
    )
    if anchor is None:
        return {
            "id": 12,
            "query": "历史研究记录恢复校验",
            "expect": "snapshot_restore",
            "elapsed_s": 0.0,
            "ok": False,
            "checks": {"has_persisted_artifact_anchor": False},
            "failure_reasons": ["no_non_empty_artifact_run_available_to_restore"],
            "block_count": 0,
            "artifact_count": 0,
        }

    # 清空内存行缓存，强制从磁盘 JSON 重新加载，模拟服务重启/新标签页恢复。
    store.rows.clear()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://acceptance.local", timeout=30.0) as client:
        resp = await client.get(f"/api/execute/runs/{anchor['run_id']}")

    restored_body = resp.json() if resp.status_code == 200 else {}
    restored_result = restored_body.get("result") or {}
    restored_blocks = restored_result.get("blocks") or []
    restored_artifacts = restored_result.get("artifacts") or []

    checks = {
        "http_200_from_runs_api": resp.status_code == 200,
        "status_completed": restored_body.get("status") == "completed",
        "non_empty_blocks": len(restored_blocks) >= 2,
        "non_empty_artifacts": len(restored_artifacts) >= 1,
        "blocks_identical": restored_blocks == anchor["blocks"],
        "artifacts_identical": restored_artifacts == anchor["artifacts"],
        "block_order_preserved": [b.get("id") for b in restored_blocks] == [b.get("id") for b in anchor["blocks"]],
    }
    failed = [name for name, passed in checks.items() if not passed]
    return {
        "id": 12,
        "query": "历史研究记录恢复校验",
        "expect": "snapshot_restore",
        "restored_from_run_id": anchor["run_id"],
        "restored_from_query_id": anchor["id"],
        "elapsed_s": 0.0,
        "ok": len(failed) == 0,
        "checks": checks,
        "failure_reasons": failed,
        "block_count": len(restored_blocks),
        "artifact_count": len(restored_artifacts),
        "artifact_kinds": [a.get("kind") for a in restored_artifacts if isinstance(a, dict)],
    }


def _build_acceptance_app(store: _DiskBackedRunStore):
    from fastapi import FastAPI, Request
    from backend.api import execution_router
    from backend.api.execution_router import ExecutionRouterDeps, create_execution_router

    execution_router.get_research_run_store = lambda: store  # type: ignore[assignment]
    execution_router._enforce_user_quota = lambda _req: ACCEPTANCE_USER_ID  # type: ignore[assignment]

    app = FastAPI()

    @app.middleware("http")
    async def _attach_acceptance_user(request: Request, call_next):
        request.state.user_id = ACCEPTANCE_USER_ID
        return await call_next(request)

    deps = ExecutionRouterDeps(
        resolve_thread_id=lambda sid: sid or f"public:{ACCEPTANCE_USER_ID}:default",
        update_session_context=lambda *a, **k: None,
    )
    app.include_router(create_execution_router(deps))
    return app


async def main() -> int:
    if os.getenv("FINSIGHT_LIVE_MODEL_E2E") != "1":
        print("跳过真实模型验收：请显式设置 FINSIGHT_LIVE_MODEL_E2E=1 后运行。")
        return 0

    from dotenv import load_dotenv
    load_dotenv(REPO_ROOT / ".env")
    # 若未显式配置 FINSIGHT_AGENT_* 且环境提供标准 STEP_API_KEY，则使用标准 v1 端点执行验收。
    if not os.getenv("FINSIGHT_AGENT_API_KEY") and os.getenv("STEP_API_KEY"):
        os.environ["FINSIGHT_AGENT_API_KEY"] = os.environ["STEP_API_KEY"]
        os.environ.setdefault("FINSIGHT_AGENT_API_BASE", "https://api.stepfun.com/v1")
        os.environ.setdefault("FINSIGHT_AGENT_MODEL", os.getenv("STEP_MODEL", "step-3.7-flash"))
        from backend.config.settings import clear_settings_caches
        clear_settings_caches()

    parser = argparse.ArgumentParser(description="FinSight 12 条真实模型全链路验收")
    parser.add_argument("--queries", type=str, default="", help="逗号分隔题号（如 1,2,6,10,11,12），留空跑全部 12 题")
    parser.add_argument("--out", type=str, default=str(REPO_ROOT / "tmp/live_model_e2e_report.json"))
    args = parser.parse_args()

    selected_ids = {int(x.strip()) for x in args.queries.split(",") if x.strip()} if args.queries else {item["id"] for item in TWELVE_QUERIES}
    results: dict[int, dict[str, Any]] = {}
    session_base = f"live-e2e-{int(time.time())}"
    store = _DiskBackedRunStore(REPO_ROOT / "tmp" / "live_e2e_store" / session_base)
    app = _build_acceptance_app(store)

    for item in TWELVE_QUERIES:
        qid = item["id"]
        if qid not in selected_ids:
            continue
        if qid == 12:
            candidates = [results[k] for k in (10, 11, 2, 3, 4, 5, 6, 7, 8, 9) if k in results]
            results[12] = await _verify_snapshot_restore(app, store, candidates)
            print(
                f"[Q12] snapshot_restore ok={results[12]['ok']} from=Q{results[12].get('restored_from_query_id')} "
                f"blocks={results[12]['block_count']} artifacts={results[12]['artifact_count']} "
                f"failed={results[12]['failure_reasons']}",
                flush=True,
            )
            continue

        history: list[dict[str, str]] = []
        session_id = f"public:{ACCEPTANCE_USER_ID}:{session_base}-q{qid}"
        resume_from_run_id: str | None = None
        if item.get("followup_of") and item["followup_of"] in results:
            prev = results[item["followup_of"]]
            session_id = prev["session_id"]
            resume_from_run_id = prev["run_id"]
            history = [
                {"role": "user", "content": prev["query"]},
                {"role": "assistant", "content": prev.get("response_full") or prev.get("response_preview", "")},
            ]

        print(f"[Q{qid}] 运行中 (/api/execute): {item['query']} ...", flush=True)
        res = await _run_via_execute_api(
            app,
            item,
            session_id=session_id,
            history=history,
            resume_from_run_id=resume_from_run_id,
        )
        results[qid] = res
        print(
            f"[Q{qid}] ok={res['ok']} elapsed={res['elapsed_s']}s tools={[t['name'] for t in res['tools_called']]} "
            f"artifacts={res['artifact_kinds']} order={res['block_order']} failed={res['failure_reasons']}",
            flush=True,
        )

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    summary = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "model": os.getenv("FINSIGHT_AGENT_MODEL", ""),
        "api_base": os.getenv("FINSIGHT_AGENT_API_BASE", ""),
        "total": len(results),
        "passed": sum(1 for item in results.values() if item.get("ok")),
        "results": [
            {k: v for k, v in item.items() if k not in {"blocks", "artifacts", "response_full"}}
            for _, item in sorted(results.items())
        ],
    }
    out_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"验收报告已写入: {out_path} ({summary['passed']}/{summary['total']} passed)")
    return 0 if summary["passed"] == summary["total"] else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
