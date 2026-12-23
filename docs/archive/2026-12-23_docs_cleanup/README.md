# 2026-12-23 文档整理与归档记录

本批次按照 `docs/AGENTS.md` 边界要求，清理 `docs/` 下已完成的一次性实施计划、过期历史演练记录与无引用视觉废稿，使根目录仅保留当前有效架构、契约、评估与运维规范。

## 归档清单（保留历史参考）

| 原路径 | 归档路径 | 原因 |
|---|---|---|
| `docs/design/2026-12-13_research_delivery_refactor_plan.md` | `docs/archive/2026-12-23_docs_cleanup/2026-12-13_research_delivery_refactor_plan.md` | 2026-12-13 重构已实施上线，现行契约已合并入 `01_ARCHITECTURE.md`、`AGENTS_GUIDE.md` 与 `execution-event-contract.md` |
| `docs/design/2026-12-13_research_delivery_refactor_spec.md` | `docs/archive/2026-12-23_docs_cleanup/2026-12-13_research_delivery_refactor_spec.md` | 同上 |
| `docs/qa/*.json`（4 份） | `docs/archive/2026-12-23_docs_cleanup/qa/` | 2026-05 旧对话路由阶段 QA 采样，不再作为当前原生运行时的验收基线 |
| `docs/release_evidence/2026-02-08_go_live_drill/*.json` | `docs/archive/2026-12-23_docs_cleanup/2026-02-08_go_live_drill/` | 2026-02 历史上线演练 JSON 记录，移入归档；同目录旧 SQLite 演练库与 `.bak` 已删除 |

## 删除清单（无引用历史废稿与二进制冗余）

- `docs/prototype/`、`docs/ux/`、`docs/design/proposals/` 及 `docs/design/{design_concept_v2_report_card_optimized,finsight_complete_vision,finsight_final_design}.html`：早期静态 HTML 原型与探索稿，已被实际 React 代码及 `docs/design/2026-11-06_claude_agent_chat/` 快照替代。
- `docs/design/assets/`：旧版 20+ 张 Logo 候选 PNG 与探索文案；品牌标识已定稿为 `frontend/public/logo.svg`、`frontend/public/favicon.svg` 与 `frontend/src/assets/finsight-research.svg`。
- `docs/release_evidence/2026-02-08_go_live_drill/report_index_release_drill.sqlite*`：历史二进制演练库，不应长期驻留 Git 仓库。
