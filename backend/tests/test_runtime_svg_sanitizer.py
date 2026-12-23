"""Phase 4：SVG 纯白名单 XML 重建消毒器、安全负向测试集与确定性数值绑定测试。"""
from __future__ import annotations

import pytest

from backend.agent_runtime.data import RunData
from backend.agent_runtime.svg_sanitizer import (
    MAX_PATH_D_LENGTH,
    MAX_SVG_BYTES,
    MAX_SVG_NODES,
    resolve_svg_bindings,
    sanitize_svg,
)

VALID_CONCEPT_SVG = """
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="999" height="999">
  <title>利率传导路径</title>
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--svg-accent)" />
    </marker>
    <symbol id="badge" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="10" fill="var(--svg-card)" stroke="var(--svg-line)" />
    </symbol>
  </defs>
  <rect x="24" y="40" width="180" height="80" rx="12" fill="var(--svg-card)" stroke="var(--svg-line)" />
  <text x="114" y="86" text-anchor="middle" fill="var(--svg-fg)" font-size="16">降息预期</text>
  <line x1="204" y1="80" x2="320" y2="80" stroke="var(--svg-accent)" stroke-width="2" marker-end="url(#arrow)" />
  <use href="#badge" x="340" y="68" width="24" height="24" />
</svg>
"""


def test_valid_svg_rebuilds_cleanly_and_strips_root_dimensions():
    result = sanitize_svg(VALID_CONCEPT_SVG)
    assert result.ok is True
    assert result.svg is not None
    assert result.view_box == "0 0 640 360"
    assert result.width == 640.0 and result.height == 360.0
    # 根节点自动移除硬编码宽高，确保响应式缩放
    assert 'width="999"' not in result.svg
    assert 'height="999"' not in result.svg
    assert 'viewBox="0 0 640 360"' in result.svg
    assert 'marker-end="url(#arrow)"' in result.svg
    assert 'href="#badge"' in result.svg


@pytest.mark.parametrize(
    ("name", "malicious_svg", "expected_code"),
    [
        ("script_tag", '<svg viewBox="0 0 320 200"><script>alert(1)</script></svg>', "svg_forbidden_tag"),
        ("onload_event", '<svg viewBox="0 0 320 200" onload="alert(1)"><rect x="0" y="0" width="10" height="10"/></svg>', "svg_forbidden_event_handler"),
        ("onclick_event", '<svg viewBox="0 0 320 200"><rect x="0" y="0" width="10" height="10" onclick="alert(1)"/></svg>', "svg_forbidden_event_handler"),
        ("foreign_object", '<svg viewBox="0 0 320 200"><foreignObject width="100" height="50"><div>hi</div></foreignObject></svg>', "svg_forbidden_tag"),
        ("style_tag", '<svg viewBox="0 0 320 200"><style>rect{fill:red}</style><rect x="0" y="0" width="10" height="10"/></svg>', "svg_forbidden_tag"),
        ("style_attr", '<svg viewBox="0 0 320 200"><rect x="0" y="0" width="10" height="10" style="fill:url(https://evil.test/x)"/></svg>', "svg_forbidden_style_attr"),
        ("external_image", '<svg viewBox="0 0 320 200"><image href="https://evil.test/p.png" width="10" height="10"/></svg>', "svg_forbidden_tag"),
        ("anchor_javascript", '<svg viewBox="0 0 320 200"><a href="javascript:alert(1)"><text x="10" y="20">x</text></a></svg>', "svg_forbidden_tag"),
        ("animate_tag", '<svg viewBox="0 0 320 200"><rect x="0" y="0" width="10" height="10"><animate attributeName="x" from="0" to="10" dur="1s"/></rect></svg>', "svg_forbidden_tag"),
        ("dtd_entity", '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg viewBox="0 0 320 200"><text>&xxe;</text></svg>', "svg_forbidden_xml_declaration"),
        ("xml_stylesheet", '<?xml-stylesheet type="text/xsl" href="https://evil.test/x.xsl"?><svg viewBox="0 0 320 200"/>', "svg_forbidden_xml_declaration"),
        ("external_use_href", '<svg viewBox="0 0 320 200"><use href="https://evil.test/a.svg#x"/></svg>', "svg_external_reference"),
        ("external_url_fill", '<svg viewBox="0 0 320 200"><rect x="0" y="0" width="10" height="10" fill="url(https://evil.test/g.svg#g)"/></svg>', "svg_external_reference"),
        ("javascript_fill", '<svg viewBox="0 0 320 200"><rect x="0" y="0" width="10" height="10" fill="javascript:alert(1)"/></svg>', "svg_external_reference"),
        ("missing_viewbox", '<svg><rect x="0" y="0" width="10" height="10"/></svg>', "svg_invalid_viewbox"),
    ],
)
def test_malicious_svg_negative_suite_100_percent_blocked(name, malicious_svg, expected_code):
    result = sanitize_svg(malicious_svg)
    assert result.ok is False, f"{name} should be rejected"
    assert result.svg is None
    assert any(v["code"] == expected_code for v in result.violations), result.violations


def test_use_cycle_and_exponential_expansion_bomb_rejected():
    cyclic_svg = """
    <svg viewBox="0 0 320 200">
      <defs>
        <g id="a"><use href="#b"/></g>
        <g id="b"><use href="#a"/></g>
      </defs>
      <use href="#a"/>
    </svg>
    """
    cyclic = sanitize_svg(cyclic_svg)
    assert cyclic.ok is False
    assert any(v["code"] == "svg_use_cycle" for v in cyclic.violations)

    # 指数展开炸弹：5 层每层 8 次 <use> = 8^5 = 32768 展开节点，仅用极少源码节点
    bomb_svg = """
    <svg viewBox="0 0 320 200">
      <defs>
        <g id="l0"><circle cx="1" cy="1" r="1"/></g>
        <g id="l1"><use href="#l0"/><use href="#l0"/><use href="#l0"/><use href="#l0"/><use href="#l0"/><use href="#l0"/><use href="#l0"/><use href="#l0"/></g>
        <g id="l2"><use href="#l1"/><use href="#l1"/><use href="#l1"/><use href="#l1"/><use href="#l1"/><use href="#l1"/><use href="#l1"/><use href="#l1"/></g>
        <g id="l3"><use href="#l2"/><use href="#l2"/><use href="#l2"/><use href="#l2"/><use href="#l2"/><use href="#l2"/><use href="#l2"/><use href="#l2"/></g>
        <g id="l4"><use href="#l3"/><use href="#l3"/><use href="#l3"/><use href="#l3"/><use href="#l3"/><use href="#l3"/><use href="#l3"/><use href="#l3"/></g>
      </defs>
      <use href="#l4"/>
    </svg>
    """
    bomb = sanitize_svg(bomb_svg)
    assert bomb.ok is False
    assert any(v["code"] == "svg_use_expansion_exceeded" for v in bomb.violations)


def test_complexity_limits_enforced():
    # 超过 64 KiB
    oversized = f'<svg viewBox="0 0 320 200"><desc>{"a" * (MAX_SVG_BYTES + 100)}</desc></svg>'
    res_size = sanitize_svg(oversized)
    assert res_size.ok is False
    assert res_size.violations[0]["code"] == "svg_too_large"

    # 超过 800 节点
    many_nodes = '<svg viewBox="0 0 320 200">' + ('<circle cx="1" cy="1" r="1"/>' * (MAX_SVG_NODES + 5)) + '</svg>'
    res_nodes = sanitize_svg(many_nodes)
    assert res_nodes.ok is False
    assert any(v["code"] == "svg_node_limit_exceeded" for v in res_nodes.violations)

    # 超过单条 path d 长度上限
    long_path = f'<svg viewBox="0 0 320 200"><path d="M 0 0 {"L 1 1 " * (MAX_PATH_D_LENGTH // 5)}"/></svg>'
    res_path = sanitize_svg(long_path)
    assert res_path.ok is False
    assert any(v["code"] == "svg_path_too_long" for v in res_path.violations)


def test_deterministic_bindings_interpolation_and_missing_null_policy():
    data = RunData(owner="u1", session_id="s1", run_id="r1", query="QQQ")
    h_price = data.record(
        "get_stock_historical_data",
        {"ticker": "QQQ"},
        {
            "ticker": "QQQ",
            "currency": "USD",
            "rows": [
                {"date": "2026-12-19", "close": 650.0, "ma50": None},
                {"date": "2026-12-22", "close": 669.19, "ma50": None, "change_ratio": 0.0681},
            ],
        },
        kind="series",
    )

    resolved, handles, violations = resolve_svg_bindings(
        data,
        {
            "close": {"handle": h_price, "field": "close", "row": "latest", "format": "currency", "decimals": 2},
            "ma50": {"handle": h_price, "field": "ma50", "row": "latest", "format": "currency", "decimals": 2},
            "ret": {"handle": h_price, "field": "change_ratio", "row": "latest", "format": "percent", "decimals": 2},
            "asof": {"handle": h_price, "field": "date", "row": "latest", "format": "date"},
        },
    )
    assert violations == []
    assert handles == [h_price]
    assert resolved == {"close": "$669.19", "ma50": "—", "ret": "6.81%", "asof": "2026-12-22"}

    bound_svg = """
    <svg viewBox="0 0 400 200">
      <text x="20" y="40" fill="var(--svg-fg)">收盘 {{close}} · MA50 {{ma50}} · 涨幅 {{ret}} ({{asof}})</text>
    </svg>
    """
    sanitized = sanitize_svg(bound_svg, resolved_bindings=resolved)
    assert sanitized.ok is True
    assert sanitized.svg is not None
    assert "收盘 $669.19 · MA50 — · 涨幅 6.81% (2026-12-22)" in sanitized.svg

    # 未声明占位符必须报错返回 svg_binding_unresolved
    missing_svg = '<svg viewBox="0 0 400 200"><text x="20" y="40">未知 {{undeclared_metric}}</text></svg>'
    bad = sanitize_svg(missing_svg, resolved_bindings=resolved)
    assert bad.ok is False
    assert any(v["code"] == "svg_binding_unresolved" for v in bad.violations)
