"""schema v2 事件、原文消息块与检查点；不解释或改写模型正文。"""
from collections import deque
from copy import deepcopy
from datetime import datetime, timezone
import inspect
import time
import uuid

from .blocks import AnswerBlockAssembler, ArtifactPlaceOp, BlockFinishOp, TextDeltaOp, join_answer_text_blocks
from .presentation import message_blocks, published_artifacts


_ANSWER_FIELDS = ("turn_id", "content_phase", "revision_id", "revision_of", "review_id", "finish_reason", "completion_status")


def _apply_answer_event(blocks, kind, payload, agent_id, seq=None):
    fields = {key: payload[key] for key in _ANSWER_FIELDS if key in payload}
    if kind == "artifact.ready":
        artifact = payload["artifact"]
        key = payload.get("block_id") or artifact["artifact_id"]
        blocks[key] = {"id": key, "kind": "artifact", "artifact": artifact, "revision": 1,
                       "seq": seq, "agent_id": agent_id, **fields}
        return
    key = payload["block_id"]
    if kind == "content.delta":
        block = blocks.setdefault(key, {"id": key, "kind": "text", "content": "", "revision": 0,
            "seq": seq, "agent_id": agent_id, "agent_label": payload.get("agent_label"),
            "continuation": payload.get("continuation", False), **fields})
        block["content"] += payload["delta"]
    elif key in blocks:
        blocks[key].update(fields)


class AnswerStream:
    """主回答实时发送块操作，修订稿用同一协议在独立缓冲区组装。"""

    def __init__(self, runtime, *, revision=False):
        self.runtime, self.revision = runtime, revision
        self.data = runtime.data.artifact_draft() if revision else runtime.data
        self.agent_id = "report_revision" if revision else "root"
        self.assembler = AnswerBlockAssembler(agent_id=self.agent_id, known_artifact_ids=self.data.placeable_artifacts)
        self.blocks = {}
        self.pending = deque()
        self.open = self.continuing = self.interrupted = False
        self.raw = ""

    def start_turn(self):
        if self.continuing:
            self.assembler.continue_turn()
        else:
            self.assembler.start_turn()
        self.open = True
        self.raw = ""

    async def _apply(self, ops):
        # 检查点写入可能在同一片段的两个块之间被取消，剩余操作由 interrupt 接着发送。
        self.pending.extend(ops)
        while self.pending:
            op = self.pending.popleft()
            payload = {"block_id": op.block_id, "turn_id": op.turn_id}
            if isinstance(op, TextDeltaOp):
                kind = "content.delta"
                payload.update(delta=op.delta, continuation=op.continuation or self.interrupted)
                self.interrupted = False
            elif isinstance(op, ArtifactPlaceOp):
                kind = "artifact.ready"
                payload.update(artifact=self.data.placeable_artifacts()[op.artifact_id], content_phase="answer")
                self.interrupted = False
            else:
                kind = "content.block_finished"
                payload.update(content_phase=op.content_phase, finish_reason=op.finish_reason,
                               completion_status=op.completion_status)
            _apply_answer_event(self.blocks, kind, payload, self.agent_id)
            if not self.revision:
                await self.runtime.emit(kind, payload)

    async def feed(self, piece):
        self.raw += piece
        await self._apply(self.assembler.feed(piece))

    def _publish_placements(self):
        if not self.revision:
            for key in self.assembler.placed_artifact_ids:
                self.data.mark_artifact_published(key)

    async def finish_turn(self, finish, has_tool_calls):
        self.raw = ""
        ops = self.assembler.finalize_turn(finish, has_tool_calls=has_tool_calls)
        if not has_tool_calls:
            self._publish_placements()
        await self._apply(ops)
        self.open = False
        self.continuing = finish == "length" and not has_tool_calls

    async def interrupt(self, messages):
        if not (self.open or self.continuing):
            return
        if self.open and self.raw:
            messages.append({"role": "assistant", "content": self.raw})
        self._publish_placements()
        await self._apply(self.assembler.flush_partial())
        self.open = self.continuing = False
        self.interrupted = True

    def pending_artifacts(self):
        # 修订稿可以沿用原版已发布图；新草稿按工具调用位置排序，不依赖完成顺序。
        artifacts = self.data.published_artifacts() if self.revision else []
        artifacts.extend(self.data.fallback_stageable_artifacts(self.agent_id))
        return artifacts

    async def complete(self, finish):
        if self.assembler.has_explicit_placements:
            return
        for artifact in self.pending_artifacts():
            key = artifact["artifact_id"]
            block_id = f"{self.agent_id}_artifact_{uuid.uuid4().hex[:12]}"
            self.data.mark_artifact_published(key)
            await self._apply([ArtifactPlaceOp(block_id, key, self.assembler.turn_id),
                BlockFinishOp(block_id, "artifact", "answer", finish, "complete", self.assembler.turn_id)])

    @property
    def content(self):
        return join_answer_text_blocks(list(self.blocks.values()))


class EventSink:
    def __init__(self, queue, *, run_id, session_id, message_id=None, initial_seq=0, checkpoint=None):
        self.queue, self.run_id, self.session_id = queue, run_id, session_id
        self.message_id = message_id or "assistant:" + run_id
        self.epoch, self.seq = uuid.uuid4().hex, initial_seq
        self.checkpoint, self.last_checkpoint = checkpoint, 0.0
        self.blocks, self.thinking, self.runtime = {}, [], None

    def envelope(self, kind, payload, agent_id="root"):
        self.seq += 1
        return {"schema_version": "2", "type": kind, "runtime_type": kind,
                "run_id": self.run_id, "session_id": self.session_id, "message_id": self.message_id,
                "attempt_id": self.epoch, "stream_epoch": self.epoch, "seq": self.seq,
                "event_id": self.epoch + ":" + str(self.seq), "agent_id": agent_id,
                "parent_agent_id": None if agent_id == "root" else "root",
                "timestamp": datetime.now(timezone.utc).isoformat(), "payload": payload}

    async def emit(self, kind, payload, agent_id="root"):
        outgoing = self.envelope(kind, payload, agent_id)
        if kind in {"content.delta", "artifact.ready", "content.block_finished"}:
            if kind == "content.delta":
                outgoing.update(type="token", content=payload["delta"], block_id=payload["block_id"])
            elif kind == "artifact.ready":
                payload = deepcopy(payload)
                if (not payload.get("block_id") and payload.get("content_phase") != "progress"
                        and self.runtime and hasattr(self.runtime.data, "mark_artifact_published")):
                    self.runtime.data.mark_artifact_published(payload["artifact"]["artifact_id"])
            _apply_answer_event(self.blocks, kind, payload, agent_id, self.seq)
        elif kind == "content.revised" and "blocks" in payload:
            # 一次事件、一个水位，任何检查点都只能看到完整版本。
            group = {block["id"]: {**block, "seq": self.seq, "agent_id": agent_id} for block in payload["blocks"]}
            self.blocks.update(deepcopy(group))
        elif kind == "content.revised":
            self.blocks[payload["block_id"]] = {"id": payload["block_id"], "kind": "text",
                "content": payload["text"], "revision": payload["revision"], "seq": self.seq,
                "agent_id": agent_id, "content_phase": "answer", "completion_status": "complete",
                **{key: deepcopy(payload[key]) for key in _ANSWER_FIELDS if key in payload}}
        elif kind == "plan.updated" and agent_id == "root":
            # 清单是主研究员提交的完整版本，工具预览会截断长数组，不能用来恢复任务。
            if payload["steps"]:
                plan = self.blocks.setdefault("research-plan", {"id": "research-plan", "kind": "plan",
                    "seq": self.seq, "revision": 0, "agent_id": agent_id})
                plan["steps"] = deepcopy(payload["steps"])
                plan["revision"] += 1
            else:
                self.blocks.pop("research-plan", None)
        elif kind in {"review.started", "review.finished"}:
            review_id = payload["review_id"]
            self.blocks[review_id] = {"id": review_id, "kind": "review", "review": deepcopy(payload),
                "revision": 1 if kind == "review.finished" else 0, "seq": self.seq, "agent_id": agent_id}
        elif kind in {"reasoning.delta", "reasoning.completed"}:
            block = self.blocks.setdefault(payload["block_id"], {"id": payload["block_id"], "kind": "reasoning",
                "content": "", "revision": 0, "seq": self.seq, "agent_id": agent_id,
                "agent_label": payload.get("agent_label"), "reasoning_kind": payload.get("kind", "provider_raw"),
                "provider": payload.get("provider")})
            block["content"] += payload.get("delta") or ""
            for key in ("duration_ms", "truncated"):
                if key in payload:
                    block[key] = payload[key]
        elif kind in {"action.proposed", "action.finished"}:
            action = payload["action"]
            self.blocks[action["action_id"]] = {"id": action["action_id"], "kind": "action", "action": deepcopy(action),
                                              "revision": 1, "seq": self.seq}
        if kind.startswith(("tool.", "agent.", "skill.", "activity.")):
            self.thinking.append({"stage": kind, "message": payload.get("summary") or payload.get("title") or "",
                "timestamp": outgoing["timestamp"], "eventType": "trace", "runId": self.run_id,
                "sessionId": self.session_id, "result": {**payload, "runtime_type": kind,
                    "seq": self.seq, "agent_id": agent_id, "run_id": self.run_id, "session_id": self.session_id}})
        await self.queue.put(outgoing)
        if self.checkpoint and time.monotonic() - self.last_checkpoint >= 1:
            self.last_checkpoint = time.monotonic()
            try:
                value = self.checkpoint(self.snapshot())
                if inspect.isawaitable(value):
                    await value
            except Exception:
                await self.queue.put(self.envelope("delivery.persistence_unconfirmed",
                    {"message": "生成内容暂未保存，正在保留当前页面结果。"}))

    def snapshot(self):
        revision = getattr(self.runtime, "report_revision", None)
        return {"attempt_id": self.epoch, "stream_epoch": self.epoch, "committed_seq": self.seq,
                "blocks": message_blocks(list(self.blocks.values())), "thinking": deepcopy(self.thinking),
                "response": revision["content"] if revision else self.runtime.root_content if self.runtime else "",
                "artifacts": deepcopy(published_artifacts(self.runtime.data)) if self.runtime else []}
