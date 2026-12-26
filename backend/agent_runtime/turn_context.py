"""单轮上下文窗口占用估算与供应商实际用量合并辅助。"""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from .context import dumps, tokens
from .profiles import AGENT_PROFILES
from .turn_budget import AUTO_COMPACT_RATIO, compute_effective_input_budget, should_review_enabled


_UI_CONTEXT_KEYS = ("view", "active_symbol", "source_view", "source_tab", "tickers", "tickers_override",
    "selection", "selections", "strict_selection", "selected_metric", "time_range", "data_refs",
    "output_mode", "skill_ids", "selected_skills", "selected_agents", "review_revision", "research_ref", "research_basis")


def _has_ui_value(value):
    return value is not None and (not isinstance(value, (str, list, tuple, set, dict)) or bool(value))


def build_root_system_prompt(
    skills_index: str,
    *,
    has_run_python: bool | None = None,
    role: str = "research_lead",
    system_prompt: str | None = None,
) -> str:
    """构造系统提示词；运行循环与手动压缩预算估算复用同一模板和技能目录格式。"""
    system = system_prompt or (Path(__file__).resolve().parent / "prompts/system.md").read_text(encoding="utf-8")
    if has_run_python is False and not system_prompt:
        system = system.replace(
            "需要计算就用 run_python（务必将最终结果赋给 `result` 变量，仅 `print` 不会返回结果），不心算。",
            "当前未启用隔离 Python 计算服务；仅引用工具返回的确定性数值，禁止心算或尝试调用 run_python。",
        )
    system = system.replace("{skills_index}", skills_index)
    profile = AGENT_PROFILES.get(role)
    if profile and not system_prompt:
        system += "\n\n" + profile.mandate_zh
    return system


def _initial_messages(rt, spec, task, handles, *, has_run_python: bool | None = None):
    system = build_root_system_prompt(
        rt.registry.skills_index(),
        has_run_python=has_run_python,
        role=spec.role,
        system_prompt=spec.system_prompt,
    )
    ui = {key: rt.ui_context[key] for key in _UI_CONTEXT_KEYS if key in rt.ui_context and _has_ui_value(rt.ui_context[key])}
    content = [{"type": "text", "text": task}] + [{"type": "image_url", "image_url": {"url": item["data_url"]}} for item in rt.ui_context["images"]] if spec.agent_id == "root" and rt.ui_context.get("images") else task
    return [{"role": "system", "content": system}, *(rt.history if spec.include_history else []),
        {"role": "user", "content": dumps({"current_date": datetime.now(timezone.utc).isoformat(),
            "ui_context": ui, "available_data": rt.registry.context_index(handles),
            "selected_skill_guidance": rt.registry.selected_skill_context()})},
        {"role": "user", "content": content}]


def is_ui_context_anchor(msg: dict) -> bool:
    if msg.get("role") != "user":
        return False
    content = msg.get("content")
    return isinstance(content, str) and '"current_date":' in content and '"ui_context":' in content


def is_research_notes_msg(msg: dict) -> bool:
    if msg.get("role") != "assistant" or msg.get("tool_calls"):
        return False
    content = msg.get("content")
    return isinstance(content, str) and content.lstrip().startswith('{"research_notes":')


def measure_turn_context(rt, model, compactor, fitted, schemas, max_output: int) -> dict:
    """在每轮调用模型前，按实际送入的 fitted 消息与工具 schema 精确计量占用分项。"""
    window = model.config.context_window
    schema_tokens = tokens(schemas) if schemas else 0
    system_tokens = schema_tokens
    history_tokens = 0
    tool_tokens = 0
    current_input_tokens = 0
    assistant_tokens = 0
    in_current_turn = False

    for idx, msg in enumerate(fitted):
        if not isinstance(msg, dict):
            continue
        role = msg.get("role")
        count = tokens(msg)
        if idx == 0 and role == "system":
            system_tokens += count
            continue
        if not in_current_turn and is_ui_context_anchor(msg):
            in_current_turn = True
        if not in_current_turn:
            if role == "system":
                system_tokens += count
            else:
                history_tokens += count
            continue
        if role == "tool" or (role == "assistant" and msg.get("tool_calls")) or is_research_notes_msg(msg):
            tool_tokens += count
        elif role == "user":
            current_input_tokens += count
        elif role == "assistant":
            assistant_tokens += count

    estimated_input_tokens = system_tokens + history_tokens + tool_tokens + current_input_tokens + assistant_tokens
    run_budget_max = getattr(getattr(rt, "budget", None), "maximum", 0) or 0
    output_mode = (getattr(rt, "ui_context", None) or {}).get("output_mode")
    if not output_mode and getattr(rt, "report_title", None):
        output_mode = "report"
    effective_budget = compute_effective_input_budget(
        window=window,
        max_output=max_output,
        schema_tokens=0,
        system_tokens=system_tokens,
        current_input_tokens=current_input_tokens,
        run_budget_limit=run_budget_max if run_budget_max > 0 else None,
        output_mode=output_mode,
        review_enabled=should_review_enabled(rt),
    )
    return {
        "context_window": window,
        "max_output": max_output,
        "effective_input_budget": effective_budget,
        "history_budget": effective_budget,
        "auto_compact_ratio": AUTO_COMPACT_RATIO,
        "auto_compact_threshold": int(effective_budget * AUTO_COMPACT_RATIO),
        "history_budget_ratio": round(min(1.0, history_tokens / max(1, effective_budget)), 4),
        "used_tokens": estimated_input_tokens,
        "estimated_input_tokens": estimated_input_tokens,
        "system_tokens": system_tokens,
        "history_tokens": history_tokens,
        "tool_tokens": tool_tokens,
        "current_input_tokens": current_input_tokens,
        "assistant_tokens": assistant_tokens,
        "provider_prompt_tokens": None,
        "provider_completion_tokens": None,
        "measurement_source": "estimated_input",
        "compacted_in_run": bool(getattr(compactor, "archives", None) or getattr(compactor, "summary", None)),
        "model": model.config.model,
        "effort": getattr(model.config, "effort", None),
        "session_id": getattr(rt, "session_id", None),
        "run_id": getattr(getattr(rt, "context", None), "run_id", None),
    }


def apply_provider_usage(turn_context: dict | None, turn_usage: dict | None) -> None:
    """将模型响应中的实测 prompt/completion token 写入本轮上下文统计。"""
    if turn_context is None or not isinstance(turn_usage, dict):
        return
    prompt_tokens = turn_usage.get("prompt_tokens")
    completion_tokens = turn_usage.get("completion_tokens")
    if isinstance(prompt_tokens, (int, float)) and prompt_tokens > 0:
        turn_context["provider_prompt_tokens"] = int(prompt_tokens)
        turn_context["measurement_source"] = "provider_usage"
    if isinstance(completion_tokens, (int, float)) and completion_tokens >= 0:
        turn_context["provider_completion_tokens"] = int(completion_tokens)


def record_root_turn_context(rt, spec, model, compactor, fitted, schemas, max_output: int) -> None:
    if getattr(spec, "agent_id", None) == "root":
        rt.last_turn_context = measure_turn_context(rt, model, compactor, fitted, schemas, max_output)


def record_root_provider_usage(rt, spec, turn_usage: dict | None) -> None:
    if getattr(spec, "agent_id", None) == "root":
        apply_provider_usage(rt.last_turn_context, turn_usage)
