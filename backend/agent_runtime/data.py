"""运行级不可变资料与来源账本；口径来自工具声明和结构字段。"""
from __future__ import annotations

import hashlib
import json
import math
import os
import time
import uuid
import re
from pathlib import Path
from copy import copy, deepcopy
from functools import wraps
from threading import Lock, RLock
from typing import Any, Literal

from .adapters.catalog import TOOL_KINDS
from .context import dumps


class DatasetRowsError(ValueError):
    def __init__(self, code: str, summary: str, **details):
        super().__init__(code)
        self.summary, self.details = summary, details


_ROW_KEYS = ("rows", "bars", "data", "kline_data", "prices", "historical", "quarterly", "results", "output",
             "filings", "events")
_EARNINGS_TABLES = ("earnings_estimate", "eps_trend", "eps_revisions")
_SEC_METRICS = ("revenue", "gross_profit", "operating_income", "net_income", "eps", "total_assets",
                "total_liabilities", "cash_and_equivalents", "long_term_debt", "operating_cash_flow", "capital_expenditures", "free_cash_flow",
                "productive_asset_purchases", "free_cash_flow_after_productive_asset_purchases")
_ROW_CONTEXT = ("ticker", "market", "source", "source_url", "as_of", "source_latest_filed",
                "currency", "unit", "units", "frequency")
_SOURCE_FIELDS = {"id", "source_id", "data_ref", "title", "url", "snippet", "summary", "source", "source_name", "published_date", "as_of",
                  "confidence", "type", "kind", "reliability", "quality", "currency", "unit", "period", "period_end", "frequency", "price_basis", "dividends_included",
                  "market_session", "source_timestamp", "source_time_precision", "source_time_status", "metadata", "meta", "limitations", "subject_binding"}
_PROVENANCE_FIELDS = ("url", "link", "source_url", "source", "source_name", "publisher", "provider")
_PROVENANCE_CONTAINERS = ("sources", "news", "articles", "results", "filings", "evidence", "items", "transcripts",
                          "data", "quote", "document", "structured_data", "result", "output")
_LEDGER_KINDS = {"quote": "price_snapshot", "series": "price_history", "table": "fundamental_snapshot",
                 "news": "news_context", "document": "document_context", "computation": "computation", "chart": "chart"}
_DEFAULT_TTL_SECONDS = 12 * 3600
_KIND_TTL_SECONDS = {"quote": 900, "news": 1800}


def fact_metadata_preview(metadata: dict) -> dict:
    """保留财务口径及差分输入，不重复嵌套的申报全文。"""
    fields = {"unit", "concept", "period_start", "period_end", "filed", "form", "accession",
              "reporting_basis", "derivation", "derived_from", "capital_expenditures_concept"}
    result = {}
    for metric, fact in metadata.items():
        if not isinstance(fact, dict):
            continue
        item = {key: value for key, value in fact.items() if key in fields and value is not None}
        if fact.get("derivation_inputs"):
            item["derivation_inputs"] = [{key: source[key] for key in ("metric", "value", "unit", "period_start", "period_end") if key in source}
                for source in fact["derivation_inputs"] if isinstance(source, dict)]
        result[metric] = item
    return result


_EXHIBITS_CHUNK_CHARS = 16000


def _split_exhibit_chunks(text: str, max_chars: int = _EXHIBITS_CHUNK_CHARS) -> list[str]:
    """不超过 16,000 字符保持单行；超长公告按换行符自然分片，避免劈断财务表格行。"""
    if len(text) <= max_chars:
        return [text]
    chunks: list[str] = []
    start = 0
    total = len(text)
    while start < total:
        end = min(total, start + max_chars)
        if end < total:
            split_at = text.rfind("\n", start + max_chars // 2, end)
            if split_at > start:
                end = split_at + 1
        chunks.append(text[start:end])
        start = end
    return chunks


def _rows_with_context(rows: list[dict], payload: dict, table: str | None = None) -> list[dict]:
    context = {key: payload[key] for key in _ROW_CONTEXT if key in payload}
    if table:
        context["source_table"] = table
    return deepcopy([{**context, **row} for row in rows])


def _companyfacts_rows(payload: dict) -> list[dict]:
    periods = payload.get("period_ends") or payload.get("periods") or []
    labels = payload.get("periods") or periods
    metrics = {key: payload[key] for key in _SEC_METRICS if key in payload}
    if not periods or not metrics:
        return []
    metadata = payload.get("fact_metadata") or {}
    # 平行数组只按原始下标对齐；缺值保留 None，不截短、不补零，也不混用各指标单位。
    if (len(labels) != len(periods)
            or any(not isinstance(values, list) or len(values) != len(periods) for values in metrics.values())
            or any(not isinstance(values, list) or len(values) != len(periods) for values in metadata.values())):
        raise DatasetRowsError("dataset_columns_misaligned", "财报指标与财期数量不一致，无法可靠对齐；请回读原始资料。")
    rows = [{"period": labels[index], "period_end": period,
             **{key: values[index] for key, values in metrics.items()},
             "fact_metadata": {key: values[index] for key, values in metadata.items()}}
            for index, period in enumerate(periods)]
    fiscal_context = payload.get("latest_filing_fiscal_context")
    if isinstance(fiscal_context, dict):
        for row in rows:
            if row["period_end"] == fiscal_context.get("period_end"):
                row["fiscal_context"] = deepcopy(fiscal_context)
    return _rows_with_context(rows, payload, "companyfacts")


def _locked(method):
    @wraps(method)
    def call(self, *args, **kwargs):
        with self._lock:
            return method(self, *args, **kwargs)
    return call


def _parent_refs(inputs: dict) -> list[str]:
    refs = []
    for key in ("dataset_refs", "handles", "input_refs", "data_refs", "dataset_ref", "handle", "data_ref"):
        value = inputs.get(key)
        refs.extend([value] if isinstance(value, str) else value if isinstance(value, list) else [])
    return list(dict.fromkeys(ref for ref in refs if isinstance(ref, str)))


class RunData:
    def __init__(self, owner: str, session_id: str, run_id: str, query: str, *, require_artifact_publication: bool = False):
        self.owner, self.session_id, self.run_id, self.query = owner, session_id, run_id, query
        self._require_artifact_publication = require_artifact_publication
        self.source_aliases: dict[str, str] = {}
        self.handle_aliases: dict[str, str] = {}
        self._source_identities: dict[str, str] = {}
        self._next_source_number = 1
        self._lock = RLock()
        self._save_lock = Lock()
        self._mutation_version = 0
        self._saved_version = 0
        self.records: dict[str, dict] = {}
        self.current_derived_handles: set[str] = set()
        self.record_expires_at: dict[str, float] = {}
        self.sources: dict[str, dict] = {}
        self._source_links: dict[str, list[str]] = {}
        self.artifacts: list[dict] = []
        self.artifact_meta: dict[str, dict] = {}
        self._published: dict[str, dict] = {}
        self.prior_artifacts: list[dict] = []
        self.steps: list[dict] = []
        self.results: dict[str, dict] = {}
        self.storage_dir = Path(os.getenv("FINSIGHT_ARTIFACT_DIR", str(Path(__file__).resolve().parents[2] / "data/agent_artifacts")))

    @property
    def needs_save(self) -> bool:
        with self._lock:
            return self._mutation_version > self._saved_version

    @_locked
    def add_artifact(self, artifact: dict, *, owner_agent_id: str = "root", turn_index: int = 0,
                     call_index: int = 0, lifecycle: Literal["staged", "published", "superseded", "discarded"] = "staged",
                     replaces_artifact_id: str | None = None) -> bool:
        artifact_id = artifact["artifact_id"]
        previous = self.artifact_meta.get(replaces_artifact_id)
        if previous and replaces_artifact_id != artifact_id and previous["lifecycle"] != "superseded":
            previous["lifecycle"] = "superseded"
            self._published.pop(replaces_artifact_id, None)
            self._mutation_version += 1
        if artifact_id in self.artifact_meta:
            return False
        self.artifacts.append(artifact)
        self.artifact_meta[artifact_id] = {"owner_agent_id": owner_agent_id, "turn_index": turn_index,
            "call_index": call_index, "lifecycle": lifecycle, "supersedes": replaces_artifact_id}
        if lifecycle == "published":
            self._published[artifact_id] = artifact
        self._mutation_version += 1
        return True

    @_locked
    def placeable_artifacts(self) -> dict[str, dict]:
        return {item["artifact_id"]: item for item in self.artifacts
                if self.artifact_meta[item["artifact_id"]]["lifecycle"] in {"staged", "published"}}

    @_locked
    def mark_artifact_published(self, artifact_id: str) -> None:
        meta = self.artifact_meta.get(artifact_id)
        if meta and meta["lifecycle"] == "staged":
            self._published[artifact_id] = self.placeable_artifacts()[artifact_id]
            meta["lifecycle"] = "published"
            self._mutation_version += 1

    @_locked
    def published_artifacts(self) -> list[dict]:
        return list(self._published.values())

    @_locked
    def fallback_stageable_artifacts(self, owner_agent_id: str = "root") -> list[dict]:
        def position(item):
            meta = self.artifact_meta[item["artifact_id"]]
            return meta["turn_index"], meta["call_index"]

        staged = []
        for item in self.artifacts:
            meta = self.artifact_meta[item["artifact_id"]]
            if meta["owner_agent_id"] == owner_agent_id and meta["lifecycle"] == "staged":
                staged.append(item)
        return sorted(staged, key=position)

    @_locked
    def artifact_draft(self) -> RunData:
        """渲染和修订共享只读资料，独立记录产物及替代关系，避免提前改动已发布版本。"""
        draft = copy(self)
        draft.artifacts = self.artifacts.copy()
        draft.artifact_meta = deepcopy(self.artifact_meta)
        draft._published = self._published.copy()
        return draft

    @_locked
    def commit_artifact_revision(self, draft: RunData, artifact_ids: list[str]) -> None:
        available = draft.placeable_artifacts()
        published = {key: available[key] for key in artifact_ids}
        for key, meta in draft.artifact_meta.items():
            if key in published:
                meta["lifecycle"] = "published"
            elif meta["lifecycle"] == "published":
                meta["lifecycle"] = "discarded"
        self.artifacts, self.artifact_meta, self._published = draft.artifacts, draft.artifact_meta, published
        self._mutation_version += 1

    @_locked
    def record(self, tool: str, inputs: dict, output: Any, *, status: str = "success", envelope=None, kind: str | None = None) -> str:
        # 财务空值和NumPy标量必须能进入标准JSON/JSONB；缺失不伪装成0。
        output = json.loads(dumps(output), parse_constant=lambda _value: None)
        declaration = None
        if envelope is not None:
            from .envelope import ToolResult
            declaration = ToolResult.model_validate(envelope).model_dump(mode="json", exclude={"data"})
            kind = declaration["kind"]
            if declaration["kind"] == "control":
                status = "control"
            elif status == "success" and declaration["status"] != "ok":
                status = "empty" if declaration["status"] == "empty" else "unavailable"
        elif kind == "control":
            status = "control"
        elif status == "success" and isinstance(output, dict):
            declared_status = output.get("status")
            if declared_status in {"error", "failed", "unavailable", "empty"}:
                status = "empty" if declared_status == "empty" else "unavailable"
        identity = {"tool": tool, "inputs": dict(inputs), "output": output, "status": status}
        # 来源声明不改变原始资料句柄；同一份原始资料只分配一个句柄。
        ref = "h_" + hashlib.sha256(dumps(identity).encode()).hexdigest()[:18]
        record = dict(identity)
        if declaration is not None:
            record["envelope"] = declaration
        if kind is not None:
            record["kind"] = kind
        existing = ref in self.records
        resolved_kind = kind or TOOL_KINDS.get(tool)
        derived = resolved_kind in {"computation", "chart"} or tool == "render_table"
        if existing and (declaration is None or self.records[ref].get("envelope") == declaration):
            if derived and status == "success":
                self.current_derived_handles.add(ref)
            return ref
        encoded = dumps(record)
        if len(encoded.encode()) > 5_000_000:
            raise ValueError("tool_result_too_large")
        if sum(len(dumps(row)) for key, row in self.records.items() if key != ref) + len(encoded) > 20_000_000:
            raise ValueError("run_data_budget_exhausted")
        if not existing:
            ttl = _KIND_TTL_SECONDS.get(resolved_kind, _DEFAULT_TTL_SECONDS)
            self.records[ref] = record
            self.record_expires_at[ref] = time.time() + ttl
            step = {"id": ref, "kind": "tool", "name": tool, "inputs": inputs, "task_ids": ["research"]}
            self.steps.append(step)
            self.results[ref] = {"output": output, "status": status}
            self._mutation_version += 1
        else:
            mutated = False
            if "envelope" not in self.records[ref]:
                self.records[ref]["envelope"] = declaration
                mutated = True
            if kind is not None and "kind" not in self.records[ref]:
                self.records[ref]["kind"] = kind
                mutated = True
            if mutated:
                self._mutation_version += 1
        if derived and status == "success":
            self.current_derived_handles.add(ref)
        if status != "success" or output is None or output == "" or output == [] or output == {}:
            return ref
        parents = _parent_refs(inputs)
        declared_refs = [
            sid for value in (inputs.get("source_refs"), output.get("source_refs") if isinstance(output, dict) else None)
            if isinstance(value, list) for sid in value if isinstance(sid, (str, int))]
        inherited = [sid for parent in parents for sid in self.source_refs(parent)]
        inherited.extend(self.source_aliases.get(str(sid), str(sid)) for sid in declared_refs)
        if inherited:
            updated_links = list(dict.fromkeys(
                sid for sid in [*self._source_links.get(ref, []), *inherited] if sid in self.sources))
            if updated_links != self._source_links.get(ref, []):
                self._source_links[ref] = updated_links
                self._mutation_version += 1
        if parents or declared_refs or kind == "computation" or tool in {"run_analysis_code", "run_python"}:
            # 计算结果只能继承声明的输入来源，不能把结果内容变成新的金融出处。
            return ref
        if declaration is not None:
            for source in declaration["sources"]:
                item = {key: value for key, value in source.items() if value is not None}
                if item.get("publisher"):
                    item["source_name"] = item["publisher"]
                    item["source"] = item["publisher"]
                if item.get("published_at"):
                    item["published_date"] = item["published_at"]
                self.add_source(item, ref)
        # 只读取协议对象，原文中的链接、数字和公司名不参与账本生成。
        self._extract_declared_sources(output, ref)
        self._complete_source_metadata(ref)
        return ref

    def _extract_declared_sources(self, value: Any, ref: str, depth: int = 0) -> None:
        if depth > 6:
            return
        if isinstance(value, dict):
            if any(value.get(key) for key in _PROVENANCE_FIELDS):
                item = dict(value)
                if item.get("published_at") and not item.get("published_date"):
                    item["published_date"] = item["published_at"]
                self.add_source(item, ref)
            for key in _PROVENANCE_CONTAINERS:
                if isinstance(value.get(key), (dict, list)):
                    self._extract_declared_sources(value[key], ref, depth + 1)
            metadata = value.get("fact_metadata")
            if isinstance(metadata, dict):
                for facts in metadata.values():
                    if isinstance(facts, (dict, list)):
                        self._extract_declared_sources(facts, ref, depth + 1)
        elif isinstance(value, list):
            for item in value[:100]:
                if isinstance(item, (dict, list)):
                    self._extract_declared_sources(item, ref, depth + 1)

    @_locked
    def add_source(self, item: dict, ref: str) -> str:
        from .diagnostics import clean_text, safe_preview
        item = dict(item)
        if item.get("published_at") and not item.get("published_date"):
            item["published_date"] = item["published_at"]
        if isinstance(item.get("publisher"), str):
            item.setdefault("source_name", item["publisher"])
            item.setdefault("source", item["publisher"])
        def _subject_of(obj: Any) -> str:
            if not isinstance(obj, dict):
                return ""
            for container in (obj, obj.get("metadata"), obj.get("meta"), obj.get("quote"), obj.get("data")):
                if not isinstance(container, dict):
                    continue
                for field in ("ticker", "symbol", "subject"):
                    raw_val = container.get(field)
                    if isinstance(raw_val, str) and raw_val.strip():
                        return raw_val.strip().upper()
            return ""

        url = item.get("url") or item.get("link") or item.get("source_url")
        identity = str(url or item.get("source_id") or ref)
        curr_record = self.records.get(ref) if isinstance(getattr(self, "records", None), dict) else None
        is_quote_record = isinstance(curr_record, dict) and (
            curr_record.get("kind") == "quote"
            or curr_record.get("tool") in {"get_stock_price", "get_quote"}
            or item.get("kind") == "quote"
        )
        curr_subj = _subject_of(item) or (
            _subject_of(curr_record.get("output")) if isinstance(curr_record, dict) else ""
        ) or (
            _subject_of(curr_record.get("inputs")) if isinstance(curr_record, dict) else ""
        )
        source_id = self._source_identities.get(identity)
        if source_id is not None and url and is_quote_record:
            prev_entry = self.sources.get(source_id, {})
            prev_ref = prev_entry.get("data_ref")
            if prev_ref and prev_ref != ref:
                prev_record = self.records.get(prev_ref) if isinstance(getattr(self, "records", None), dict) else None
                prev_subj = _subject_of(prev_entry) or (
                    _subject_of(prev_record.get("output")) if isinstance(prev_record, dict) else ""
                ) or (
                    _subject_of(prev_record.get("inputs")) if isinstance(prev_record, dict) else ""
                )
                if curr_subj and prev_subj and curr_subj != prev_subj:
                    identity = f"{identity}#subject:{curr_subj}"
                    source_id = self._source_identities.get(identity)
                # 续研时同一 URL 的同一标的若产生新报价快照（不同 data_ref），拆分来源避免旧快照屏蔽新报价事实。
                if source_id is not None and self.sources.get(source_id, {}).get("data_ref") not in (None, ref):
                    identity = f"{identity}#ref:{ref}"
                    source_id = self._source_identities.get(identity)
        if source_id is None:
            source_id = str(self._next_source_number)
            self._next_source_number += 1
            self._source_identities[identity] = source_id
        # 引用账本只保存来源投影；完整行情/财报仍由data_ref回读，不能在每个引用里复制整张表。
        citation = {key: item[key] for key in ("source", "source_name", "published_date", "as_of", "confidence", "type", "kind",
                    "reliability", "quality", "currency", "unit", "period", "period_end", "frequency", "price_basis", "dividends_included",
                    "market_session", "source_timestamp", "source_time_precision", "source_time_status", "subject_binding") if key in item}
        if item.get("limitations"):
            citation["limitations"] = safe_preview(item["limitations"], max_chars=1200)
        previous = {key: value for key, value in self.sources.get(source_id, {}).items() if key in _SOURCE_FIELDS}
        if previous.get("subject_binding") == "unverified":
            citation["subject_binding"] = "unverified"
        title = item.get("title") or item.get("headline") or previous.get("title") or item.get("source") or "工具证据"
        for key in ("metadata", "meta"):
            if isinstance(item.get(key), dict):
                previous_meta = previous.get(key) if isinstance(previous.get(key), dict) else {}
                citation[key] = {**previous_meta, **safe_preview(item[key], max_chars=3000)}
                if "subject_binding" in item[key]:
                    citation[key]["subject_binding"] = item[key]["subject_binding"]
                if previous_meta.get("subject_binding") == "unverified" or previous.get("subject_binding") == "unverified":
                    citation[key]["subject_binding"] = "unverified"
            elif previous.get("subject_binding") == "unverified" and isinstance(previous.get(key), dict):
                citation[key] = {**previous[key], "subject_binding": "unverified"}
        snippet = item.get("snippet") or item.get("summary") or item.get("content")
        if isinstance(snippet, str):
            citation["snippet"] = clean_text(snippet, 1500)
        updated = {**previous, **citation, "source_id": source_id, "title": clean_text(str(title), 300),
                   "url": clean_text(url, 4096) if isinstance(url, str) and url.startswith(("http://", "https://")) else None,
                   "data_ref": previous.get("data_ref", ref)}
        links = self._source_links.setdefault(ref, [])
        if source_id in links and self.sources.get(source_id) == updated:
            return source_id
        self.sources[source_id] = updated
        if source_id not in links:
            links.append(source_id)
        self._mutation_version += 1
        return source_id

    def _complete_source_metadata(self, ref: str) -> None:
        """同一次工具的无链接摘要继承其唯一真实出处，并保留输入参数供用户核对。"""
        record = self.records[ref]
        entries = [self.sources[sid] for sid in self._source_links.get(ref, [])]
        linked = [source for source in entries if source.get("url")]
        urls = {source["url"] for source in linked}
        output = record["output"]
        inputs = {key: value for key, value in record["inputs"].items()
                  if key in {"ticker", "period", "interval", "operation", "window", "frequency", "limit"}}
        metadata = {"tool": record["tool"], "parameters": inputs}
        kind = record.get("kind") or TOOL_KINDS.get(record["tool"])
        if kind is not None:
            metadata["tool_kind"] = kind
        fields = ("as_of", "observed_at", "currency", "unit", "period", "frequency", "price_basis", "dividends_included",
                  "market_session", "source_timestamp", "source_time_precision", "source_time_status", "source_latest_filed")
        if isinstance(output, dict):
            if output.get("derived_fields"):
                from .diagnostics import safe_preview
                metadata["derived_fields"] = safe_preview(output["derived_fields"], max_chars=1200)
            for payload in [output, *[output[key] for key in ("data", "quote", "structured_data") if isinstance(output.get(key), dict)]]:
                for key in fields:
                    if key in payload:
                        metadata[key] = payload[key]
            if not metadata.get("as_of") and metadata.get("source_timestamp"):
                metadata["as_of"] = metadata["source_timestamp"]
            for key in ("period_ends", "periods", "column_units"):
                if key in output:
                    metadata[key] = output[key]
            if isinstance(output.get("method"), dict):
                from .diagnostics import safe_preview
                metadata["method"] = safe_preview({key: value for key, value in output["method"].items()
                    if key not in {"code", "code_hash", "input_hash"}}, max_chars=1600)
        for source in entries:
            if isinstance(output, dict):
                from .diagnostics import safe_preview
                output_unverified = output.get("subject_binding") == "unverified" or any(
                    isinstance(output.get(k), dict) and output[k].get("subject_binding") == "unverified"
                    for k in ("metadata", "meta")
                )
                for key in ("metadata", "meta"):
                    if isinstance(output.get(key), dict):
                        shared = safe_preview(output[key], max_chars=3000)
                        previous = source.get(key) if isinstance(source.get(key), dict) else {}
                        source[key] = {**shared, **previous}
                        if output_unverified or previous.get("subject_binding") == "unverified" or source.get("subject_binding") == "unverified":
                            source[key]["subject_binding"] = "unverified"
                if output_unverified or any(
                    isinstance(source.get(k), dict) and source[k].get("subject_binding") == "unverified"
                    for k in ("metadata", "meta")
                ):
                    source["subject_binding"] = "unverified"
            source["metadata"] = {**metadata, **(source.get("metadata") or {})}
            if source.get("subject_binding") == "unverified":
                source["metadata"]["subject_binding"] = "unverified"
            if not source.get("kind"):
                source["kind"] = "company_profile" if record["tool"] in {"get_company_info", "get_company_profile"} else _LEDGER_KINDS.get(kind, "unknown")
            source.setdefault("type", "tool")
            for key in fields:
                if key in source["metadata"] and source.get(key) is None:
                    source[key] = source["metadata"][key]
            provided_source = output.get("source") or output.get("provider") if isinstance(output, dict) else None
            if isinstance(provided_source, str) and provided_source:
                from .diagnostics import clean_text
                if not source.get("source_name") or source["source_name"] == record["tool"]:
                    source["source_name"] = clean_text(provided_source, 160)
                if not source.get("source") or source["source"] == record["tool"]:
                    source["source"] = clean_text(provided_source, 160)
            if not source.get("url") and len(urls) == 1:
                origin = linked[0]
                source["url"] = origin["url"]
                for key in ("source", "source_name", "as_of", "published_date", "currency", "unit", "price_basis", "dividends_included"):
                    if origin.get(key) is not None and (not source.get(key) or source.get(key) == record["tool"]):
                        source[key] = origin[key]
            from .evidence_facts import extract_structured_facts_from_record, is_unverified_source
            if not is_unverified_source(source) and source.get("data_ref") == ref:
                extracted_facts = extract_structured_facts_from_record(
                    record,
                    data_ref=ref,
                    run_id=self.run_id,
                    source_id=str(source.get("source_id") or ""),
                    target_source=source,
                    restrict_to_source=len(entries) > 1,
                )
                if extracted_facts:
                    source["metadata"]["structured_facts"] = extracted_facts
                elif "structured_facts" in source["metadata"] and len(entries) > 1:
                    source["metadata"].pop("structured_facts", None)

    def read(self, data_ref: str, offset: int = 0, max_chars: int = 6000) -> dict:
        if data_ref not in self.records:
            raise ValueError("dataset_not_found_in_this_run")
        raw = dumps(self.records[data_ref])
        offset, max_chars = max(0, offset), max(100, min(max_chars, 8000))
        return {"data_ref": data_ref, "offset": offset, "total_chars": len(raw),
                "content": raw[offset:offset + max_chars], "next_offset": min(len(raw), offset + max_chars),
                "has_more": offset + max_chars < len(raw)}

    def rows(self, ref: str, table: str | None = None) -> list[dict]:
        if ref not in self.records:
            raise ValueError("dataset_not_found_in_this_run")
        if table is not None and not isinstance(table, str):
            raise DatasetRowsError("dataset_table_invalid", "数据表名称必须是字符串。")
        record = self.records[ref]
        if table == "exhibits" and record["tool"] in {"get_sec_filings", "get_sec_material_events"}:
            # 两份长附件合在申报行里可能超出整页预算；超长附件（>16000 字符）按自然换行分片展开，确保后半段分部表可逐片回读。
            payload = record["output"]
            filings = payload.get("filings") if isinstance(payload, dict) else None
            exhibits = []
            for filing in filings or []:
                if filing.get("content_read") is not True:
                    continue
                for exhibit in filing.get("exhibits") or []:
                    if exhibit.get("content_read") is not True or not exhibit.get("body"):
                        continue
                    chunks = _split_exhibit_chunks(str(exhibit["body"]))
                    total_chunks = len(chunks)
                    for idx, chunk in enumerate(chunks):
                        exhibits.append({
                            "filing_date": filing.get("filing_date"),
                            "accession_number": filing.get("accession_number"),
                            "source_url": exhibit.get("source_url") or exhibit.get("url"),
                            "chunk_index": idx,
                            "chunk_count": total_chunks,
                            "body": chunk,
                            "body_truncated": bool(exhibit.get("body_truncated")) if idx == total_chunks - 1 else False,
                            "parent_filing_url": filing.get("filing_url"),
                        })
            if not exhibits:
                raise DatasetRowsError("dataset_table_unavailable", "当前申报中没有已读附件。")
            return _rows_with_context(exhibits, payload, table)
        if record["tool"] == "run_analysis_code":
            # 用户代码允许命名结果表，但多张表不能靠字典顺序猜测或混合。
            tables = {}

            def collect(value, path="", depth=0):
                if isinstance(value, list) and value and all(isinstance(row, dict) for row in value):
                    tables[path or "rows"] = value
                elif isinstance(value, dict) and depth < 6:
                    for key, child in value.items():
                        if key not in {"method", "sources", "source_refs", "fact_metadata"}:
                            collect(child, f"{path}.{key}" if path else key, depth + 1)

            collect(record["output"])
            if table is not None:
                if table not in tables:
                    raise DatasetRowsError("dataset_table_unavailable", "找不到指定的数据表，请从 available_tables 选择。", available_tables=list(tables))
                return deepcopy(tables[table])
            if len(tables) > 1:
                raise DatasetRowsError("dataset_table_required", "计算结果有多张表，请用 table 指定要画图或分析的那一张。",
                                       available_tables=list(tables), required_parameters=["table"])
            return deepcopy(next(iter(tables.values()), []))

        def find(value, selected=table):
            if isinstance(value, list) and value and all(isinstance(row, dict) for row in value):
                if selected is not None:
                    raise DatasetRowsError("dataset_table_unavailable", "指定的数据表不存在，请回读资料中的表名。")
                return deepcopy(value)
            if isinstance(value, dict):
                if value.get("source") == "sec_companyfacts":
                    if selected not in (None, "companyfacts"):
                        raise DatasetRowsError("dataset_table_unavailable", "SEC 财报可选择 companyfacts 表。",
                                               available_tables=["companyfacts"])
                    return _companyfacts_rows(value)
                tables = [key for key in _EARNINGS_TABLES if isinstance(value.get(key), list)]
                if tables:
                    available = [key for key in tables if value[key]]
                    if selected is None and len(available) > 1:
                        raise DatasetRowsError("dataset_table_required", "盈利预期包含不同口径的数据表，请用 parameters.table 选择一张表。",
                                               available_tables=available, required_parameters=["table"])
                    chosen = selected or (available[0] if available else None)
                    if chosen is None:
                        return []
                    if chosen not in tables:
                        raise DatasetRowsError("dataset_table_unavailable", "指定的数据表不存在，请从 available_tables 选择。",
                                               available_tables=available)
                    return _rows_with_context(find(value[chosen], None), value, chosen)
                if selected in _ROW_KEYS and selected in value:
                    return _rows_with_context(find(value[selected], None), value, selected)
                for key in _ROW_KEYS:
                    if key in value:
                        rows = find(value[key], selected)
                        if rows:
                            return _rows_with_context(rows, value)
            return []
        return find(record["output"])

    def source_refs(self, data_ref: str) -> list[str]:
        """按首次访问顺序收集来源，共享祖先只展开一次。"""
        pending = [data_ref]
        visited = set()
        sources = {}
        while pending:
            ref = pending.pop()
            ref = self.handle_aliases.get(ref, ref)
            if ref in visited:
                continue
            visited.add(ref)
            for source_id in self._source_links.get(ref, ()):
                sources[source_id] = None
            inputs = self.records.get(ref, {}).get("inputs", {})
            pending.extend(reversed(_parent_refs(inputs)))
        return list(sources)

    @_locked
    def snapshot(self) -> dict:
        # 正式回答按放置顺序续研；直接使用绘图函数的旧调用方没有发布轮。
        artifacts = self.published_artifacts()
        if not self._require_artifact_publication and not artifacts:
            artifacts = self.fallback_stageable_artifacts()
        snapshot = {"records": self.records, "sources": self.sources, "artifacts": artifacts,
                         "prior_artifacts": self.prior_artifacts,
                         "source_links": self._source_links, "record_expires_at": self.record_expires_at}
        snapshot.update(reference_style="integer", source_aliases=self.source_aliases,
                        handle_aliases=self.handle_aliases, source_identities=self._source_identities,
                        next_source_number=self._next_source_number)
        return deepcopy(snapshot)

    def _path(self, run_id: str) -> Path:
        scope = hashlib.sha256((self.owner + ":" + self.session_id).encode()).hexdigest()[:32]
        return self.storage_dir / scope / (hashlib.sha256(run_id.encode()).hexdigest()[:32] + ".json")

    def save(self, force: bool = False) -> None:
        with self._save_lock:
            path = self._path(self.run_id)
            with self._lock:
                version = self._mutation_version
                if not force and version == self._saved_version and path.is_file():
                    return
                expires_at = max(self.record_expires_at.values(), default=time.time() + _DEFAULT_TTL_SECONDS)
                snapshot = self.snapshot()
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "format": "finsight-run-data.v1",
                "owner": self.owner,
                "session_id": self.session_id,
                "run_id": self.run_id,
                "expires_at": expires_at,
                **snapshot,
            }
            encoded = dumps(payload)
            self.cleanup_expired()
            current_size = path.stat().st_size if path.exists() else 0
            used = sum(candidate.stat().st_size for candidate in self.storage_dir.glob("*/*.json") if candidate.is_file())
            maximum = max(16, int(os.getenv("FINSIGHT_ARTIFACT_CACHE_MAX_MB", "512"))) * 1024 * 1024
            if used - current_size + len(encoded.encode("utf-8")) > maximum:
                raise OSError("artifact_cache_capacity_exceeded")
            temporary = path.with_suffix("." + uuid.uuid4().hex[:8] + ".tmp")
            try:
                temporary.write_text(encoded, encoding="utf-8")
                os.replace(temporary, path)
            finally:
                temporary.unlink(missing_ok=True)
            with self._lock:
                self._saved_version = version

    def cleanup_expired(self) -> int:
        """只清理本运行时标记、已过期且位于缓存根内的文件，不接触历史/报告/数据库。"""
        root = self.storage_dir.resolve()
        count = 0
        for path in self.storage_dir.glob("*/*.json"):
            if (not re.fullmatch(r"[0-9a-f]{32}\.json", path.name) or path.is_symlink()
                    or not path.resolve().is_relative_to(root) or time.time() - path.stat().st_mtime < 12 * 3600):
                continue
            try:
                value = json.loads(path.read_text(encoding="utf-8"))
                if (isinstance(value, dict) and value.get("format") == "finsight-run-data.v1"
                        and value.get("expires_at", 0) < time.time()):
                    path.unlink()
                    count += 1
            except (OSError, ValueError, TypeError, RecursionError):
                continue
        return count

    def restore(self, parent_run_id: str) -> bool:
        try:
            path = self._path(parent_run_id)
            if not path.is_file() or path.stat().st_size > 30_000_000:
                return False
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                return False
            expiry = float(payload["expires_at"])
            if (payload.get("owner") != self.owner or payload.get("session_id") != self.session_id
                    or payload.get("run_id") != parent_run_id or not math.isfinite(expiry) or expiry <= time.time()):
                return False
            return self._restore_records(payload)
        except (OSError, ValueError, KeyError, TypeError, OverflowError, RecursionError):
            return False

    @_locked
    def _restore_records(self, payload: dict) -> bool:
        """只迁移已声明的引用字段；历史正文与原始金融数值不做替换。"""
        records = {}
        expiries = payload.get("record_expires_at") or {}
        for ref, record in (payload.get("records") or {}).items():
            declared = record.get("envelope") or record.get("output")
            status = declared.get("status") if isinstance(declared, dict) else None
            if (record.get("status") == "success" and status not in {"error", "failed", "unavailable", "empty"}
                    and float(expiries.get(ref, payload["expires_at"])) > time.time()):
                records[ref] = record
        handles = {ref: ref if ref.startswith("h_") else "h_" + (ref[8:] if ref.startswith("dataset_") else hashlib.sha256(ref.encode()).hexdigest()[:18])
                   for ref in records}
        linked_ids = {sid for ref, ids in (payload.get("source_links") or {}).items() if ref in records for sid in ids}
        sources = {str(sid): source for sid, source in (payload.get("sources") or {}).items()
                   if source.get("data_ref") in records or sid in linked_ids}
        numbered = payload.get("reference_style") == "integer"
        ids = {sid: sid if numbered else str(index) for index, sid in enumerate(sources, 1)}
        self._next_source_number = max(int(payload.get("next_source_number", 1)),
            max((int(sid) for sid in (payload.get("sources") or {})), default=0) + 1 if numbered else len(ids) + 1)
        self.source_aliases = {key: ids.get(value, value) for key, value in (payload.get("source_aliases") or {}).items()
                               if value in ids}
        self.source_aliases.update({key: value for key, value in ids.items() if key != value})
        self.handle_aliases = {key: handles.get(value, value) for key, value in (payload.get("handle_aliases") or {}).items()
                               if value in handles}
        self.handle_aliases.update({key: value for key, value in handles.items() if key != value})
        handle_fields = {"handle", "handles", "data_ref", "data_refs", "dataset_ref", "dataset_refs", "input_refs"}
        source_fields = {"source_id", "source_refs", "evidence_refs"}

        def references(value):
            if isinstance(value, list):
                return [references(item) for item in value]
            if not isinstance(value, dict):
                return value
            result = {}
            for key, item in value.items():
                mapping = handles if key in handle_fields else ids if key in source_fields else None
                if mapping is not None and isinstance(item, str):
                    result[key] = mapping.get(item, item)
                elif mapping is not None and isinstance(item, list):
                    result[key] = [mapping.get(entry, entry) if isinstance(entry, str) else entry for entry in item]
                else:
                    result[key] = references(item)
            return result

        self.records = {handles[ref]: references(record) for ref, record in records.items()}
        self.record_expires_at = {handles[ref]: float(expiries.get(ref, payload["expires_at"])) for ref in records}
        self.sources = {ids[sid]: references({key: value for key, value in source.items() if key in _SOURCE_FIELDS})
                        for sid, source in sources.items()}
        self._source_links = {handles[ref]: [ids[sid] for sid in links if sid in ids]
                              for ref, links in (payload.get("source_links") or {}).items() if ref in handles}
        self._source_identities = {identity: ids[sid] for identity, sid in (payload.get("source_identities") or {}).items()
                                   if sid in ids}
        for sid, source in self.sources.items():
            self._source_identities.setdefault(str(source.get("url") or source.get("data_ref")), sid)
        prior = {}
        for artifact in [*(payload.get("prior_artifacts") or []), *(payload.get("artifacts") or [])]:
            refs = artifact.get("dataset_refs") or []
            if artifact.get("kind") in {"chart", "table"} and refs and all(ref in handles for ref in refs):
                prior[artifact["artifact_id"]] = references({key: artifact[key] for key in
                    ("artifact_id", "kind", "title", "dataset_refs", "source_refs", "spec", "coverage", "method", "limitations") if key in artifact})
        self.prior_artifacts = list(prior.values())[-30:]
        if self.records:
            self._mutation_version += 1
        return bool(self.records)

