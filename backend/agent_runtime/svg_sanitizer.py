"""纯白名单 XML 重建 SVG 消毒器与确定性金融数值绑定。

遵循最小信任原则：前置拦截 DTD/实体/样式表，使用 defusedxml 解析后从零重建静态节点树，
并对 `<use>` 环引用与指数展开、外部资源引用、复杂度预算与 `{{key}}` 数值绑定做严格校验。
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
import math
import re
from typing import Any
from xml.etree import ElementTree as ET

from defusedxml import DefusedXmlException
from defusedxml import ElementTree as DefusedET

SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"

MAX_SVG_BYTES = 64 * 1024
MAX_SVG_NODES = 800
MAX_SVG_DEPTH = 16
MAX_PATH_D_LENGTH = 16_000
MAX_USE_COUNT = 64
MAX_EXPANDED_NODES = 2_400
MIN_VIEWBOX_SIZE = 64.0
MAX_VIEWBOX_SIZE = 2400.0
MAX_VIOLATIONS = 20

ALLOWED_TAGS: frozenset[str] = frozenset({
    "svg", "g", "defs", "title", "desc",
    "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
    "text", "tspan",
    "linearGradient", "radialGradient", "stop",
    "marker", "clipPath", "mask", "pattern", "symbol", "use",
})

FORBIDDEN_TAG_HINTS: dict[str, str] = {
    "script": "禁止包含 <script> 脚本标签，请使用纯静态矢量图形。",
    "foreignObject": "禁止包含 <foreignObject>，请改用原生 <text>/<tspan> 与几何图形。",
    "iframe": "禁止嵌入 <iframe>。",
    "object": "禁止嵌入 <object>。",
    "embed": "禁止嵌入 <embed>。",
    "style": "禁止包含 <style> 标签，请直接在图形属性中使用语义变量（如 fill=\"var(--svg-fg)\"）。",
    "a": "禁止在 SVG 中包含 <a> 链接标签。",
    "image": "禁止在 SVG 中嵌入外部或内联 <image>。",
    "set": "禁止 SVG 声明式动画标签 <set>。",
    "handler": "禁止事件处理标签 <handler>。",
}

_COMMON_ATTRS: frozenset[str] = frozenset({
    "id", "class", "role", "aria-label", "aria-hidden",
    "transform", "opacity", "fill", "fill-opacity", "fill-rule",
    "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin",
    "stroke-dasharray", "stroke-dashoffset", "stroke-miterlimit",
    "clip-path", "mask", "marker-start", "marker-mid", "marker-end",
    "vector-effect", "paint-order", "shape-rendering", "text-rendering",
    "font-family", "font-size", "font-weight", "font-style", "letter-spacing",
    "text-anchor", "dominant-baseline", "alignment-baseline",
})

_TAG_ATTRS: dict[str, frozenset[str]] = {
    "svg": frozenset({"viewBox", "preserveAspectRatio"}),
    "g": frozenset(),
    "defs": frozenset(),
    "title": frozenset(),
    "desc": frozenset(),
    "path": frozenset({"d", "pathLength"}),
    "rect": frozenset({"x", "y", "width", "height", "rx", "ry"}),
    "circle": frozenset({"cx", "cy", "r"}),
    "ellipse": frozenset({"cx", "cy", "rx", "ry"}),
    "line": frozenset({"x1", "y1", "x2", "y2"}),
    "polyline": frozenset({"points"}),
    "polygon": frozenset({"points"}),
    "text": frozenset({"x", "y", "dx", "dy", "textLength", "lengthAdjust"}),
    "tspan": frozenset({"x", "y", "dx", "dy", "textLength", "lengthAdjust"}),
    "linearGradient": frozenset({"x1", "y1", "x2", "y2", "gradientUnits", "gradientTransform", "spreadMethod", "href"}),
    "radialGradient": frozenset({"cx", "cy", "r", "fx", "fy", "fr", "gradientUnits", "gradientTransform", "spreadMethod", "href"}),
    "stop": frozenset({"offset", "stop-color", "stop-opacity"}),
    "marker": frozenset({"viewBox", "refX", "refY", "markerWidth", "markerHeight", "orient", "markerUnits", "preserveAspectRatio"}),
    "clipPath": frozenset({"clipPathUnits"}),
    "mask": frozenset({"x", "y", "width", "height", "maskUnits", "maskContentUnits"}),
    "pattern": frozenset({"x", "y", "width", "height", "viewBox", "patternUnits", "patternContentUnits", "patternTransform", "preserveAspectRatio", "href"}),
    "symbol": frozenset({"viewBox", "preserveAspectRatio"}),
    "use": frozenset({"x", "y", "width", "height", "href"}),
}

_LOCAL_REF_RE = re.compile(r"^#[A-Za-z_][A-Za-z0-9_-]*$")
_ID_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*$")
_URL_CALL_RE = re.compile(r"url\s*\(([^)]*)\)", re.IGNORECASE)
_LOCAL_URL_RE = re.compile(r"^['\"]?#[A-Za-z_][A-Za-z0-9_-]*['\"]?$")
_FORBIDDEN_SCHEME_RE = re.compile(
    r"(?:https?:|data:|javascript:|vbscript:|file:|ftp:|//|expression\s*\()",
    re.IGNORECASE,
)
_PRE_CHECK_RE = re.compile(r"<!DOCTYPE|<!ENTITY|<\?xml-stylesheet", re.IGNORECASE)
_PLACEHOLDER_RE = re.compile(r"\{\{([A-Za-z_][A-Za-z0-9_.-]*)\}\}")
_NUMBER_RE = re.compile(r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$")
_UNBOUND_FINANCIAL_LITERAL_RE = re.compile(
    r"(?:"
    r"(?:US\$|HK\$|[$€£¥]|(?:USD|CNY|RMB|EUR|GBP|HKD)\s+)\s*[+-]?\d[\d,]*(?:\.\d+)?(?:\s*[万亿千百KMBTkmbt])?"
    r"|(?:[+-]\s*\d+(?:\.\d+)?|\d+\.\d+)\s*%"
    r"|\b\d+(?:\.\d+)?\s*(?:bps|bp|基点)\b"
    r"|(?:收盘价?|开盘价?|最高价?|最低价?|现价|报价|股价|目标价|均价|涨跌幅?|收益率|年化收益|最大回撤|回撤幅度?|市盈率|市净率|市值|营收|收入|净利润?|毛利率|净利率|通胀率|失业率|联邦基金利率|实际利率|EPS|P/E|PE|PB|ROE|ROA|RSI|MACD|VIX|MA\d{1,3})\s*[:：=≈]?\s*[+-]?\d[\d,]*(?:\.\d+)?(?:\s*[%万亿千百KMBT])?"
    r")",
    re.IGNORECASE,
)

_CURRENCY_SYMBOLS = {"USD": "$", "EUR": "€", "GBP": "£", "CNY": "¥", "RMB": "¥", "JPY": "¥", "HKD": "HK$"}


@dataclass(frozen=True)
class SvgViolation:
    code: str
    path: str
    detail: str

    def to_dict(self) -> dict[str, str]:
        return {"code": self.code, "path": self.path, "detail": self.detail}


@dataclass(frozen=True)
class SvgSanitizeResult:
    ok: bool
    svg: str | None = None
    view_box: str | None = None
    width: float | None = None
    height: float | None = None
    node_count: int = 0
    use_count: int = 0
    expanded_nodes: int = 0
    svg_bytes: int = 0
    violations: list[dict[str, str]] = field(default_factory=list)


def _split_tag(raw_tag: str) -> tuple[str | None, str]:
    if raw_tag.startswith("{"):
        ns, _, local = raw_tag[1:].partition("}")
        return ns, local
    return None, raw_tag


def _parse_viewbox(raw: str | None) -> tuple[str, float, float] | None:
    if not isinstance(raw, str):
        return None
    parts = [part for part in re.split(r"[\s,]+", raw.strip()) if part]
    if len(parts) != 4 or not all(_NUMBER_RE.fullmatch(part) for part in parts):
        return None
    nums = [float(part) for part in parts]
    if not all(math.isfinite(val) for val in nums):
        return None
    min_x, min_y, width, height = nums
    if not (MIN_VIEWBOX_SIZE <= width <= MAX_VIEWBOX_SIZE and MIN_VIEWBOX_SIZE <= height <= MAX_VIEWBOX_SIZE):
        return None
    formatted = " ".join(f"{val:g}" for val in (min_x, min_y, width, height))
    return formatted, width, height


def _interpolate_text(
    text: str | None,
    *,
    allow_placeholders: bool,
    resolved_bindings: Mapping[str, str],
    path: str,
    violations: list[SvgViolation],
    enforce_bound_financial_numbers: bool = False,
    used_placeholders: list[str] | None = None,
) -> str | None:
    if text is None:
        return text

    if allow_placeholders and enforce_bound_financial_numbers:
        static_without_placeholders = _PLACEHOLDER_RE.sub(" ", text)
        for literal_match in _UNBOUND_FINANCIAL_LITERAL_RE.finditer(static_without_placeholders):
            snippet = literal_match.group(0).strip()
            violations.append(SvgViolation(
                "svg_unbound_numeric_literal",
                path,
                f"检测到未绑定的金融数值字面量「{snippet}」；真实金融数值必须使用 {{{{key}}}} 占位符并经 bindings 绑定已授权资料句柄，概念示意图请移除具体数值。",
            ))

    if "{{" not in text:
        return text

    def replace(match: re.Match[str]) -> str:
        key = match.group(1)
        if not allow_placeholders:
            violations.append(SvgViolation(
                "svg_binding_invalid_location",
                path,
                f"数值占位符 {{{{{key}}}}} 仅允许出现在 <text> 或 <tspan> 文本中。",
            ))
            return match.group(0)
        if key not in resolved_bindings:
            violations.append(SvgViolation(
                "svg_binding_unresolved",
                path,
                f"未声明的数值占位符 {{{{{key}}}}}，请在 bindings 中绑定已授权资料句柄或改用概念性文字。",
            ))
            return match.group(0)
        if used_placeholders is not None:
            used_placeholders.append(key)
        return str(resolved_bindings[key])

    return _PLACEHOLDER_RE.sub(replace, text)


def _validate_attr_value(tag: str, attr: str, value: str, path: str, violations: list[SvgViolation]) -> bool:
    if attr == "href":
        if not _LOCAL_REF_RE.fullmatch(value.strip()):
            violations.append(SvgViolation(
                "svg_external_reference",
                f"{path}/@{attr}",
                "href 仅允许文档内部锚点（格式 #id），禁止外部链接或 data: URI。",
            ))
            return False
        return True
    if attr == "id":
        if not _ID_RE.fullmatch(value.strip()):
            violations.append(SvgViolation(
                "svg_invalid_attribute",
                f"{path}/@{attr}",
                "id 必须以字母或下划线开头，仅含字母、数字、下划线或短横线。",
            ))
            return False
        return True
    if _FORBIDDEN_SCHEME_RE.search(value):
        violations.append(SvgViolation(
            "svg_external_reference",
            f"{path}/@{attr}",
            f"属性 {attr} 包含禁止的外部链接、data/script 协议或动态表达式。",
        ))
        return False
    for url_match in _URL_CALL_RE.finditer(value):
        inner = url_match.group(1).strip()
        if not _LOCAL_URL_RE.fullmatch(inner):
            violations.append(SvgViolation(
                "svg_external_reference",
                f"{path}/@{attr}",
                f"属性 {attr} 中的 url(...) 仅允许引用文档内部锚点 url(#local-id)。",
            ))
            return False
    if tag == "path" and attr == "d" and len(value) > MAX_PATH_D_LENGTH:
        violations.append(SvgViolation(
            "svg_path_too_long",
            f"{path}/@d",
            f"单条 <path d> 长度 {len(value)} 超过上限 {MAX_PATH_D_LENGTH}，请简化路径或拆分为多张图。",
        ))
        return False
    return True


def _check_use_graph(root: ET.Element, violations: list[SvgViolation]) -> int:
    """检查 <use> 内部引用有效性、有向环以及展开后的有效绘制节点上限。"""
    id_map: dict[str, ET.Element] = {}
    for elem in root.iter():
        elem_id = elem.attrib.get("id")
        if elem_id:
            id_map[elem_id] = elem

    visiting: set[str] = set()
    memo: dict[int, int] = {}
    cycle_reported: set[str] = set()
    budget_exceeded = False

    def count_expanded(node: ET.Element) -> int:
        nonlocal budget_exceeded
        if budget_exceeded:
            return MAX_EXPANDED_NODES + 1
        key = id(node)
        if key in memo and not visiting:
            return memo[key]
        total = 1
        if node.tag == "use":
            href = (node.attrib.get("href") or "").strip()
            target_id = href[1:] if href.startswith("#") else ""
            if target_id not in id_map:
                violations.append(SvgViolation(
                    "svg_broken_use_ref",
                    f"//use[@href='{href}']",
                    f"<use> 引用的内部目标 {href} 不存在。",
                ))
                return total
            if target_id in visiting:
                if target_id not in cycle_reported:
                    cycle_reported.add(target_id)
                    violations.append(SvgViolation(
                        "svg_use_cycle",
                        f"//use[@href='{href}']",
                        f"检测到 <use> 循环引用（目标 #{target_id}），已拒绝。",
                    ))
                budget_exceeded = True
                return MAX_EXPANDED_NODES + 1
            visiting.add(target_id)
            total += count_expanded(id_map[target_id])
            visiting.remove(target_id)
            if total > MAX_EXPANDED_NODES:
                budget_exceeded = True
                return MAX_EXPANDED_NODES + 1
        for child in node:
            total += count_expanded(child)
            if total > MAX_EXPANDED_NODES:
                budget_exceeded = True
                return MAX_EXPANDED_NODES + 1
        if not visiting:
            memo[key] = total
        return total

    expanded = count_expanded(root)
    if expanded > MAX_EXPANDED_NODES and not cycle_reported:
        violations.append(SvgViolation(
            "svg_use_expansion_exceeded",
            "/svg",
            f"<use> 展开后的有效绘制节点数超过上限 {MAX_EXPANDED_NODES}，请减少嵌套复用。",
        ))
    return expanded


def sanitize_svg(
    raw_svg: str,
    *,
    resolved_bindings: Mapping[str, str] | None = None,
    enforce_bound_financial_numbers: bool = False,
    require_bindings_used: bool = False,
) -> SvgSanitizeResult:
    """解析并从零重建干净静态 SVG；失败时返回最多 20 条结构化违规供模型自修。"""
    violations: list[SvgViolation] = []
    if not isinstance(raw_svg, str) or not raw_svg.strip():
        return SvgSanitizeResult(
            ok=False,
            violations=[SvgViolation("svg_empty", "/", "svg 参数不能为空。").to_dict()],
        )

    raw_bytes = len(raw_svg.encode("utf-8"))
    if raw_bytes > MAX_SVG_BYTES:
        return SvgSanitizeResult(
            ok=False,
            svg_bytes=raw_bytes,
            violations=[SvgViolation(
                "svg_too_large",
                "/",
                f"SVG 源码 UTF-8 大小 {raw_bytes} 字节超过上限 {MAX_SVG_BYTES} 字节，请精简路径或拆图。",
            ).to_dict()],
        )

    if _PRE_CHECK_RE.search(raw_svg):
        return SvgSanitizeResult(
            ok=False,
            svg_bytes=raw_bytes,
            violations=[SvgViolation(
                "svg_forbidden_xml_declaration",
                "/",
                "禁止包含 <!DOCTYPE>、<!ENTITY> 或 <?xml-stylesheet> 声明。",
            ).to_dict()],
        )

    try:
        parsed_root = DefusedET.fromstring(raw_svg.strip())
    except (DefusedXmlException, ET.ParseError) as exc:
        return SvgSanitizeResult(
            ok=False,
            svg_bytes=raw_bytes,
            violations=[SvgViolation("svg_xml_parse_error", "/", f"SVG XML 解析失败：{exc}").to_dict()],
        )

    root_ns, root_local = _split_tag(parsed_root.tag)
    if root_local != "svg" or (root_ns not in (None, SVG_NS)):
        return SvgSanitizeResult(
            ok=False,
            svg_bytes=raw_bytes,
            violations=[SvgViolation("svg_invalid_root", "/", "根节点必须是 <svg>（可选默认 SVG 命名空间）。").to_dict()],
        )

    vb = _parse_viewbox(parsed_root.attrib.get("viewBox"))
    if vb is None:
        violations.append(SvgViolation(
            "svg_invalid_viewbox",
            "/svg/@viewBox",
            f"根 <svg> 必须提供合法 viewBox（宽高需在 {int(MIN_VIEWBOX_SIZE)}..{int(MAX_VIEWBOX_SIZE)} 之间）。",
        ))
        vb_str, vb_w, vb_h = None, None, None
    else:
        vb_str, vb_w, vb_h = vb

    bindings_map = dict(resolved_bindings or {})
    used_placeholders: list[str] = []
    node_count = 0
    use_count = 0
    seen_ids: set[str] = set()

    def rebuild(source: ET.Element, depth: int, path: str) -> ET.Element | None:
        nonlocal node_count, use_count
        if len(violations) >= MAX_VIOLATIONS:
            return None
        ns, local = _split_tag(source.tag)
        if depth > MAX_SVG_DEPTH:
            violations.append(SvgViolation(
                "svg_depth_exceeded",
                path,
                f"SVG 节点树深度超过上限 {MAX_SVG_DEPTH}，请减少嵌套层级。",
            ))
            return None
        if ns not in (None, SVG_NS):
            violations.append(SvgViolation(
                "svg_forbidden_namespace",
                path,
                f"禁止非 SVG 命名空间元素 <{local}>。",
            ))
            return None
        if local.lower().startswith("animate") or local in FORBIDDEN_TAG_HINTS:
            hint = FORBIDDEN_TAG_HINTS.get(local, f"禁止声明式动画标签 <{local}>，请绘制静态图解。")
            violations.append(SvgViolation("svg_forbidden_tag", path, hint))
            return None
        if local not in ALLOWED_TAGS:
            violations.append(SvgViolation(
                "svg_disallowed_tag",
                path,
                f"不允许使用标签 <{local}>，请改用标准静态 SVG 几何/文本标签。",
            ))
            return None

        node_count += 1
        if node_count > MAX_SVG_NODES:
            if node_count == MAX_SVG_NODES + 1:
                violations.append(SvgViolation(
                    "svg_node_limit_exceeded",
                    path,
                    f"SVG 节点总数超过上限 {MAX_SVG_NODES}，请精简构图或拆分为多张图。",
                ))
            return None
        if local == "use":
            use_count += 1
            if use_count > MAX_USE_COUNT:
                if use_count == MAX_USE_COUNT + 1:
                    violations.append(SvgViolation(
                        "svg_use_limit_exceeded",
                        path,
                        f"<use> 节点数超过上限 {MAX_USE_COUNT}。",
                    ))
                return None

        clean = ET.Element(local)
        allowed_for_tag = _COMMON_ATTRS | _TAG_ATTRS.get(local, frozenset())

        for raw_attr, raw_val in source.attrib.items():
            attr_ns, attr_local = _split_tag(raw_attr)
            # 规范化 xlink:href -> href；其余带未知命名空间属性一律拒绝
            if attr_ns == XLINK_NS and attr_local == "href":
                attr_name = "href"
            elif attr_ns is not None:
                violations.append(SvgViolation(
                    "svg_forbidden_attribute",
                    f"{path}/@{attr_local}",
                    f"禁止带非白名单命名空间的属性 {attr_local}。",
                ))
                continue
            else:
                attr_name = attr_local

            lower_attr = attr_name.lower()
            if lower_attr.startswith("on"):
                violations.append(SvgViolation(
                    "svg_forbidden_event_handler",
                    f"{path}/@{attr_name}",
                    f"禁止任何事件属性 {attr_name}。",
                ))
                continue
            if lower_attr == "style":
                violations.append(SvgViolation(
                    "svg_forbidden_style_attr",
                    f"{path}/@style",
                    "禁止内联 style 属性，请直接写标准展示属性（如 fill、stroke、font-size）。",
                ))
                continue
            # 根 <svg> 自动移除硬编码 width/height 以保证响应式缩放
            if local == "svg" and attr_name in {"width", "height"}:
                continue
            if attr_name not in allowed_for_tag:
                violations.append(SvgViolation(
                    "svg_disallowed_attribute",
                    f"{path}/@{attr_name}",
                    f"标签 <{local}> 不允许属性 {attr_name}。",
                ))
                continue

            val_str = str(raw_val)
            if not _validate_attr_value(local, attr_name, val_str, path, violations):
                continue
            if attr_name == "id":
                val_str = val_str.strip()
                if val_str in seen_ids:
                    violations.append(SvgViolation(
                        "svg_duplicate_id",
                        f"{path}/@id",
                        f"存在重复的 id=\"{val_str}\"，请确保文档内 id 唯一。",
                    ))
                    continue
                seen_ids.add(val_str)
            clean.attrib[attr_name] = val_str

        if local == "svg":
            clean.attrib["xmlns"] = SVG_NS
            if vb_str is not None:
                clean.attrib["viewBox"] = vb_str

        allow_ph = local in {"text", "tspan"}
        if source.text is not None:
            clean.text = _interpolate_text(
                source.text,
                allow_placeholders=allow_ph,
                resolved_bindings=bindings_map,
                path=path,
                violations=violations,
                enforce_bound_financial_numbers=enforce_bound_financial_numbers,
                used_placeholders=used_placeholders,
            )

        for idx, child in enumerate(source):
            _, child_local = _split_tag(child.tag)
            child_path = f"{path}/{child_local}[{idx}]"
            rebuilt_child = rebuild(child, depth + 1, child_path)
            if rebuilt_child is not None:
                if child.tail is not None:
                    rebuilt_child.tail = _interpolate_text(
                        child.tail,
                        allow_placeholders=allow_ph,
                        resolved_bindings=bindings_map,
                        path=path,
                        violations=violations,
                        enforce_bound_financial_numbers=enforce_bound_financial_numbers,
                        used_placeholders=used_placeholders,
                    )
                clean.append(rebuilt_child)

        return clean

    rebuilt_root = rebuild(parsed_root, 1, "/svg")
    if require_bindings_used and not used_placeholders:
        violations.append(SvgViolation(
            "svg_binding_unused",
            "/svg",
            "diagram_mode 为 data_annotated 时必须在 <text> 或 <tspan> 中实际引用已绑定的 {{key}} 占位符。",
        ))
    expanded_nodes = node_count
    if rebuilt_root is not None and not violations:
        expanded_nodes = _check_use_graph(rebuilt_root, violations)

    if violations or rebuilt_root is None:
        return SvgSanitizeResult(
            ok=False,
            view_box=vb_str,
            width=vb_w,
            height=vb_h,
            node_count=node_count,
            use_count=use_count,
            expanded_nodes=expanded_nodes,
            svg_bytes=raw_bytes,
            violations=[item.to_dict() for item in violations[:MAX_VIOLATIONS]],
        )

    serialized = ET.tostring(rebuilt_root, encoding="unicode", method="xml")
    out_bytes = len(serialized.encode("utf-8"))
    if out_bytes > MAX_SVG_BYTES:
        return SvgSanitizeResult(
            ok=False,
            view_box=vb_str,
            width=vb_w,
            height=vb_h,
            node_count=node_count,
            use_count=use_count,
            expanded_nodes=expanded_nodes,
            svg_bytes=out_bytes,
            violations=[SvgViolation(
                "svg_output_too_large",
                "/svg",
                f"插值重建后的 SVG 大小 {out_bytes} 字节超过上限 {MAX_SVG_BYTES} 字节。",
            ).to_dict()],
        )

    return SvgSanitizeResult(
        ok=True,
        svg=serialized,
        view_box=vb_str,
        width=vb_w,
        height=vb_h,
        node_count=node_count,
        use_count=use_count,
        expanded_nodes=expanded_nodes,
        svg_bytes=out_bytes,
        violations=[],
    )


def _format_bound_value(
    value: Any,
    *,
    fmt: str = "raw",
    decimals: int | None = None,
    currency: str | None = None,
) -> str:
    if value is None:
        return "—"
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return "—"
    if fmt == "raw":
        return str(value)
    if fmt == "date":
        return str(value)[:10]
    try:
        num = float(value)
    except (TypeError, ValueError):
        return str(value)
    if not math.isfinite(num):
        return "—"
    prec = 2 if decimals is None else max(0, min(6, int(decimals)))
    if fmt == "percent":
        # 若字段本身已是比例（绝对值 <= 1 且不是显式百分比），按常见比例格式化；显式大于 1 的数值按百分点保留。
        return f"{num * 100:.{prec}f}%" if abs(num) <= 1.0 else f"{num:.{prec}f}%"
    if fmt == "currency":
        symbol = _CURRENCY_SYMBOLS.get(str(currency or "").upper(), "")
        formatted = f"{num:,.{prec}f}"
        if symbol:
            return f"{symbol}{formatted}"
        return f"{formatted} {currency}".strip() if currency else formatted
    if fmt == "number":
        return f"{num:,.{prec}f}"
    return str(value)


def resolve_svg_bindings(
    data: Any,
    bindings: Mapping[str, Any] | None,
    *,
    allowed_handles: set[str] | None = None,
) -> tuple[dict[str, str], list[str], list[dict[str, str]]]:
    """根据已授权的 RunData 句柄确定性解析 SVG 数值绑定；缺失值统一渲染为 `—`，绝不补零。"""
    if not bindings:
        return {}, [], []
    resolved: dict[str, str] = {}
    handles_used: list[str] = []
    violations: list[dict[str, str]] = []

    for key, spec in bindings.items():
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]*", key):
            violations.append(SvgViolation("svg_binding_invalid_key", f"bindings.{key}", "绑定键名不合法。").to_dict())
            continue
        if not isinstance(spec, Mapping):
            violations.append(SvgViolation("svg_binding_invalid_spec", f"bindings.{key}", "绑定项必须是对象。").to_dict())
            continue
        handle = spec.get("handle")
        field_name = spec.get("field")
        if not isinstance(handle, str) or not handle or not isinstance(field_name, str) or not field_name:
            violations.append(SvgViolation(
                "svg_binding_missing_fields",
                f"bindings.{key}",
                "每个绑定必须声明字符串类型的 handle 与 field。",
            ).to_dict())
            continue
        if allowed_handles is not None and handle not in allowed_handles:
            violations.append(SvgViolation(
                "svg_binding_unauthorized_handle",
                f"bindings.{key}",
                f"资料句柄 {handle} 不在当前会话授权范围内。",
            ).to_dict())
            continue
        record = getattr(data, "records", {}).get(handle)
        if not isinstance(record, Mapping):
            violations.append(SvgViolation(
                "svg_binding_unresolved",
                f"bindings.{key}",
                f"资料句柄 {handle} 不存在。",
            ).to_dict())
            continue

        output = record.get("output")
        currency = None
        if isinstance(output, Mapping):
            currency = output.get("currency") or (output.get("data") or {}).get("currency") if isinstance(output.get("data"), Mapping) else output.get("currency")

        row_selector = spec.get("row")
        raw_value: Any = None
        found = False

        # 先尝试标量/字典顶层或 data 子字典（未传 row 时适用 quote / technical_snapshot）
        if row_selector is None and isinstance(output, Mapping):
            if field_name in output:
                raw_value, found = output[field_name], True
            elif isinstance(output.get("data"), Mapping) and field_name in output["data"]:
                raw_value, found = output["data"][field_name], True

        if not found:
            try:
                rows = data.rows(handle, table=spec.get("table"))
            except Exception:
                rows = []
            if rows:
                target_row: Mapping[str, Any] | None = None
                if row_selector in (None, "latest"):
                    target_row = rows[-1]
                elif row_selector == "first":
                    target_row = rows[0]
                elif type(row_selector) is int:
                    if -len(rows) <= row_selector < len(rows):
                        target_row = rows[row_selector]
                elif isinstance(row_selector, Mapping) and isinstance(row_selector.get("match"), Mapping):
                    criteria = row_selector["match"]
                    for candidate in rows:
                        if all(str(candidate.get(col)) == str(expected) for col, expected in criteria.items()):
                            target_row = candidate
                            break
                if target_row is not None and field_name in target_row:
                    raw_value, found = target_row[field_name], True
                    currency = target_row.get("currency") or currency

        if not found:
            violations.append(SvgViolation(
                "svg_binding_unresolved",
                f"bindings.{key}",
                f"句柄 {handle} 中未找到字段 {field_name}（row={row_selector!r}）。",
            ).to_dict())
            continue

        resolved[key] = _format_bound_value(
            raw_value,
            fmt=str(spec.get("format") or "raw"),
            decimals=spec.get("decimals"),
            currency=spec.get("currency") or currency,
        )
        if handle not in handles_used:
            handles_used.append(handle)

    return resolved, handles_used, violations
