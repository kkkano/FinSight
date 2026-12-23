"""研究模型选项的请求级适配；冻结预测的默认模型与实现保持不变。"""
from __future__ import annotations

import base64
import binascii
import json
from dataclasses import replace

from starlette.requests import Request
from starlette.responses import JSONResponse
from fastapi import HTTPException

from backend.config.settings import runtime_settings
from backend.services import model_selection as legacy
from .config import qwen_research_model, stepfun_research_model

STEP_API_MODEL_ID = "stepfun-api:step-5-preview"
QWEN_API_MODEL_ID = "qwen-api:qwen3.8-flash"
_RESEARCH_EFFORT = "finsight.research_effort"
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


def model_capabilities(model: str, base_url: str = "") -> dict:
    model = model.strip()
    capabilities = legacy.model_capabilities(model, base_url)
    if model == legacy.STEP_MODEL:
        if base_url.rstrip("/") in {"", "https://api.stepfun.com/v1"}:
            capabilities["vision"] = True
    elif model in _OFFICIAL_EFFORTS:
        options, default, url = _OFFICIAL_EFFORTS[model]
        capabilities.update(effort_options=list(options), default_effort=default, docs_url=url)
    else:
        capabilities["effort_options"] = list(dict.fromkeys(runtime_settings().model_efforts.get(model, ())))
    return capabilities


def system_models() -> list[dict]:
    disabled = legacy._disabled_model_ids()
    models = legacy.system_models()
    for item in models:
        capabilities = model_capabilities(item["model"])
        item.update({key: capabilities[key] for key in ("effort_options", "default_effort", "docs_url")})
    configured = stepfun_research_model()
    if configured is not None:
        models.append({"id": STEP_API_MODEL_ID, "model": configured.model,
                       **model_capabilities(configured.model, configured.base_url),
                       "label": "Step 5 Preview（按量）", "available": STEP_API_MODEL_ID not in disabled})
    configured = qwen_research_model()
    if configured is not None:
        models.append({"id": QWEN_API_MODEL_ID, "model": configured.model,
                       **model_capabilities(configured.model, configured.base_url),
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
        if (scope["type"] != "http" or scope.get("method") == "OPTIONS"
                or not legacy.is_model_generation_path(scope.get("path", ""))):
            return await self.fallback(scope, receive, send)
        encoded = next((value for name, value in scope.get("headers", [])
                        if name.lower() == legacy.MODEL_HEADER), None)
        if encoded is None or len(encoded) > 16384:
            return await self.fallback(scope, receive, send)
        try:
            payload = json.loads(base64.b64decode(encoded, validate=True).decode("utf-8"))
        except (ValueError, TypeError, binascii.Error, UnicodeError):
            return await self.fallback(scope, receive, send)
        if _research_model(payload) is None:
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
            selected = await resolve_selection(payload)
        except HTTPException as exc:
            return await JSONResponse({"detail": exc.detail}, status_code=exc.status_code)(scope, receive, send)
        except legacy.ModelSelectionError as exc:
            return await JSONResponse({"detail": str(exc)}, status_code=400)(scope, receive, send)
        with legacy.model_selection_scope(selected):
            async with legacy.model_client_scope():
                await self.app(scope, receive, send)
