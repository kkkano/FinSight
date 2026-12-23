"""核心服务、Prediction worker 与必要调度器的生命周期。"""
from __future__ import annotations

import logging
import asyncio
import os
import sys
from contextlib import asynccontextmanager

from fastapi import FastAPI

from backend.api.security_gate import _env_bool, validate_runtime_auth_configuration
from backend.services.database import assert_core_schema_current
from backend.services.langfuse_tracer import flush_langfuse, shutdown_langfuse


logger = logging.getLogger(__name__)
_schedulers: list[object] = []


@asynccontextmanager
async def lifespan(_app: FastAPI):
    from backend.config.settings import validate_startup_settings
    validate_startup_settings()
    validate_runtime_auth_configuration()
    schema_status = assert_core_schema_current()
    if schema_status.configured:
        logger.info("[Database] Alembic revision current=%s", ",".join(schema_status.current))
    else:
        logger.info("[Database] development 模式未配置核心 PostgreSQL，跳过 revision 检查")

    from backend.services.startup_check import run_startup_checks

    run_startup_checks()

    try:
        from backend.agent_runtime.limits import LeaseLimiter

        cleared = LeaseLimiter().clear_leases()
        if cleared:
            logger.info("[Runtime] 启动时已清理 %d 条残留运行租约", cleared)
    except Exception as exc:
        logger.warning("[Runtime] 启动清理运行租约失败：%s", exc)

    # 检查独立推理 worker 的实际状态；API 进程不加载模型。
    try:
        from backend.api.app_factory import _is_production_runtime, warm_rag_readiness_probe

        if _is_production_runtime():
            if _env_bool("RAG_STARTUP_VERIFY", False):
                from backend.rag.readiness import verify_hosted_retrieval_startup
                await asyncio.to_thread(verify_hosted_retrieval_startup)
            await asyncio.to_thread(warm_rag_readiness_probe)
        else:
            logger.info("[RAG] non-production profile; skip model/database readiness warm-up")
    except Exception as exc:
        # The probe itself returns a stable failure result; this guard only
        # protects startup from an unexpected integration error.
        logger.exception("[RAG] readiness probe initialization failed: %s", exc)

    prediction_service = None
    if schema_status.configured and _env_bool("PREDICTION_GENERATION_ENABLED", True):
        from backend.services.prediction_service import get_prediction_service

        prediction_service = get_prediction_service()
        await prediction_service.start()
        logger.info("[Prediction] generation worker and recovery scan started")

    if schema_status.configured:
        from backend.services.scheduler_runner import start_interval_scheduler

        if _env_bool("MONITOR_REALTIME_ENABLED", True):
            from backend.services.monitor_engine import run_realtime_monitor_cycle

            scheduler = start_interval_scheduler(
                run_realtime_monitor_cycle,
                interval_minutes=1.0,
                enabled=True,
                job_id="monitor_realtime_tick",
                job_label="page-lease realtime monitor tick",
            )
            if scheduler:
                _schedulers.append(scheduler)

        if _env_bool("PREDICTION_OUTCOME_SCHEDULER_ENABLED", True):
            from backend.services.prediction_outcomes import run_prediction_outcome_cycle

            scheduler = start_interval_scheduler(
                run_prediction_outcome_cycle,
                interval_minutes=float(os.getenv("PREDICTION_OUTCOME_INTERVAL_MINUTES", "1440")),
                enabled=True,
                job_id="prediction_outcome_daily",
                job_label="deterministic prediction outcome evaluation",
            )
            if scheduler:
                _schedulers.append(scheduler)

    from backend.services.prediction_runner import enabled, run_prediction_cycle
    if enabled():
        from backend.services.scheduler_runner import start_interval_scheduler
        from backend.services.prediction_store import get_prediction_store
        get_prediction_store().recover_interrupted()
        scheduler = start_interval_scheduler(
            run_prediction_cycle, interval_minutes=5.0, enabled=True,
            job_id="us20_prediction_ledger", job_label="US20 prospective forecast collection and settlement",
        )
        if scheduler:
            _schedulers.append(scheduler)

    try:
        yield
    finally:
        if prediction_service is not None:
            try:
                await prediction_service.stop()
            except Exception as exc:
                logger.warning("[Prediction] shutdown error: %s", exc)

        for scheduler in _schedulers:
            try:
                scheduler.shutdown(wait=True)  # type: ignore[attr-defined]
            except Exception as exc:
                logger.warning("[Scheduler] shutdown error: %s", exc)
        _schedulers.clear()

        try:
            flush_langfuse()
            shutdown_langfuse()
        except Exception:
            logger.debug("[LangFuse] flush/shutdown error", exc_info=True)

        try:
            checkpoint = sys.modules.get("backend.common.checkpoint_store")
            cleanup = getattr(checkpoint, "areset_checkpointer_caches", None)
            if cleanup is not None:
                await cleanup()
        except Exception as exc:
            logger.warning("[Checkpoint] 关闭清理失败：%s", exc)


__all__ = ["lifespan"]
