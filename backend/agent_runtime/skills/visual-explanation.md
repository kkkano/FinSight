---
name: visual-explanation
title: 自主可视化与图文编排
when: 趋势走势、财务结构、风险分布、因果传导、商业飞轮、产业链、系统架构或原理示意图
---
## 四分法决策准则
- **纯文字**：简单概念定义、简短追问、单一数值确认，直接给结论，不要画蛇添足。
- **`render_table`**：精确多维指标对比、财报明细、事件日程清单。
- **`render_chart`**：真实行情走势、多标的归一化收益比较、K 线均线、财报柱状/构成图、水下回撤、收益分布、相关性/敏感性热力图、期权盈亏曲线；必须绑定 `RunData` 句柄，严禁用 `render_svg` 手画真实行情曲线或抄写易错数值。
- **`render_svg`**：机制传导（如降息→实际利率→黄金）、生态飞轮（如 CUDA 护城河）、产业链、算法/系统架构（如 Transformer）、跨领域物理或科学原理示意图。若图解中必须嵌入真实金融数值，使用 `{{key}}` 占位符并经 `bindings` 绑定已授权句柄，不手抄数字。

## `render_svg` 构图与双主题规范
- 必须使用标准静态 SVG 白名单标签与合法 `viewBox`（推荐 `0 0 720 400` 或 `0 0 760 440`，宽 64–2400），不在根节点写死 `width/height`，不用 `<style>`、`style=`、`<script>`、`<foreignObject>`、`<image>`、动画或外部链接。
- 全部颜色使用主题语义变量以自适应纯黑/纯白双主题：`var(--svg-fg)`（主标题）、`var(--svg-copy)`（正文）、`var(--svg-muted)`（辅注）、`var(--svg-line)`（分割线/边框）、`var(--svg-card)`（卡片底）、`var(--svg-accent)`（主高亮）、`var(--svg-amber)`（次高亮）、`var(--svg-teal)`、`var(--svg-violet)`、`var(--svg-up)`、`var(--svg-down)`。
- 留白与字宽估算：画布四周留 ≥24px 边距；中文按 `1.0 × font-size`、英文/数字按 `0.58 × font-size` 预留节点宽度，多行用 `<tspan>` 换行，确保文字绝不重叠、不裁切、箭头不穿过文字；复杂主题拆成 2–3 张聚焦小图，不塞成拥挤大图。
- 若校验返回 `violations`，根据具体错误条目修正重画，并传入 `replaces_artifact_id` 替换旧草稿。
- 若 `render_svg` 返回 `dataset_not_found_in_this_run`，删除诊断中列出的失效 `data_refs` 后重试。`bindings` 是数值授权，仍须保留并使用真实可用句柄。

## 正文图文混排规范
- 先调用所需数据与绘图工具（独立绘图可并行调用）取得各 `artifact_id`。
- 最终回答中，在对应论述段落旁用独立成行的 `[[artifact:<artifact_id>]]` 精确嵌入图表或图解（如：`[结论段] -> [[artifact:chart_...]] -> [分析段] -> [[artifact:svg_...]] -> [总结段]`）。
- 同一个问题同时要求真实行情走势和机制解释时，行情使用 `render_chart`，机制使用 `render_svg`，两个产物分别绑定各自资料并交错插入正文。
- 两个产物之间必须有对应的说明文字，定位符不能连续出现，目标块顺序为 `text → chart → text → svg → text`。
- 两个产物都成功生成后再结束研究轮，任一工具返回校验错误时按错误条目修正并重试。
- 一旦在正文显式使用 `[[artifact:<id>]]`，只有被引用的产物会展示给用户；重画废弃的旧草稿不要引用。
