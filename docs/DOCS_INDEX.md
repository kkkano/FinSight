# FinSight 文档索引

更新于 2026-12-26。功能与接口以当前源码为准，发布身份、验收结果和待补证据见运行手册首表。

## 当前产品与发布

- [产品演示与截图](../README_CN.md#产品界面预览)提供免登录启动命令和静态界面。[20.5 秒录屏](assets/demo.gif)展示用模拟财报核对上次判断的过程。
- [产品实施计划](plans/2026-12-26_conversation_first_research_product_plan.md)列出产品取舍、旧链接兼容、页面原型和 T01–T18 验收条件。
- [14 天开源验证计划](../tests/agent_eval/RESEARCH_VALIDATION.md)提供六道公开题、原表核对依据、续研复现命令和真人试用记录单。[历史公告执行计划](../tests/agent_eval/SEC_FILING_CUTOFF_PLAN.md)附七份 SEC 公告、八个截止日和改动前后核验命令。
- [前端说明](../frontend/README.md)涵盖对话首页、全局搜索、跟踪与行情刷新。图标和配色分别见[品牌来源](../frontend/public/model-icons/SOURCES.md)与[主题变量](../frontend/src/styles/tokens.md)。
- [生产运行手册](11_PRODUCTION_RUNBOOK.md)记录线上版本、发布验证、备份恢复与回退顺序。[研究质量评测](../tests/agent_eval/README.md)记录同资料对照与评分边界。[更新日志](../CHANGELOG.md)按交付版本追溯改动。

## 建议阅读顺序

1. [`../README.md`](../README.md) / [`../README_CN.md`](../README_CN.md)：产品能力、快速启动、路由与部署拓扑。
2. [`01_ARCHITECTURE.md`](01_ARCHITECTURE.md)：代码边界、数据边界与原生研究运行时。
3. [`AGENTS_GUIDE.md`](AGENTS_GUIDE.md)：主/专业角色、研究技能、免 Key 开放数据目录、资料 TTL 与独立预测边界。
4. [`execution-event-contract.md`](execution-event-contract.md)：SSE 事件、`answer.completed`、只读核查与 blocks/终态恢复。
5. [`05_RAG_ARCHITECTURE.md`](05_RAG_ARCHITECTURE.md)：按需知识工具、词法/托管 API、可选私网 worker 与向量身份。
6. [`11_PRODUCTION_RUNBOOK.md`](11_PRODUCTION_RUNBOOK.md)：部署、验证、冒烟与回滚。

## 契约与专项规范

| 文档 | 作用 |
|---|---|
| [`execution-event-contract.md`](execution-event-contract.md) | 续研引用、跟踪接口、事件终态、消息 ID 与持久恢复 |
| [`REPORT_CHART_SPEC.md`](REPORT_CHART_SPEC.md) | 真实句柄图表/表格、安全 SVG 图解、报告核查与版本关系 |
| [`HALLUCINATION_MITIGATION.md`](HALLUCINATION_MITIGATION.md) | 三层事实治理、只读核查与发布边界 |
| [`rag-evaluation-guide.md`](rag-evaluation-guide.md) | RAG 质量评估方法与门禁 |
| [`MODEL_SELECTION.md`](MODEL_SELECTION.md) | 登录用户的模型切换、凭据与研究上下文边界 |
| [`PREDICTION_TRACK_RECORD.md`](PREDICTION_TRACK_RECORD.md) | 个人预测生成、原研究关联、复盘与独立 US20 账本 |
| [`../DESIGN.md`](../DESIGN.md) | 自主研究与对话视觉设计合同 |
| [`../CONTRIBUTING.md`](../CONTRIBUTING.md) / [`../frontend/README.md`](../frontend/README.md) | 开发环境、测试与前端架构说明 |

## 维护规则

- 代码和测试是事实裁决源；架构变化在同一变更中同步更新对应文档。
- 不在 `docs/` 下堆积一次性计划、过程截图或冗余归档副本；历史事实以 Git 记录为准。
- 文档不得包含真实密钥、token、Cookie 或生产凭据。
