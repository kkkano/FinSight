"""每轮研究的上下文、输出额度和收尾工具范围。"""
from .context import tokens

FINAL_INSTRUCTION = "这是本次运行最后一轮，不再提供工具。请基于已有资料完成回答，说明尚未取得的资料。表格使用普通 Markdown，不要生成工具调用或在正文模拟工具调用。"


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
        fitted = await compactor.fit(current, schemas, window, max_output)
        if _can_afford_tool_turn(rt, model, fitted, schemas):
            return fitted, schemas, max_output, tools
        last = True

    permitted = {name: tool for name, tool in tools.items() if name in spec.terminal_tools}
    if last and not spec.terminal_tools:
        messages = [*messages, {"role": "user", "content": FINAL_INSTRUCTION + instruction}]
    schemas = [tool.openai() for tool in permitted.values()]
    fitted = await compactor.fit(messages, schemas, window, max_output)
    fitted, max_output = compactor.fit_final(
        fitted, schemas, window, max_output, rt.budget.remaining, rt.registry.model_text,
    )
    return fitted, schemas, max_output, permitted
