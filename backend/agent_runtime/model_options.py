"""研究模型选项的请求级适配；冻结预测的默认模型与实现保持不变。"""
from __future__ import annotations

import asyncio
import base64
import binascii
from datetime import datetime, timezone
import json
import threading
import time
from dataclasses import replace

from starlette.requests import Request
from starlette.responses import JSONResponse
from fastapi import HTTPException

from backend.config.settings import runtime_settings
from backend.services import model_selection as legacy
from .config import configured_model, model_budgets, qwen_research_model, stepfun_research_model

STEP_API_MODEL_ID = "stepfun-api:step-5-preview"
QWEN_API_MODEL_ID = "qwen-api:qwen3.8-flash"
_RESEARCH_EFFORT = "finsight.research_effort"


def is_model_generation_path(path: str) -> bool:
    clean = path.split("?", 1)[0].rstrip("/")
    if legacy.is_model_generation_path(clean):
        return True
    return clean.startswith("/api/conversations/") and clean.endswith("/compact")


def resolve_model_icon_url(model: str, base_url: str = "") -> str | None:
    """按模型家族或官方域名返回真实静态品牌图标，不编造未知模型图标。"""
    name = (model or "").strip().lower()
    host = (base_url or "").strip().lower()
    if name.startswith("step-") or name.startswith("stepfun") or "stepfun.com" in host:
        return "/model-icons/stepfun.png"
    if (
        name.startswith(("gpt-", "chatgpt", "o1", "o3", "o4"))
        or "openai" in name
        or "api.openai.com" in host
    ):
        return "/model-icons/openai.svg"
    if name.startswith("claude") or "anthropic" in name or "anthropic.com" in host:
        return "/model-icons/anthropic.svg"
    if name.startswith("gemini") or "generativelanguage.googleapis.com" in host:
        return "/model-icons/gemini.svg"
    if name.startswith("qwen") or "dashscope" in host or "alibabacloud" in host:
        return "/model-icons/qwen.svg"
    if name.startswith("deepseek") or "deepseek.com" in host:
        return "/model-icons/deepseek.svg"
    if name.startswith("grok") or "api.x.ai" in host:
        return "/model-icons/xai.svg"
    return None
_DEEPSEEK_FLASH = (
    ("low", "high", "max"), "high",
    "https://api-docs.deepseek.com/guides/thinking_mode",
)
_OFFICIAL_EFFORTS = {
    "gpt-6.1-terra": (("none", "low", "medium", "high", "xhigh", "max"), "medium",
                     "https://developers.openai.com/api/docs/models/gpt-6.1-terra"),
    "qwen3.8-flash": (("none", "low", "medium", "xhigh"), "xhigh",
                     "https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions"),
    "deepseek-flash": _DEEPSEEK_FLASH,
    "deepseek-v4.1-flash-1017": _DEEPSEEK_FLASH,
    "deepseek-v4-flash": _DEEPSEEK_FLASH,
}
_CANONICAL_EFFORT_ORDER = ("none", "minimal", "low", "medium", "high", "xhigh", "max")
_EFFORT_OBS_TTL_SECONDS = 6 * 3600
_MAX_EFFORT_OBS = 256
_EFFORT_OBS_LOCK = threading.Lock()
_EFFORT_OBSERVATIONS: dict[tuple[str, str, str], dict] = {}


def clear_effort_observations() -> None:
    with _EFFORT_OBS_LOCK:
        _EFFORT_OBSERVATIONS.clear()


def record_effort_observation(
    model: str,
    base_url: str,
    effort: str | None,
    *,
    supported: bool,
    reason: str | None = None,
) -> None:
    """按 (model, base_url, effort) 独立记录与过期，杜绝跨端点污染及单档刷新延长其他档位失效记录。"""
    model_name = (model or "").strip()
    base = (base_url or "").strip().rstrip("/")
    effort_name = (effort or "").strip()
    if not model_name or not base or not effort_name:
        return
    key = (model_name, base, effort_name)
    now_mono = time.monotonic()
    now_iso = datetime.now(timezone.utc).isoformat()
    with _EFFORT_OBS_LOCK:
        expired = [k for k, v in _EFFORT_OBSERVATIONS.items() if now_mono - v["monotonic"] > _EFFORT_OBS_TTL_SECONDS]
        for k in expired:
            _EFFORT_OBSERVATIONS.pop(k, None)
        if key not in _EFFORT_OBSERVATIONS and len(_EFFORT_OBSERVATIONS) >= _MAX_EFFORT_OBS:
            oldest = min(_EFFORT_OBSERVATIONS, key=lambda item: _EFFORT_OBSERVATIONS[item]["monotonic"])
            _EFFORT_OBSERVATIONS.pop(oldest, None)
        _EFFORT_OBSERVATIONS[key] = {
            "supported": bool(supported),
            "monotonic": now_mono,
            "verified_at": now_iso,
            **({"reason": reason} if reason else {}),
        }


def _active_effort_observation(model: str, base_url: str) -> dict | None:
    model_name = (model or "").strip()
    base = (base_url or "").strip().rstrip("/")
    if not model_name or not base:
        return None
    now_mono = time.monotonic()
    with _EFFORT_OBS_LOCK:
        verified: dict[str, dict] = {}
        rejected: dict[str, dict] = {}
        verified_at: str | None = None
        for (m, b, eff), item in _EFFORT_OBSERVATIONS.items():
            if m != model_name or b != base:
                continue
            if now_mono - item["monotonic"] > _EFFORT_OBS_TTL_SECONDS:
                continue
            meta = {"verified_at": item["verified_at"]}
            if item.get("reason"):
                meta["reason"] = item["reason"]
            if item["supported"]:
                verified[eff] = meta
            else:
                rejected[eff] = meta
            if verified_at is None or item["verified_at"] > verified_at:
                verified_at = item["verified_at"]
        if not verified and not rejected:
            return None
        return {
            "verified": verified,
            "rejected": rejected,
            "verified_at": verified_at,
        }


def _model_budgets(model: str, base_url: str = "") -> tuple[int, int, bool]:
    configured = configured_model()
    if configured and model == configured.model and (not base_url or base_url.rstrip("/") == configured.base_url.rstrip("/")):
        return configured.context_window, configured.max_output, True
    from .config import MODEL_LIMITS, model_budgets
    window, max_output = model_budgets(model)
    return window, max_output, model in MODEL_LIMITS


def model_capabilities(model: str, base_url: str = "") -> dict:
    model = model.strip()
    capabilities = dict(legacy.model_capabilities(model, base_url))
    if not capabilities.get("icon_url"):
        capabilities["icon_url"] = resolve_model_icon_url(model, base_url)
    capabilities.setdefault("capability_source", "default_fallback")
    if model == legacy.STEP_MODEL:
        if base_url.rstrip("/") in {"", "https://api.stepfun.com/v1"}:
            capabilities["vision"] = True
        capabilities["capability_source"] = "official_verified"
    elif model in _OFFICIAL_EFFORTS:
        options, default, url = _OFFICIAL_EFFORTS[model]
        capabilities.update(
            effort_options=list(options),
            default_effort=default,
            docs_url=url,
            capability_source="official_verified",
        )
    else:
        configured_efforts = list(dict.fromkeys(runtime_settings().model_efforts.get(model, ())))
        capabilities["effort_options"] = configured_efforts
        if configured_efforts:
            capabilities["capability_source"] = "runtime_config"
    window, max_output, known_budget = _model_budgets(model, base_url)
    capabilities["context_window"] = window
    capabilities["max_output"] = max_output
    capabilities.setdefault("model_id", model)
    capabilities.setdefault("capability_verified_at", None)
    if known_budget and capabilities.get("capability_source") == "default_fallback":
        capabilities["capability_source"] = "runtime_config"
    base_source = capabilities.get("capability_source") or "default_fallback"
    obs = _active_effort_observation(model, base_url)
    effort_statuses: dict[str, dict] = {
        opt: {"status": "configured", "source": base_source}
        for opt in capabilities.get("effort_options", [])
    }
    if obs is not None:
        base_options = list(capabilities.get("effort_options", []))
        options = [opt for opt in base_options if opt not in obs["rejected"]]
        for canonical in _CANONICAL_EFFORT_ORDER:
            if canonical in obs["verified"] and canonical not in options:
                options.append(canonical)
        for extra in sorted(obs["verified"]):
            if extra not in options:
                options.append(extra)
        for eff, meta in obs["rejected"].items():
            effort_statuses[eff] = {"status": "rejected", "source": "runtime_verified", **meta}
        for eff, meta in obs["verified"].items():
            effort_statuses[eff] = {"status": "verified", "source": "runtime_verified", **meta}
        capabilities["effort_options"] = options
        default_eff = capabilities.get("default_effort")
        if default_eff in obs["rejected"] or (default_eff is not None and default_eff not in options):
            capabilities["default_effort"] = options[0] if options else None
        all_verified = (
            (bool(options) and all(opt in obs["verified"] for opt in options))
            or (not options and bool(obs["rejected"]) and all(opt in obs["rejected"] for opt in base_options))
        )
        capabilities["capability_source"] = "runtime_verified" if all_verified else "partial_runtime_verified"
        capabilities["capability_verified_at"] = obs["verified_at"]
    elif not effort_statuses:
        effort_statuses = {}
    capabilities["effort_statuses"] = effort_statuses
    return capabilities


def system_models() -> list[dict]:
    disabled = legacy._disabled_model_ids()
    models = legacy.system_models()
    configured_default = configured_model()
    for item in models:
        item_base = ""
        if item.get("id") == legacy.STEP_MODEL_ID:
            item_base = legacy.STEP_BASE_URL
        elif item.get("id") == legacy.SERVER_DEFAULT_MODEL_ID:
            if configured_default and configured_default.model == item.get("model"):
                item_base = configured_default.base_url
            else:
                try:
                    item_base = legacy.resolve_default_model().base_url
                except RuntimeError:
                    item_base = ""
        capabilities = model_capabilities(item["model"], item_base)
        for key in ("icon_url", "effort_options", "effort_statuses", "default_effort", "docs_url", "context_window", "max_output", "capability_source", "capability_verified_at"):
            if key in capabilities:
                item[key] = capabilities[key]
        item["model_id"] = item["id"]
    configured = stepfun_research_model()
    if configured is not None:
        models.append({**model_capabilities(configured.model, configured.base_url),
                       "id": STEP_API_MODEL_ID, "model_id": STEP_API_MODEL_ID, "model": configured.model,
                       "label": "Step 5 Preview（按量）", "available": STEP_API_MODEL_ID not in disabled})
    configured = qwen_research_model()
    if configured is not None:
        models.append({**model_capabilities(configured.model, configured.base_url),
                       "id": QWEN_API_MODEL_ID, "model_id": QWEN_API_MODEL_ID, "model": configured.model,
                       "label": "qwen3.8-flash", "available": QWEN_API_MODEL_ID not in disabled})
    return models


def _research_model(payload):
    if not isinstance(payload, dict) or payload.get("source") != "system":
        return None
    if payload.get("model_id") == STEP_API_MODEL_ID:
        return stepfun_research_model()
    if payload.get("model_id") == QWEN_API_MODEL_ID:
        return qwen_research_model()
    return None


def _with_effort(selected: legacy.SelectedModel, effort) -> legacy.SelectedModel:
    caps = model_capabilities(selected.model, selected.base_url)
    if effort in (None, ""):
        effort = caps["default_effort"]
    if effort is not None and (not isinstance(effort, str) or effort not in caps["effort_options"]):
        raise legacy.ModelSelectionError("该模型不支持所选 effort，请使用供应商默认设置")
    return replace(selected, effort=effort)


async def resolve_selection(payload) -> legacy.SelectedModel:
    configured = _research_model(payload)
    if configured is None:
        if not isinstance(payload, dict):
            return await legacy.resolve_selection(payload)
        base = {key: value for key, value in payload.items() if key != "effort"}
        selected = await legacy.resolve_selection(base)
    else:
        if payload.get("model_id") in legacy._disabled_model_ids():
            raise legacy.ModelSelectionError("此系统模型暂时不可用，请切换到默认模型或使用自定义接入")
        if set(payload) - {"source", "model_id", "effort"}:
            raise legacy.ModelSelectionError("系统模型不接受自定义地址或密钥")
        selected = legacy.SelectedModel("system", configured.model, configured.base_url, configured.api_key,
                                        configured.endpoint_name)
    return _with_effort(selected, payload.get("effort"))


class ResearchModelSelectionMiddleware:
    """在共享模型边界完成认证和地址校验后应用研究档位。"""

    def __init__(self, app, authenticate=None):
        self.app, self.authenticate = app, authenticate
        self.fallback = legacy.ModelSelectionMiddleware(self._apply_effort, authenticate=authenticate)

    async def _apply_effort(self, scope, receive, send):
        if _RESEARCH_EFFORT not in scope:
            return await self.app(scope, receive, send)
        try:
            selected = _with_effort(legacy.current_model(), scope[_RESEARCH_EFFORT])
        except legacy.ModelSelectionError as exc:
            return await JSONResponse({"detail": str(exc)}, status_code=400)(scope, receive, send)
        with legacy.model_selection_scope(selected):
            return await self.app(scope, receive, send)

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        if scope["type"] != "http" or scope.get("method") == "OPTIONS" or not is_model_generation_path(path):
            return await self.fallback(scope, receive, send)
        encoded = next((value for name, value in scope.get("headers", [])
                        if name.lower() == legacy.MODEL_HEADER), None)
        is_legacy_path = legacy.is_model_generation_path(path)
        if encoded is None:
            if is_legacy_path:
                return await self.fallback(scope, receive, send)
            try:
                selected = legacy.resolve_default_model()
            except RuntimeError:
                selected = None
            with legacy.model_selection_scope(selected):
                async with legacy.model_client_scope():
                    return await self.app(scope, receive, send)
        if len(encoded) > 16384:
            return await JSONResponse({"detail": "模型配置过长"}, status_code=400)(scope, receive, send)
        try:
            payload = json.loads(base64.b64decode(encoded, validate=True).decode("utf-8"))
        except (ValueError, TypeError, binascii.Error, UnicodeError):
            if is_legacy_path:
                return await self.fallback(scope, receive, send)
            return await JSONResponse({"detail": "模型配置无法解析"}, status_code=400)(scope, receive, send)
        if is_legacy_path and _research_model(payload) is None:
            if not isinstance(payload, dict) or "effort" not in payload:
                return await self.fallback(scope, receive, send)
            # 共享边界负责鉴权、内网地址校验和超时。仅在它验证后处理档位。
            effort = payload.pop("effort")
            base = base64.b64encode(json.dumps(payload).encode("utf-8"))
            headers = [(name, base if name.lower() == legacy.MODEL_HEADER else value)
                       for name, value in scope["headers"]]
            return await self.fallback({**scope, "headers": headers, _RESEARCH_EFFORT: effort}, receive, send)
        try:
            await legacy.require_model_user(Request(scope, receive), self.authenticate)
            if isinstance(payload, dict) and payload.get("source") == "custom" and payload.get("context_acknowledged") is not True:
                raise legacy.ModelSelectionError("请先确认允许将研究上下文发送到自定义服务")
            selected = await asyncio.wait_for(resolve_selection(payload), timeout=10)
        except asyncio.TimeoutError:
            return await JSONResponse({"detail": "模型地址验证超时"}, status_code=400)(scope, receive, send)
        except HTTPException as exc:
            return await JSONResponse({"detail": exc.detail}, status_code=exc.status_code)(scope, receive, send)
        except (ValueError, TypeError, legacy.ModelSelectionError) as exc:
            message = str(exc) if isinstance(exc, legacy.ModelSelectionError) else "模型配置无法解析"
            return await JSONResponse({"detail": message}, status_code=400)(scope, receive, send)
        with legacy.model_selection_scope(selected):
            async with legacy.model_client_scope():
                await self.app(scope, receive, send)
