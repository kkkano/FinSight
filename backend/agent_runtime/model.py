"""原生工具调用和真实 SSE；对外输出后绝不透明拼接另一端点。"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import time
from typing import AsyncIterator

import httpx

from .config import ModelConfig
from .context import tokens


class ModelProtocolError(RuntimeError):
    def __init__(self, code: str, *, status: int | None = None):
        super().__init__(code)
        self.code = code
        self.status = status


VALID_FINISH_REASONS = frozenset({"stop", "tool_calls", "length", "function_call"})


def is_valid_finish_reason(reason: object) -> bool:
    """统一模型终态白名单：仅允许完整协议终态，拒绝空串、error、content_filter 等异常终态。"""
    return isinstance(reason, str) and reason in VALID_FINISH_REASONS


_is_valid_effort_finish = is_valid_finish_reason


def record_finish_reasons(
    choice_finishes: dict[int, str],
    choices: object,
) -> tuple[bool, bool]:
    """按 choice 记录终态；仅接受单候选 index=0，出现多候选、非整型编号、非法或矛盾终态时标记 invalid。"""
    saw_valid = False
    saw_invalid = False
    if not isinstance(choices, list):
        return saw_valid, saw_invalid
    if len(choices) > 1:
        return False, True
    for choice in choices:
        if not isinstance(choice, dict):
            continue
        idx = choice.get("index", 0)
        if type(idx) is not int or idx != 0:
            return False, True
        delta = choice.get("delta") or {}
        if (
            idx in choice_finishes
            and isinstance(delta, dict)
            and any(delta.get(key) for key in ("content", "reasoning_content", "tool_calls"))
        ):
            saw_invalid = True
        reason = choice.get("finish_reason")
        if reason is None:
            continue
        if not is_valid_finish_reason(reason):
            saw_invalid = True
            choice_finishes[idx] = reason if isinstance(reason, str) else ""
            continue
        prev = choice_finishes.get(idx)
        if prev is not None and prev != reason:
            saw_invalid = True
        else:
            choice_finishes[idx] = reason
            saw_valid = True
    return saw_valid, saw_invalid


def _resolved_finish_reason(choice_finishes: dict[int, str]) -> str | None:
    if not choice_finishes:
        return None
    if 0 in choice_finishes:
        return choice_finishes[0]
    return next(iter(choice_finishes.values()))


def _accumulate_finish_state(choices: object) -> tuple[bool, bool, str | None]:
    choice_finishes: dict[int, str] = {}
    saw_valid, saw_invalid = record_finish_reasons(choice_finishes, choices)
    return saw_valid, saw_invalid, _resolved_finish_reason(choice_finishes)


def _accumulate_tool_calls(calls: dict[int, dict], choices: object) -> None:
    if not isinstance(choices, list):
        return
    for choice in choices:
        if not isinstance(choice, dict):
            continue
        delta = choice.get("delta")
        if not isinstance(delta, dict):
            continue
        for call in delta.get("tool_calls") or []:
            if not isinstance(call, dict):
                continue
            item = calls.setdefault(
                call.get("index", 0),
                {"id": "", "type": "function", "function": {"name": "", "arguments": ""}},
            )
            if call.get("id"):
                item["id"] = str(call["id"])
            function = call.get("function") or {}
            if isinstance(function, dict):
                item["function"]["name"] += function.get("name") or ""
                item["function"]["arguments"] += function.get("arguments") or ""


def has_complete_tool_calls(calls: object) -> bool:
    """校验工具调用集合非空，且每项具备唯一有效 id、函数名与完整 JSON 对象参数。"""
    items = list(calls.values()) if isinstance(calls, dict) else (list(calls) if isinstance(calls, list) else [])
    if not items:
        return False
    seen_ids: set[str] = set()
    for call in items:
        if not isinstance(call, dict):
            return False
        call_id = str(call.get("id") or "").strip()
        fn = call.get("function") if isinstance(call.get("function"), dict) else {}
        name = str(fn.get("name") or "").strip()
        raw_args = fn.get("arguments")
        if not call_id or call_id in seen_ids or not name or not isinstance(raw_args, str):
            return False
        seen_ids.add(call_id)
        try:
            parsed = json.loads(raw_args)
        except ValueError:
            return False
        if not isinstance(parsed, dict):
            return False
    return True


def validate_stream_completion(finish: object, calls: object, *, invalid_finish: bool = False) -> None:
    """统一终态语义校验：拒绝空/非法/矛盾终态、不完整工具调用、无调用的 tool_calls/function_call 以及 length 截断的工具请求。"""
    if invalid_finish or not is_valid_finish_reason(finish):
        raise ModelProtocolError("model_incomplete_response")
    has_calls = bool(calls)
    if has_calls and not has_complete_tool_calls(calls):
        raise ModelProtocolError("model_incomplete_response")
    if finish in {"tool_calls", "function_call"} and not has_calls:
        raise ModelProtocolError("model_incomplete_response")
    if finish == "length" and has_calls:
        raise ModelProtocolError("model_incomplete_response")


def _stream_completion_ok(
    saw_finish_reason: bool,
    saw_invalid_finish: bool,
    last_finish: str | None,
    calls: dict[int, dict],
) -> bool:
    if not saw_finish_reason or saw_invalid_finish or not is_valid_finish_reason(last_finish):
        return False
    try:
        validate_stream_completion(last_finish, calls, invalid_finish=saw_invalid_finish)
        return True
    except ModelProtocolError:
        return False


DEFAULT_MODEL_TIMEOUT_SECONDS = 300.0


def _model_timeout_seconds() -> float:
    try:
        return max(1.0, float(os.getenv("FINSIGHT_AGENT_MODEL_TIMEOUT_SECONDS", str(DEFAULT_MODEL_TIMEOUT_SECONDS))))
    except ValueError:
        return DEFAULT_MODEL_TIMEOUT_SECONDS


async def _iter_lines_idle(response: httpx.Response, idle_timeout: float) -> AsyncIterator[str]:
    """按流间空闲超时逐行读取 SSE；持续吐字时不被总墙钟硬切，由上层 run_context 控制总截止时间。"""
    iterator = response.aiter_lines().__aiter__()
    wait_seconds = max(0.1, float(idle_timeout))
    while True:
        try:
            async with asyncio.timeout(wait_seconds):
                line = await anext(iterator)
        except StopAsyncIteration:
            return
        yield line


class ModelTransport:
    def __init__(self, config: ModelConfig, *, client: httpx.AsyncClient | None = None):
        self.config = config
        self.client = client
        self.last_provider_error: dict | None = None

    async def stream(self, messages: list[dict], tools: list[dict], *,
                     max_tokens: int | None = None, tool_choice=None,
                     timeout: float = DEFAULT_MODEL_TIMEOUT_SECONDS) -> AsyncIterator[dict]:
        payload = {"model": self.config.model, "messages": messages, "stream": True,
                   "max_tokens": max_tokens or self.config.max_output,
                   "stream_options": {"include_usage": True}}
        if self.config.effort:
            payload["reasoning_effort"] = self.config.effort
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = tool_choice or "auto"
        elif tool_choice is not None:
            payload["tool_choice"] = tool_choice
        client = self.client or httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=min(15, timeout)),
                                                 follow_redirects=False)
        try:
            deadline = time.monotonic() + timeout
            effort_recorded = False
            for attempt in range(3):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ModelProtocolError("model_timeout")
                retry_after = None
                stream_cm = client.stream(
                    "POST",
                    self.config.base_url.rstrip("/") + "/chat/completions",
                    headers={"Authorization": "Bearer " + self.config.api_key},
                    json=payload,
                    timeout=httpx.Timeout(remaining, connect=min(15, remaining)),
                )
                async with asyncio.timeout(remaining):
                    response = await stream_cm.__aenter__()
                try:
                    if response.status_code == 429 and attempt < 2:
                        from .diagnostics import clean_text
                        try:
                            async with asyncio.timeout(max(0.1, deadline - time.monotonic())):
                                await response.aread()
                            error = response.json().get("error", {})
                            self.last_provider_error = {"status": 429, "code": clean_text(str(error.get("code") or ""), 80),
                                "message": clean_text(str(error.get("message") or ""), 300).replace(self.config.api_key, "[hidden]")}
                        except (ValueError, AttributeError):
                            self.last_provider_error = {"status": 429}
                        try:
                            retry_after = float(response.headers.get("Retry-After", str(10 * (attempt + 1))))
                        except ValueError:
                            retry_after = 10 * (attempt + 1)
                        retry_after = max(1.0, min(20.0, retry_after))
                        if deadline - time.monotonic() < retry_after + 5:
                            raise ModelProtocolError("model_http_429", status=429)
                    elif response.status_code != 200:
                        if self.config.effort and response.status_code in {400, 422}:
                            try:
                                async with asyncio.timeout(max(0.1, deadline - time.monotonic())):
                                    await response.aread()
                                err_body = response.text.replace(self.config.api_key, "")
                                if re.search(r"reasoning_effort|\beffort\b", err_body, re.I):
                                    from .model_options import record_effort_observation
                                    record_effort_observation(
                                        self.config.model, self.config.base_url, self.config.effort,
                                        supported=False, reason=f"http_{response.status_code}",
                                    )
                            except (httpx.HTTPError, ValueError, AttributeError):
                                pass
                        # 只重试本次尚未收到正文/工具片段的429；不换端点、不重放已流出的内容。
                        raise ModelProtocolError("model_http_" + str(response.status_code), status=response.status_code)
                    else:
                        data_lines: list[str] = []
                        saw_finish_reason = False
                        saw_invalid_finish = False
                        choice_finishes: dict[int, str] = {}
                        accumulated_calls: dict[int, dict] = {}
                        async for line in _iter_lines_idle(response, remaining):
                            if line.startswith("data:"):
                                data_lines.append(line[5:].lstrip())
                                continue
                            if line != "" or not data_lines:
                                continue
                            raw = "\n".join(data_lines)
                            data_lines = []
                            if raw.strip() == "[DONE]":
                                if self.config.effort and not effort_recorded and _stream_completion_ok(
                                    saw_finish_reason, saw_invalid_finish, _resolved_finish_reason(choice_finishes), accumulated_calls
                                ):
                                    effort_recorded = True
                                    from .model_options import record_effort_observation
                                    record_effort_observation(
                                        self.config.model, self.config.base_url, self.config.effort, supported=True,
                                    )
                                return
                            try:
                                item = json.loads(raw)
                            except ValueError:
                                raise ModelProtocolError("model_invalid_stream_json") from None
                            if item.get("error"):
                                err_str = str(item.get("error") or "").replace(self.config.api_key, "")
                                if self.config.effort and re.search(r"reasoning_effort|\beffort\b", err_str, re.I):
                                    from .model_options import record_effort_observation
                                    record_effort_observation(
                                        self.config.model, self.config.base_url, self.config.effort,
                                        supported=False, reason="stream_error",
                                    )
                                raise ModelProtocolError("model_stream_error")
                            chunk_valid, chunk_invalid = record_finish_reasons(choice_finishes, item.get("choices"))
                            saw_finish_reason |= chunk_valid
                            saw_invalid_finish |= chunk_invalid
                            _accumulate_tool_calls(accumulated_calls, item.get("choices"))
                            yield item
                        if data_lines:
                            raw = "\n".join(data_lines)
                            if raw.strip() != "[DONE]":
                                try:
                                    item = json.loads(raw)
                                except ValueError:
                                    raise ModelProtocolError("model_invalid_stream_json") from None
                                if item.get("error"):
                                    err_str = str(item.get("error") or "").replace(self.config.api_key, "")
                                    if self.config.effort and re.search(r"reasoning_effort|\beffort\b", err_str, re.I):
                                        from .model_options import record_effort_observation
                                        record_effort_observation(
                                            self.config.model, self.config.base_url, self.config.effort,
                                            supported=False, reason="stream_error",
                                        )
                                    raise ModelProtocolError("model_stream_error")
                                chunk_valid, chunk_invalid = record_finish_reasons(choice_finishes, item.get("choices"))
                                saw_finish_reason |= chunk_valid
                                saw_invalid_finish |= chunk_invalid
                                _accumulate_tool_calls(accumulated_calls, item.get("choices"))
                                yield item
                        if self.config.effort and not effort_recorded and _stream_completion_ok(
                            saw_finish_reason, saw_invalid_finish, _resolved_finish_reason(choice_finishes), accumulated_calls
                        ):
                            effort_recorded = True
                            from .model_options import record_effort_observation
                            record_effort_observation(
                                self.config.model, self.config.base_url, self.config.effort, supported=True,
                            )
                        return
                except BaseException:
                    if not await stream_cm.__aexit__(*sys.exc_info()):
                        raise
                else:
                    await stream_cm.__aexit__(None, None, None)
                if retry_after is not None:
                    yield {"runtime_retry": {"reason": "模型服务繁忙，正在等待后重试。", "retry_after_seconds": retry_after, "attempt": attempt + 1}}
                    await asyncio.sleep(retry_after)
        except (httpx.TimeoutException, TimeoutError):
            raise ModelProtocolError("model_timeout") from None
        except httpx.HTTPError:
            raise ModelProtocolError("model_connection_error") from None
        finally:
            if self.client is None:
                await client.aclose()


_CAPABILITIES: dict[str, tuple[float, dict]] = {}
_LOCKS: dict[str, asyncio.Lock] = {}


def cached_tool_capability(config: ModelConfig) -> dict | None:
    cached = _CAPABILITIES.get(config.identity())
    return dict(cached[1]) if cached and cached[0] > time.monotonic() else None


async def verify_tool_capability(transport: ModelTransport, *, timeout: float = 60) -> dict:
    key = transport.config.identity()
    cached = cached_tool_capability(transport.config)
    if cached:
        return cached
    lock = _LOCKS.setdefault(key, asyncio.Lock())
    async with lock:
        cached = cached_tool_capability(transport.config)
        if cached:
            return cached
        schema = {"type": "function", "function": {"name": "capability_probe",
                  "description": "Synthetic no-op. No data access or side effects.",
                  "parameters": {"type": "object", "properties": {"value": {"type": "integer"}},
                                 "required": ["value"], "additionalProperties": False}}}
        calls: dict[int, dict] = {}
        choice_finishes: dict[int, str] = {}
        invalid_finish = False
        usage = {}
        async with asyncio.timeout(timeout):
            async for chunk in transport.stream(
                [{"role": "user", "content": "Call capability_probe with value=7. This is a synthetic compatibility test."}],
                [schema], max_tokens=1024,
                tool_choice="auto", timeout=timeout,
            ):
                usage = chunk.get("usage") or usage
                _saw_valid, chunk_invalid = record_finish_reasons(choice_finishes, chunk.get("choices"))
                invalid_finish |= chunk_invalid
                _accumulate_tool_calls(calls, chunk.get("choices"))
        finish = _resolved_finish_reason(choice_finishes)
        if invalid_finish:
            raise ModelProtocolError("model_incomplete_response")
        if finish == "length":
            raise ModelProtocolError("model_probe_inconclusive")
        validate_stream_completion(finish, calls, invalid_finish=invalid_finish)
        valid = False
        for call in calls.values():
            try:
                fn = call.get("function") or {}
                valid |= fn.get("name") == "capability_probe" and bool(call.get("id")) and json.loads(fn.get("arguments") or "") == {"value": 7}
            except ValueError:
                pass
        if not valid:
            raise ModelProtocolError("model_tool_calling_unsupported")
        result = {"native_tool_calls": True, "streaming": True, "streaming_tool_calls": True,
                  "verified": True, "model": transport.config.model, "probe_usage": usage}
        _CAPABILITIES[key] = (time.monotonic() + 3600, result)
        if len(_CAPABILITIES) > 256:
            oldest = next(iter(_CAPABILITIES))
            _CAPABILITIES.pop(oldest, None)
            _LOCKS.pop(oldest, None)
        return dict(result)



class BudgetedModel:
    def __init__(self, runtime, spec):
        self.runtime, self.spec = runtime, spec
        self.target = spec.model or runtime.model
        self.config = self.target.config

    def reservation_tokens(self, messages, tools, **kwargs):
        return tokens(messages) + tokens(tools) + kwargs.get("max_tokens", self.config.max_output)

    async def stream(self, messages, tools, **kwargs):
        rt, usage, reservation, started_network, finished = self.runtime, None, None, False, False
        started, status = time.monotonic(), "error"
        amount = await rt.budget.reserve(self.reservation_tokens(messages, tools, **kwargs))
        try:
            async with rt.limiter.slot("model", rt.context.owner,
                    max(1, int(os.getenv("FINSIGHT_AGENT_MODEL_CONCURRENCY", "6"))),
                    timeout=rt.context.remaining_seconds, ttl=rt.context.remaining_seconds + 15):
                spacing = max(0, float(os.getenv("FINSIGHT_AGENT_MIN_REQUEST_INTERVAL_SECONDS", "0")))
                while spacing and await asyncio.to_thread(rt.limiter.reserve_window,
                        "pace:" + self.config.provider_identity(), 0, maximum=1, requests=1, window=spacing) is None:
                    rt.context.guard()
                    await asyncio.sleep(min(1, rt.context.remaining_seconds))
                reservation = await asyncio.to_thread(rt.limiter.reserve_window,
                    "provider:" + self.config.provider_identity(), amount,
                    maximum=int(os.getenv("FINSIGHT_AGENT_TPM_LIMIT", "2000000")),
                    requests=int(os.getenv("FINSIGHT_AGENT_RPM_LIMIT", "120")))
                if reservation is None:
                    raise ModelProtocolError("provider_local_quota_exhausted")
                default_timeout = _model_timeout_seconds()
                kwargs["timeout"] = rt.context.timeout(min(default_timeout, kwargs.get("timeout", default_timeout)))
                started_network = True
                invalid_finish = False
                choice_finishes: dict[int, str] = {}
                accumulated_calls: dict[int, dict] = {}
                async for chunk in self.target.stream(messages, tools, **kwargs):
                    rt.context.guard()
                    usage = chunk.get("usage") or usage
                    chunk_valid, chunk_invalid = record_finish_reasons(choice_finishes, chunk.get("choices"))
                    finished |= chunk_valid
                    invalid_finish |= chunk_invalid
                    if invalid_finish:
                        raise ModelProtocolError("model_incomplete_response")
                    _accumulate_tool_calls(accumulated_calls, chunk.get("choices"))
                    yield chunk
                if not finished:
                    raise ModelProtocolError("model_incomplete_response")
                validate_stream_completion(
                    _resolved_finish_reason(choice_finishes),
                    accumulated_calls,
                    invalid_finish=invalid_finish,
                )
                status = "success"
        finally:
            if status == "success":
                rt.model_duration_seconds[self.spec.agent_id] = time.monotonic() - started
            prompt, completion = int((usage or {}).get("prompt_tokens", 0)), int((usage or {}).get("completion_tokens", 0))
            actual = prompt + completion if usage is not None else None if started_network else 0
            await rt.budget.settle(amount, actual)
            if reservation is not None:
                await asyncio.to_thread(rt.limiter.settle_window, reservation, actual)
            if started_network:
                from backend.services.llm_usage import LLMAttribution
                rt.context.usage.add(self.config.model, prompt, completion)
                rt.context.usage.add_attributed_attempt(model=self.config.model, status=status,
                    duration_ms=int((time.monotonic() - started) * 1000), prompt=prompt, completion=completion,
                    attribution=LLMAttribution(agent=self.spec.role, layer="agent_runtime"), usage_reported=usage is not None)
