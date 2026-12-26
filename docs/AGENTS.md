# docs 协作规则

本目录根层维护当前有效的架构、契约、评估和运维文档。`assets/` 保存 README 使用的产品图，`plans/` 仅版本化当前获确认的产品实施计划。历史归档、一次性报告和草稿通过 Git 历史或本机证据追溯。

## 当前事实源

- 产品范围与验收：`plans/2026-12-26_conversation_first_research_product_plan.md`
- 架构：`01_ARCHITECTURE.md`
- 研究与角色：`AGENTS_GUIDE.md`、`execution-event-contract.md`
- RAG：`05_RAG_ARCHITECTURE.md`、`rag-evaluation-guide.md`
- 契约：`REPORT_CHART_SPEC.md`、`HALLUCINATION_MITIGATION.md`、`MODEL_SELECTION.md`、`PREDICTION_TRACK_RECORD.md`
- 运维：`11_PRODUCTION_RUNBOOK.md`
- 总索引：`DOCS_INDEX.md`

## 修改规则

- 代码和测试优先；冲突时先核实实现，再在同一变更中校准文档。
- 不新建同主题的第二份当前规范；直接更新事实源。
- 不记录真实密钥、token、Cookie、服务器私密配置或个人信息。
- 面向人的文档使用中文；代码标识符保持英文。
