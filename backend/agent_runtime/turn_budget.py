"""每轮研究的上下文、输出额度和收尾工具范围。"""
from .compactor import ContextBudgetExceeded
from .context import tokens

AUTO_COMPACT_RATIO = 0.75
REPORT_OUTPUT_MODES = frozenset({"report", "investment_report"})


def should_review_enabled(runtime) -> bool:
    """统一事后核查判定：正式报告与显式修订（含普通聊天修订）均进入核查。"""
    return bool(
        getattr(runtime, "report_title", None)
        or (getattr(runtime, "ui_context", None) or {}).get("review_revision")
    )


def _resolve_review_flag(output_mode: str | None = None, review_enabled: bool | None = None) -> bool:
    if review_enabled is not None:
        return bool(review_enabled)
    return output_mode in REPORT_OUTPUT_MODES


def review_budget_reserve(
    remaining_run_budget: int | None,
    output_mode: str | None = None,
    *,
    review_enabled: bool | None = None,
) -> int:
    """统一报告核查与修订预算预留口径（最多 32000，占剩余 20%）。"""
    if not _resolve_review_flag(output_mode, review_enabled):
        return 0
    if not isinstance(remaining_run_budget, int) or remaining_run_budget <= 0:
        return 0
    return min(32000, max(0, remaining_run_budget // 5))


def compute_effective_input_budget(
    *,
    window: int,
    max_output: int,
    schema_tokens: int = 0,
    system_tokens: int = 0,
    current_input_tokens: int = 0,
    run_budget_limit: int | None = None,
    remaining_run_budget: int | None = None,
    output_mode: str | None = None,
    review_enabled: bool | None = None,
) -> int:
    """结合模型窗口、输出预留、工具/系统/当前输入占用与单轮研究累计预算，算出可用输入上限。"""
    overhead = (
        max(0, int(max_output))
        + max(0, int(schema_tokens))
        + max(0, int(system_tokens))
        + max(0, int(current_input_tokens))
    )
    window_available = max(2048, int(window) - overhead)
    effective_run = (
        remaining_run_budget
        if isinstance(remaining_run_budget, int) and remaining_run_budget > 0
        else run_budget_limit
    )
    if isinstance(effective_run, int) and effective_run > 0:
        usable_run = max(
            2048,
            effective_run - review_budget_reserve(effective_run, output_mode, review_enabled=review_enabled),
        )
        # 防止 1M 上下文模型在单轮历史里吃掉过多运行预算，导致工具与答复/修订饿死。
        budget_cap = max(2048, int(usable_run * 0.45))
        return min(window_available, budget_cap)
    return window_available


FINAL_INSTRUCTION = "这是本次运行最后一轮，不再提供工具。请基于已有资料完成回答，说明尚未取得的资料。表格使用普通 Markdown，不要生成工具调用或在正文模拟工具调用。"


def compute_main_turn_reserve(
    *,
    remaining_run_budget: int | None,
    schema_tokens: int = 0,
    system_tokens: int = 0,
    current_input_tokens: int = 0,
    protected_recent_tokens: int = 0,
    max_output: int = 8192,
    output_mode: str | None = None,
    review_enabled: bool | None = None,
) -> int:
    """估算自动压缩之后主研究员完成工具研究与最终答复至少需预留的预算。"""
    if not isinstance(remaining_run_budget, int) or remaining_run_budget <= 0:
        return 0
    safe_out = max(256, int(max_output))
    final_out = min(2048, safe_out)
    base_input = (
        max(0, int(schema_tokens))
        + max(0, int(system_tokens))
        + max(0, int(current_input_tokens))
        + max(0, int(protected_recent_tokens))
        + final_out
    )
    min_turns = (base_input + safe_out) + (max(0, base_input - max(0, int(schema_tokens))) + final_out)
    review_on = _resolve_review_flag(output_mode, review_enabled)
    ratio_reserve = int(remaining_run_budget * (0.50 if review_on else 0.35))
    return max(min_turns, ratio_reserve)


def compute_hard_history_cap(
    *,
    window: int,
    max_output: int,
    schema_tokens: int = 0,
    system_tokens: int = 0,
    current_input_tokens: int = 0,
    remaining_run_budget: int | None = None,
    output_mode: str | None = None,
    review_enabled: bool | None = None,
    safety_margin: int = 512,
) -> int:
    """与 _can_afford_tool_turn() 同一约束反推历史上限，保障超长历史仍保留工具调用与回答空间。"""
    schema_toks = max(0, int(schema_tokens))
    sys_toks = max(0, int(system_tokens))
    curr_toks = max(0, int(current_input_tokens))
    safe_out = max(256, int(max_output))
    margin = max(0, int(safety_margin))
    overhead = schema_toks + sys_toks + curr_toks
    window_cap = max(256, int(window) - safe_out - overhead - margin)
    if isinstance(remaining_run_budget, int) and remaining_run_budget > 0:
        effective_remaining = max(
            0,
            int(remaining_run_budget)
            - review_budget_reserve(remaining_run_budget, output_mode, review_enabled=review_enabled),
        )
        final_out = min(2048, safe_out)
        if schema_toks > 0:
            # 反解 _can_afford_tool_turn: 2*(sys+hist+curr) + schema + max_output + min(2048,max_output) + margin <= effective_remaining
            tool_turn_cap = (effective_remaining - schema_toks - safe_out - final_out - margin) // 2 - sys_toks - curr_toks
            if tool_turn_cap >= 256:
                return max(256, min(window_cap, tool_turn_cap))
        strict_cap = effective_remaining - overhead - final_out - margin
        if strict_cap < 256:
            strict_cap = remaining_run_budget - (sys_toks + curr_toks) - final_out - margin
        return max(256, min(window_cap, strict_cap))
    return window_cap


def _artifact_instruction(rt, agent_id):
    stream = rt.stream_for(agent_id)
    if not stream or stream.continuing:
        return ""
    artifacts = stream.pending_artifacts()
    if not artifacts:
        return ""
    markers = "、".join(f"[[artifact:{item['artifact_id']}]]" for item in artifacts)
    return ("\n可用产物：" + markers + "。最终回答只展示明确引用的产物。每个需要交付的产物都用原定位符单独一行，"
            "前后各写一段相应解读，跳过废稿。走势与机制并述时按结论、行情图、解读、机制图、总结交错编排。")


def _can_afford_tool_turn(rt, model, fitted, schemas) -> bool:
    remaining = rt.budget.remaining
    if remaining is None:
        return True
    answer_cost = tokens(fitted) + min(2048, model.config.max_output)
    return model.reservation_tokens(fitted, schemas) + answer_cost <= remaining


async def prepare_turn(rt, spec, model, compactor, messages, tools, turn):
    """对同一组工具做预算、模型声明和执行授权，至多降级一次。"""
    window = model.config.context_window
    max_output = model.config.max_output
    margin = max(20, min(90, 2 * rt.model_duration_seconds.get(spec.agent_id, 0)))
    last = turn == spec.max_turns - 1 or rt.context.remaining_seconds < margin
    instruction = _artifact_instruction(rt, spec.agent_id)
    if not last and tools:
        schemas = [tool.openai() for tool in tools.values()]
        # 提示只作用于本轮，后续重画或替换时不会把过期定位符带入历史。
        current = [*messages, {"role": "user", "content": instruction}] if instruction else messages
        try:
            fitted = await compactor.fit(current, schemas, window, max_output)
        except ContextBudgetExceeded:
            # 携带全量工具定义放不下时，自动降级到无普通工具的收尾轮，避免丢弃已取得的数据。
            fitted = None
        if fitted is not None and _can_afford_tool_turn(rt, model, fitted, schemas):
            return fitted, schemas, max_output, tools
        last = True

    permitted = {name: tool for name, tool in tools.items() if name in spec.terminal_tools}
    if last and not spec.terminal_tools:
        messages = [*messages, {"role": "user", "content": FINAL_INSTRUCTION + instruction}]
    schemas = [tool.openai() for tool in permitted.values()]
    try:
        fitted = await compactor.fit(messages, schemas, window, max_output)
    except ContextBudgetExceeded:
        # 即使完整视图仍超窗口，也交由 fit_final 缩小工具展示视图尽量完成收尾回答。
        fitted = compactor._project(messages)
    fitted, max_output = compactor.fit_final(
        fitted, schemas, window, max_output, rt.budget.remaining, rt.registry.model_text,
    )
    return fitted, schemas, max_output, permitted
