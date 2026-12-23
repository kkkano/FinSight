# docs 协作规则

本目录只在根层保留当前有效的架构、契约、评估和运维文档，以及 `assets/`（README 使用的产品截图与演示图）。历史归档、一次性报告和草稿不再堆积在仓库中，统一以 Git 历史追溯。

## 当前事实源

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
