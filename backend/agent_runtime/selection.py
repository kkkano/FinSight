"""一次严格选区检查共用的授权范围和资料依赖图。"""
from __future__ import annotations

from urllib.parse import urldefrag

from .data import RunData, _parent_refs


def normalize_url(value) -> str:
    if not isinstance(value, str) or not value.strip():
        return ""
    return urldefrag(value.strip())[0].rstrip("/")


class SelectionScope:
    def __init__(self, context: dict, data: RunData, current_handles: set[str]):
        self.data = data
        self.current_handles = current_handles
        self.checked: dict[str, bool] = {}
        items = []
        if isinstance(context.get("selection"), dict):
            items.append(context["selection"])
        if isinstance(context.get("selections"), list):
            items.extend(item for item in context["selections"] if isinstance(item, dict))
        allowed_urls: set[str] = set()
        allowed_ids: set[str] = set()
        for item in items:
            normalized_url = normalize_url(item.get("url"))
            if normalized_url:
                allowed_urls.add(normalized_url)
            for key in ("id", "document_id"):
                raw_id = item.get(key)
                if isinstance(raw_id, str) and raw_id.strip():
                    allowed_ids.add(raw_id.strip())
        self.urls = allowed_urls
        self.ids = allowed_ids

    def _requirements(self, ref: str) -> bool | list[str]:
        """直接授权、拒绝，或要求所有上游资料都可见。"""
        record = self.data.records.get(ref)
        if record is None:
            return False
        inputs = record["inputs"] if isinstance(record.get("inputs"), dict) else {}
        document = inputs.get("document_id")
        if ref in self.ids or (isinstance(document, str) and document.strip() in self.ids):
            return True
        tool = record.get("tool")
        if tool in {"search_memory", "read_document"}:
            return False
        url = inputs.get("url")
        if isinstance(url, str) and url.strip():
            return normalize_url(url) in self.urls
        if record.get("kind") == "computation" or tool in {"run_analysis_code", "run_python"}:
            parents = _parent_refs(inputs)
            return parents if parents else ref in self.current_handles
        return any(
            normalize_url(self.data.sources[sid].get("url")) in self.urls
            for sid in self.data._source_links.get(ref, ()) if sid in self.data.sources
        )

    def allows(self, ref: str) -> bool:
        # 首次入栈先标记拒绝，遇到回边即拒绝该环。退出时再合并已检查的父节点。
        pending = [(ref, None)]
        while pending:
            handle, parents = pending.pop()
            if parents is not None:
                self.checked[handle] = all(self.checked[parent] for parent in parents)
                continue
            if handle in self.checked:
                continue
            requirement = self._requirements(handle)
            if isinstance(requirement, bool):
                self.checked[handle] = requirement
                continue
            self.checked[handle] = False
            pending.append((handle, requirement))
            pending.extend((parent, None) for parent in requirement)
        return self.checked[ref]
