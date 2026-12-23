"""流式图文块状态机：解析显式产物定位符、管理轮次归属与多块正文拼接。

纯内存状态机，无 IO；仅识别显式机器协议 `[[artifact:<artifact_id>]]`，不做任何自然语言意图推断。
"""
from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
import re
from typing import Any, Literal
import uuid


ARTIFACT_ID_PATTERN = r"[a-z]+_[a-f0-9]{16}"
ARTIFACT_MARKER_PREFIX = "[[artifact:"
ARTIFACT_MARKER_RE = re.compile(rf"^\[\[artifact:({ARTIFACT_ID_PATTERN})\]\]$")
MAX_MARKER_LOOKAHEAD = 48

ContentPhase = Literal["answer", "progress"]
CompletionStatus = Literal["complete", "partial", "incomplete"]


@dataclass(frozen=True)
class TextDeltaOp:
    """向指定正文块追加一段增量文本。"""

    block_id: str
    delta: str
    turn_id: str
    continuation: bool = False
    kind: Literal["text_delta"] = "text_delta"


@dataclass(frozen=True)
class ArtifactPlaceOp:
    """在当前位置放置一个独立展示实例（block_id 与 artifact_id 严格解耦）。"""

    block_id: str
    artifact_id: str
    turn_id: str
    kind: Literal["artifact_place"] = "artifact_place"


@dataclass(frozen=True)
class BlockFinishOp:
    """结算单个 text 或 artifact 块的轮次归属与完成态。"""

    block_id: str
    block_kind: Literal["text", "artifact"]
    content_phase: ContentPhase
    finish_reason: str | None
    completion_status: CompletionStatus
    turn_id: str
    kind: Literal["block_finish"] = "block_finish"


BlockOp = TextDeltaOp | ArtifactPlaceOp | BlockFinishOp


def _is_valid_marker_prefix(buf: str) -> bool:
    """判断缓冲内容是否仍可能构成合法的 `[[artifact:<id>]]` 标记前缀。"""
    if not buf or len(buf) > MAX_MARKER_LOOKAHEAD:
        return False
    if len(buf) <= len(ARTIFACT_MARKER_PREFIX):
        return ARTIFACT_MARKER_PREFIX.startswith(buf)
    if not buf.startswith(ARTIFACT_MARKER_PREFIX):
        return False
    tail = buf[len(ARTIFACT_MARKER_PREFIX):]
    if tail.endswith("]]"):
        return bool(ARTIFACT_MARKER_RE.fullmatch(buf))
    if tail.endswith("]"):
        body = tail[:-1]
        return bool(re.fullmatch(ARTIFACT_ID_PATTERN, body))
    # 尚未遇到闭合 `]`：允许 `[a-z]+`、可选 `_` 及最多 16 位十六进制字符。
    if "_" not in tail:
        return bool(re.fullmatch(r"[a-z]{0,20}", tail))
    prefix, sep, suffix = tail.partition("_")
    return bool(prefix) and prefix.isascii() and prefix.isalpha() and prefix.islower() and bool(
        re.fullmatch(r"[a-f0-9]{0,16}", suffix)
    )


class AnswerBlockAssembler:
    """面向流式正文与产物定位符的纯状态机。"""

    def __init__(
        self,
        *,
        agent_id: str = "root",
        known_artifact_ids: Callable[[], Iterable[str]] | Iterable[str] = (),
        turn_id: str | None = None,
        revision_id: str | None = None,
        review_id: str | None = None,
        block_id_factory: Callable[[str, str], str] | None = None,
    ):
        self.agent_id = agent_id
        self._known_provider = known_artifact_ids
        self.turn_id = turn_id or f"{agent_id}_turn_{uuid.uuid4().hex[:8]}"
        self.revision_id = revision_id
        self.review_id = review_id
        self._block_id_factory = block_id_factory or (
            lambda aid, kind: f"{aid}_{kind}_{uuid.uuid4().hex[:12]}"
        )

        # 跨轮持续状态（用于续写与去重）
        self._placed_artifact_ids: list[str] = []
        self._unknown_artifact_refs: list[str] = []
        self._duplicate_artifact_refs: list[str] = []
        self._has_explicit_placements = False

        # 当前轮次状态（遇 tool_calls 可整轮降级并撤回占位）
        self._turn_blocks: list[tuple[str, Literal["text", "artifact"]]] = []
        self._turn_block_ids: set[str] = set()
        self._turn_placed_artifact_ids: list[str] = []
        self._current_text_block_id: str | None = None
        self._next_text_is_continuation = False
        self._skip_leading_newlines = False

        # 48 字符有界前瞻缓冲
        self._marker_buf = ""

        # 轻量 Markdown 代码状态机（支持跨 chunk 拆分的围栏与行内反引号）
        self._at_line_start = True
        self._line_indent = 0
        self._consecutive_newlines = 0
        self._fence_char = ""
        self._fence_len = 0
        self._fence_info_line = False
        self._closing_fence_possible = False
        self._closing_fence_count = 0
        self._closing_fence_trailing_ws = False
        self._inline_ticks = 0
        self._tick_run = 0
        self._tick_run_at_line_start = False
        self._tilde_run = 0
        self._tilde_run_at_line_start = False

    def _known_ids(self) -> set[str]:
        raw = self._known_provider() if callable(self._known_provider) else self._known_provider
        return {item for item in raw if isinstance(item, str)}

    @property
    def placed_artifact_ids(self) -> list[str]:
        return list(self._placed_artifact_ids)

    @property
    def unknown_artifact_refs(self) -> list[str]:
        return list(self._unknown_artifact_refs)

    @property
    def duplicate_artifact_refs(self) -> list[str]:
        return list(self._duplicate_artifact_refs)

    @property
    def has_explicit_placements(self) -> bool:
        return self._has_explicit_placements

    @property
    def turn_blocks(self) -> list[tuple[str, Literal["text", "artifact"]]]:
        return list(self._turn_blocks)

    @property
    def in_code(self) -> bool:
        return bool(self._fence_char) or self._inline_ticks > 0

    def start_turn(self, turn_id: str | None = None) -> None:
        """开启全新一轮生成（非截断续写）。"""
        self.turn_id = turn_id or f"{self.agent_id}_turn_{uuid.uuid4().hex[:8]}"
        self._turn_blocks = []
        self._turn_block_ids = set()
        self._turn_placed_artifact_ids = []
        self._current_text_block_id = None
        self._next_text_is_continuation = False
        self._skip_leading_newlines = False
        self._marker_buf = ""
        self._reset_markdown_state()

    def continue_turn(self, turn_id: str | None = None) -> None:
        """承接上一轮 `finish_reason == "length"` 的截断续写，保留缓冲与代码围栏状态。"""
        self.turn_id = turn_id or f"{self.agent_id}_turn_{uuid.uuid4().hex[:8]}"
        self._turn_blocks = []
        self._turn_block_ids = set()
        self._turn_placed_artifact_ids = []
        if self._current_text_block_id is not None:
            # 续写使用新的 text block（或由上游标注 continuation），避免覆盖已结束块的同时保持无缝拼接。
            self._current_text_block_id = None
            self._next_text_is_continuation = True

    def _reset_markdown_state(self) -> None:
        self._at_line_start = True
        self._line_indent = 0
        self._consecutive_newlines = 0
        self._fence_char = ""
        self._fence_len = 0
        self._fence_info_line = False
        self._closing_fence_possible = False
        self._closing_fence_count = 0
        self._closing_fence_trailing_ws = False
        self._inline_ticks = 0
        self._tick_run = 0
        self._tick_run_at_line_start = False
        self._tilde_run = 0
        self._tilde_run_at_line_start = False

    def _register_turn_block(self, block_id: str, block_kind: Literal["text", "artifact"]) -> None:
        if block_id not in self._turn_block_ids:
            self._turn_block_ids.add(block_id)
            self._turn_blocks.append((block_id, block_kind))

    def _emit_text(self, ops: list[BlockOp], text: str) -> None:
        if not text:
            return
        if self._skip_leading_newlines:
            stripped = text.lstrip("\r\n")
            if not stripped:
                return
            self._skip_leading_newlines = False
            text = stripped
        if self._current_text_block_id is None:
            self._current_text_block_id = self._block_id_factory(self.agent_id, "text")
            self._register_turn_block(self._current_text_block_id, "text")
            continuation = self._next_text_is_continuation
            self._next_text_is_continuation = False
        else:
            continuation = False
        if ops and isinstance(ops[-1], TextDeltaOp) and ops[-1].block_id == self._current_text_block_id:
            prev = ops[-1]
            ops[-1] = TextDeltaOp(
                block_id=prev.block_id,
                delta=prev.delta + text,
                turn_id=prev.turn_id,
                continuation=prev.continuation,
            )
            return
        ops.append(
            TextDeltaOp(
                block_id=self._current_text_block_id,
                delta=text,
                turn_id=self.turn_id,
                continuation=continuation,
            )
        )

    def _close_tick_run(self) -> None:
        if self._tick_run <= 0:
            return
        count = self._tick_run
        at_start = self._tick_run_at_line_start
        self._tick_run = 0
        self._tick_run_at_line_start = False
        if self._fence_char:
            return
        if self._inline_ticks == 0 and at_start and count >= 3:
            self._fence_char = "`"
            self._fence_len = count
            self._fence_info_line = True
            return
        if self._inline_ticks == 0:
            self._inline_ticks = count
        elif self._inline_ticks == count:
            self._inline_ticks = 0

    def _close_tilde_run(self) -> None:
        if self._tilde_run <= 0:
            return
        count = self._tilde_run
        at_start = self._tilde_run_at_line_start
        self._tilde_run = 0
        self._tilde_run_at_line_start = False
        if self._fence_char:
            return
        if self._inline_ticks == 0 and at_start and count >= 3:
            self._fence_char = "~"
            self._fence_len = count
            self._fence_info_line = True

    def _advance_markdown_char(self, ch: str) -> None:
        """按单字符推进围栏代码块与行内反引号状态。"""
        if self._fence_char:
            if ch == "\n":
                if self._fence_info_line:
                    self._fence_info_line = False
                elif self._closing_fence_possible and self._closing_fence_count >= self._fence_len:
                    self._fence_char = ""
                    self._fence_len = 0
                self._at_line_start = True
                self._line_indent = 0
                self._closing_fence_possible = True
                self._closing_fence_count = 0
                self._closing_fence_trailing_ws = False
                self._consecutive_newlines += 1
                return
            if ch == "\r":
                return
            self._consecutive_newlines = 0
            if self._fence_info_line:
                self._at_line_start = False
                return
            if self._at_line_start and ch == " " and self._line_indent < 3 and self._closing_fence_count == 0:
                self._line_indent += 1
                return
            self._at_line_start = False
            if self._closing_fence_possible:
                if not self._closing_fence_trailing_ws and ch == self._fence_char:
                    self._closing_fence_count += 1
                elif self._closing_fence_count >= self._fence_len and ch in (" ", "\t"):
                    self._closing_fence_trailing_ws = True
                else:
                    self._closing_fence_possible = False
            return

        if ch == "`":
            self._close_tilde_run()
            if self._tick_run == 0:
                self._tick_run_at_line_start = self._at_line_start and self._line_indent <= 3
            self._tick_run += 1
            self._at_line_start = False
            self._consecutive_newlines = 0
            return

        if ch == "~":
            self._close_tick_run()
            if self._tilde_run == 0:
                self._tilde_run_at_line_start = self._at_line_start and self._line_indent <= 3
            self._tilde_run += 1
            self._at_line_start = False
            self._consecutive_newlines = 0
            return

        self._close_tick_run()
        self._close_tilde_run()

        if ch == "\n":
            self._at_line_start = True
            self._line_indent = 0
            self._consecutive_newlines += 1
            if self._consecutive_newlines >= 2 and self._inline_ticks > 0:
                # 兜底：行内反引号不跨段落，避免未闭合反引号屏蔽后续所有定位符。
                self._inline_ticks = 0
            return
        if ch == "\r":
            return
        self._consecutive_newlines = 0
        if self._at_line_start and ch == " " and self._line_indent < 3:
            self._line_indent += 1
        else:
            self._at_line_start = False

    def _emit_plain_and_track(self, ops: list[BlockOp], text: str) -> None:
        for ch in text:
            self._advance_markdown_char(ch)
            self._emit_text(ops, ch)

    def _handle_marker_complete(self, ops: list[BlockOp], artifact_id: str) -> None:
        known = self._known_ids()
        if artifact_id not in known:
            self._unknown_artifact_refs.append(artifact_id)
            return
        if artifact_id in self._placed_artifact_ids:
            self._duplicate_artifact_refs.append(artifact_id)
            return
        # 结束前一段正文块，并在当前位置插入独立 block_id 的产物展示块。
        self._current_text_block_id = None
        self._next_text_is_continuation = False
        self._skip_leading_newlines = True
        self._has_explicit_placements = True
        self._placed_artifact_ids.append(artifact_id)
        self._turn_placed_artifact_ids.append(artifact_id)
        block_id = self._block_id_factory(self.agent_id, "artifact")
        self._register_turn_block(block_id, "artifact")
        ops.append(ArtifactPlaceOp(block_id=block_id, artifact_id=artifact_id, turn_id=self.turn_id))

    def _process_outside_code_char(self, ops: list[BlockOp], ch: str) -> None:
        if not self._marker_buf:
            if ch == "[":
                # 先结算任何待决反引号/波浪号连续串，确认当前是否在代码内。
                self._close_tick_run()
                self._close_tilde_run()
                if self.in_code:
                    self._advance_markdown_char(ch)
                    self._emit_text(ops, ch)
                    return
                self._marker_buf = "["
                return
            self._advance_markdown_char(ch)
            self._emit_text(ops, ch)
            return

        candidate = self._marker_buf + ch
        matched = ARTIFACT_MARKER_RE.fullmatch(candidate)
        if matched is not None:
            self._marker_buf = ""
            self._handle_marker_complete(ops, matched.group(1))
            return
        if _is_valid_marker_prefix(candidate):
            self._marker_buf = candidate
            return

        # 确认当前缓冲不可能匹配定位符：刷出首字符，并对剩余缓冲重新走状态机（避免漏掉 `[[[artifact:...]]`）。
        failed = candidate
        self._marker_buf = ""
        self._advance_markdown_char(failed[0])
        self._emit_text(ops, failed[0])
        for rest in failed[1:]:
            if self.in_code:
                self._advance_markdown_char(rest)
                self._emit_text(ops, rest)
            else:
                self._process_outside_code_char(ops, rest)

    def feed(self, chunk: str) -> list[BlockOp]:
        """喂入模型增量文本，实时返回有序文本/产物块操作列表。"""
        if not chunk:
            return []
        ops: list[BlockOp] = []
        for ch in chunk:
            if self._marker_buf:
                self._process_outside_code_char(ops, ch)
            elif self.in_code:
                self._advance_markdown_char(ch)
                self._emit_text(ops, ch)
            else:
                self._process_outside_code_char(ops, ch)
        return ops

    def finalize_turn(
        self,
        finish_reason: str | None = None,
        *,
        has_tool_calls: bool = False,
    ) -> list[BlockOp]:
        """轮次结束时统一结算本轮全部 text 与 artifact 块。"""
        ops: list[BlockOp] = []
        is_length_continuation = (not has_tool_calls) and finish_reason == "length"

        # 仅在非长度续写时刷出残留前瞻缓冲；长度续写保留缓冲以跨轮拼接被截断的定位符。
        if not is_length_continuation and self._marker_buf:
            leftover = self._marker_buf
            self._marker_buf = ""
            self._emit_plain_and_track(ops, leftover)

        if has_tool_calls:
            # 遇中途工具调用：整轮块降级为 progress，并撤回该轮对已放置产物的占用。
            for artifact_id in self._turn_placed_artifact_ids:
                if artifact_id in self._placed_artifact_ids:
                    self._placed_artifact_ids.remove(artifact_id)
            self._turn_placed_artifact_ids = []
            self._has_explicit_placements = bool(self._placed_artifact_ids)
            for block_id, block_kind in self._turn_blocks:
                ops.append(
                    BlockFinishOp(
                        block_id=block_id,
                        block_kind=block_kind,
                        content_phase="progress",
                        finish_reason=finish_reason,
                        completion_status="complete",
                        turn_id=self.turn_id,
                    )
                )
            self._current_text_block_id = None
            return ops

        for block_id, block_kind in self._turn_blocks:
            is_open_truncated_text = is_length_continuation and block_id == self._current_text_block_id
            ops.append(
                BlockFinishOp(
                    block_id=block_id,
                    block_kind=block_kind,
                    content_phase="answer",
                    finish_reason=finish_reason,
                    completion_status="partial" if is_open_truncated_text else "complete",
                    turn_id=self.turn_id,
                )
            )
        if not is_length_continuation:
            self._current_text_block_id = None
        return ops

    def flush_partial(self, finish_reason: str | None = "interrupted") -> list[BlockOp]:
        """中途取消或超时时刷出所有残留前瞻缓冲，标记未完成态且绝不丢字。"""
        ops: list[BlockOp] = []
        if self._marker_buf:
            leftover = self._marker_buf
            self._marker_buf = ""
            self._emit_plain_and_track(ops, leftover)
        for block_id, block_kind in self._turn_blocks:
            ops.append(
                BlockFinishOp(
                    block_id=block_id,
                    block_kind=block_kind,
                    content_phase="answer",
                    finish_reason=finish_reason,
                    completion_status="incomplete",
                    turn_id=self.turn_id,
                )
            )
        self._current_text_block_id = None
        return ops


def join_answer_text_blocks(blocks: Sequence[Mapping[str, Any]]) -> str:
    """统一前后端多块正文拼接口径：非截断续写的相邻正文块按 `\\n\\n` 拼接，续写块直接无缝衔接。"""
    text = ""
    truncated = False
    for block in blocks:
        if block.get("content_phase") == "progress":
            continue
        if block.get("kind") == "artifact":
            truncated = False
        if block.get("kind") != "text" or not isinstance(block.get("content"), str):
            continue
        content = block["content"]
        if text and content and not (block.get("continuation") or truncated):
            text = text.rstrip("\r\n")
            content = content.lstrip("\r\n")
            if text and content:
                text += "\n\n"
        text += content
        truncated = block.get("finish_reason") == "length"
    return text
