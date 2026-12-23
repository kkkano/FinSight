"""Phase 2A：AnswerBlockAssembler 流式时序、代码块豁免、中断续写与多块拼接边界测试。"""
from __future__ import annotations

import pytest

from backend.agent_runtime.blocks import (
    AnswerBlockAssembler,
    ArtifactPlaceOp,
    BlockFinishOp,
    TextDeltaOp,
    join_answer_text_blocks,
)
from backend.agent_runtime.data import RunData

CHART_A = "chart_0123456789abcdef"
SVG_B = "svg_fedcba9876543210"
UNKNOWN_ID = "chart_aaaaaaaaaaaaaaaa"


def _apply_ops_to_blocks(ops) -> list[dict]:
    blocks: dict[str, dict] = {}
    order: list[str] = []
    for op in ops:
        if isinstance(op, TextDeltaOp):
            if op.block_id not in blocks:
                blocks[op.block_id] = {
                    "id": op.block_id,
                    "kind": "text",
                    "content": "",
                    "continuation": op.continuation,
                    "turn_id": op.turn_id,
                }
                order.append(op.block_id)
            blocks[op.block_id]["content"] += op.delta
        elif isinstance(op, ArtifactPlaceOp):
            blocks[op.block_id] = {
                "id": op.block_id,
                "kind": "artifact",
                "artifact_id": op.artifact_id,
                "turn_id": op.turn_id,
            }
            order.append(op.block_id)
        elif isinstance(op, BlockFinishOp):
            blocks[op.block_id].update(
                content_phase=op.content_phase,
                finish_reason=op.finish_reason,
                completion_status=op.completion_status,
            )
    return [blocks[bid] for bid in order]


@pytest.mark.parametrize(
    "chunks",
    [
        # 2 个 chunk 拆分
        [f"段落 1\n\n[[artif", f"act:{CHART_A}]]\n\n段落 2"],
        # 3 个 chunk 拆分
        ["段落 1\n\n[[", f"artifact:{CHART_A[:10]}", f"{CHART_A[10:]}]]\n\n段落 2"],
        # 5 个 chunk 拆分
        ["段落 1\n\n[", "[art", "ifact:", CHART_A, "]]\n\n段落 2"],
        # 逐字符流式拆分
        list(f"段落 1\n\n[[artifact:{CHART_A}]]\n\n段落 2"),
    ],
)
def test_marker_split_across_chunks_produces_identical_interleaved_blocks(chunks):
    asm = AnswerBlockAssembler(known_artifact_ids={CHART_A})
    ops = []
    for chunk in chunks:
        ops.extend(asm.feed(chunk))
    ops.extend(asm.finalize_turn(finish_reason="stop", has_tool_calls=False))

    blocks = _apply_ops_to_blocks(ops)
    assert [b["kind"] for b in blocks] == ["text", "artifact", "text"]
    assert blocks[0]["content"].strip() == "段落 1"
    assert blocks[1]["artifact_id"] == CHART_A
    assert blocks[1]["id"] != CHART_A  # block_id 与 artifact_id 严格解耦
    assert blocks[2]["content"].strip() == "段落 2"
    assert all(b["content_phase"] == "answer" and b["completion_status"] == "complete" for b in blocks)
    assert asm.placed_artifact_ids == [CHART_A]
    assert asm.has_explicit_placements is True


def test_markers_inside_fenced_and_inline_code_are_passed_verbatim():
    text = (
        f"说明行内代码 `[[artifact:{CHART_A}]]` 与双反引号 ``code ` [[artifact:{SVG_B}]]`` 不拆块。\n\n"
        f"```markdown\n[[artifact:{CHART_A}]]\n```\n\n"
        f"~~~text\n[[artifact:{SVG_B}]]\n~~~\n\n"
        f"正文放置：\n\n[[artifact:{CHART_A}]]\n\n结束。"
    )
    # 故意按极小分片（2 字符）切开围栏与定位符
    asm = AnswerBlockAssembler(known_artifact_ids={CHART_A, SVG_B})
    ops = []
    for idx in range(0, len(text), 2):
        ops.extend(asm.feed(text[idx:idx + 2]))
    ops.extend(asm.finalize_turn(finish_reason="stop", has_tool_calls=False))

    blocks = _apply_ops_to_blocks(ops)
    assert [b["kind"] for b in blocks] == ["text", "artifact", "text"]
    assert f"`[[artifact:{CHART_A}]]`" in blocks[0]["content"]
    assert f"```markdown\n[[artifact:{CHART_A}]]\n```" in blocks[0]["content"]
    assert f"~~~text\n[[artifact:{SVG_B}]]\n~~~" in blocks[0]["content"]
    assert blocks[1]["artifact_id"] == CHART_A
    assert blocks[2]["content"].strip() == "结束。"
    assert asm.placed_artifact_ids == [CHART_A]


def test_mid_turn_tool_calls_demote_blocks_to_progress_and_rollback_placements():
    asm = AnswerBlockAssembler(known_artifact_ids={CHART_A, SVG_B})

    # 第 1 轮先输出了文字和产物定位符，随后模型追加了 tool_calls
    ops1 = asm.feed(f"先看一下图：\n\n[[artifact:{CHART_A}]]\n\n还需要补充事件。")
    ops1.extend(asm.finalize_turn(finish_reason="tool_calls", has_tool_calls=True))
    blocks1 = _apply_ops_to_blocks(ops1)
    assert [b["kind"] for b in blocks1] == ["text", "artifact", "text"]
    assert all(b["content_phase"] == "progress" for b in blocks1)
    assert asm.placed_artifact_ids == []
    assert asm.has_explicit_placements is False

    # 第 2 轮正式回答仍可正常放置同一张 CHART_A，并获得全新的 block_id
    asm.start_turn()
    ops2 = asm.feed(f"正式结论：\n\n[[artifact:{CHART_A}]]\n\n图示说明：\n\n[[artifact:{SVG_B}]]\n\n完。")
    ops2.extend(asm.finalize_turn(finish_reason="stop", has_tool_calls=False))
    blocks2 = _apply_ops_to_blocks(ops2)
    assert [b["kind"] for b in blocks2] == ["text", "artifact", "text", "artifact", "text"]
    assert blocks2[1]["artifact_id"] == CHART_A
    assert blocks2[1]["id"] != blocks1[1]["id"]
    assert blocks2[3]["artifact_id"] == SVG_B
    assert all(b["content_phase"] == "answer" for b in blocks2)
    assert asm.placed_artifact_ids == [CHART_A, SVG_B]


def test_length_continuation_preserves_lookahead_and_fence_state():
    asm = AnswerBlockAssembler(known_artifact_ids={CHART_A, SVG_B})

    # 第 1 轮在定位符一半处和未闭合代码块中因 finish_reason == "length" 截断
    ops1 = asm.feed(f"前半段\n\n```python\n# 注释 [[artifact:{SVG_B}]]\n")
    ops1.extend(asm.finalize_turn(finish_reason="length", has_tool_calls=False))
    blocks1 = _apply_ops_to_blocks(ops1)
    assert len(blocks1) == 1
    assert blocks1[0]["completion_status"] == "partial"
    assert blocks1[0]["finish_reason"] == "length"

    # 第 2 轮续写：先闭合围栏，再放半截定位符被再次截断
    asm.continue_turn()
    ops2 = asm.feed(f"x = 1\n```\n\n继续正文\n\n[[artifact:{CHART_A[:8]}")
    ops2.extend(asm.finalize_turn(finish_reason="length", has_tool_calls=False))
    blocks2 = _apply_ops_to_blocks(ops2)
    assert blocks2[0]["continuation"] is True
    assert blocks2[0]["completion_status"] == "partial"

    # 第 3 轮续写：补全剩余定位符并结束
    asm.continue_turn()
    ops3 = asm.feed(f"{CHART_A[8:]}]]\n\n收尾。")
    ops3.extend(asm.finalize_turn(finish_reason="stop", has_tool_calls=False))
    blocks3 = _apply_ops_to_blocks(ops3)

    assert [b["kind"] for b in blocks3] == ["artifact", "text"]
    assert blocks3[0]["artifact_id"] == CHART_A
    assert blocks3[1]["content"].strip() == "收尾。"
    assert asm.placed_artifact_ids == [CHART_A]

    # 验证跨续写轮的规范文本拼接：第 1、2 块无缝衔接，第 3 块（图表后）按 \n\n 分隔
    all_blocks = [*blocks1, *blocks2, *blocks3]
    joined = join_answer_text_blocks(all_blocks)
    assert f"```python\n# 注释 [[artifact:{SVG_B}]]\nx = 1\n```" in joined
    assert "继续正文\n\n收尾。" in joined


def test_flush_partial_never_drops_buffered_characters_on_cancel():
    asm = AnswerBlockAssembler(known_artifact_ids={CHART_A})
    ops = asm.feed("正在写正文，突然遇到半截标记 [[arti")
    ops.extend(asm.flush_partial())
    blocks = _apply_ops_to_blocks(ops)

    assert len(blocks) == 1
    assert blocks[0]["content"] == "正在写正文，突然遇到半截标记 [[arti"
    assert blocks[0]["completion_status"] == "incomplete"


def test_unknown_and_duplicate_artifact_refs_do_not_fabricate_blocks():
    asm = AnswerBlockAssembler(known_artifact_ids={CHART_A})
    ops = asm.feed(
        f"首段\n\n[[artifact:{UNKNOWN_ID}]]\n\n[[artifact:{CHART_A}]]\n\n[[artifact:{CHART_A}]]\n\n尾段"
    )
    ops.extend(asm.finalize_turn(finish_reason="stop", has_tool_calls=False))
    blocks = _apply_ops_to_blocks(ops)

    artifact_blocks = [b for b in blocks if b["kind"] == "artifact"]
    assert len(artifact_blocks) == 1
    assert artifact_blocks[0]["artifact_id"] == CHART_A
    assert asm.unknown_artifact_refs == [UNKNOWN_ID]
    assert asm.duplicate_artifact_refs == [CHART_A]


def test_non_marker_brackets_and_triple_bracket_flush_immediately():
    asm = AnswerBlockAssembler(known_artifact_ids={CHART_A})
    text = f"参考 [1] 与 [FinSight](https://example.com) 及数组 [1, 2, 3]，还有前缀 [[[artifact:{CHART_A}]] 结尾。"
    ops = asm.feed(text)
    ops.extend(asm.finalize_turn(finish_reason="stop", has_tool_calls=False))
    blocks = _apply_ops_to_blocks(ops)

    assert [b["kind"] for b in blocks] == ["text", "artifact", "text"]
    assert blocks[0]["content"] == "参考 [1] 与 [FinSight](https://example.com) 及数组 [1, 2, 3]，还有前缀 ["
    assert blocks[1]["artifact_id"] == CHART_A
    assert blocks[2]["content"] == " 结尾。"


def test_join_answer_text_blocks_excludes_progress_and_normalizes_paragraphs():
    blocks = [
        {"kind": "text", "content": "过程说明", "content_phase": "progress"},
        {"kind": "text", "content": "第一段\n\n", "content_phase": "answer", "finish_reason": "stop"},
        {"kind": "artifact", "artifact": {"artifact_id": CHART_A}, "content_phase": "answer"},
        {"kind": "text", "content": "第二段前半", "content_phase": "answer", "finish_reason": "length"},
        {"kind": "text", "content": "第二段后半", "content_phase": "answer", "continuation": True, "finish_reason": "stop"},
        {"kind": "artifact", "artifact": {"artifact_id": SVG_B}, "content_phase": "answer"},
        {"kind": "text", "content": "\n第三段", "content_phase": "answer", "finish_reason": "stop"},
    ]
    assert join_answer_text_blocks(blocks) == "第一段\n\n第二段前半第二段后半\n\n第三段"


def test_staging_keeps_private_state_out_of_artifacts_and_orders_by_call_position():
    data = RunData("owner", "session", "run", "绘图")
    draft, first, second, last, child, discarded = [{"artifact_id": name} for name in
        ("draft", "first", "second", "last", "child", "discarded")]
    assert data.add_artifact(draft)
    assert not data.add_artifact(draft)
    data.add_artifact(last, turn_index=2)
    data.add_artifact(second, turn_index=1, call_index=1)
    data.add_artifact(first, turn_index=1, call_index=0, replaces_artifact_id="draft")
    data.add_artifact(child, owner_agent_id="child")
    data.add_artifact(discarded, lifecycle="discarded")
    assert data.artifact_meta["draft"]["lifecycle"] == "superseded"
    assert data.artifact_meta["first"]["supersedes"] == "draft"
    assert data.fallback_stageable_artifacts() == [first, second, last]
    assert data.fallback_stageable_artifacts("child") == [child]
    assert data.published_artifacts() == []
    for key in ("draft", "discarded", "child", "first", "first"):
        data.mark_artifact_published(key)
    assert data.published_artifacts() == [child, first]
    assert data.fallback_stageable_artifacts() == [second, last]
    assert all(set(item) == {"artifact_id"} for item in data.artifacts)


def test_marker_between_length_turns_starts_a_new_paragraph_even_without_newlines():
    assembler = AnswerBlockAssembler(known_artifact_ids={CHART_A})
    ops = assembler.feed("前段[[art") + assembler.finalize_turn("length")
    assembler.continue_turn()
    ops += assembler.feed(f"ifact:{CHART_A}]]后段") + assembler.finalize_turn("stop")
    assert join_answer_text_blocks(_apply_ops_to_blocks(ops)) == "前段\n\n后段"
