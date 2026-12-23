# FinSight 文档索引

更新：2026-12-23。本目录仅保留当前有效的架构、契约、评估与运维规范；历史归档、一次性报告和过时设计稿已清理（可从 Git 历史追溯）。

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
| [`execution-event-contract.md`](execution-event-contract.md) | 后端事件、质量/保存状态、消息 ID、持久运行恢复与前端消费边界 |
| [`REPORT_CHART_SPEC.md`](REPORT_CHART_SPEC.md) | 真实句柄图表/表格、安全 SVG 图解、报告核查与版本关系 |
| [`HALLUCINATION_MITIGATION.md`](HALLUCINATION_MITIGATION.md) | 三层事实治理、只读核查与发布边界 |
| [`rag-evaluation-guide.md`](rag-evaluation-guide.md) | RAG 质量评估方法与门禁 |
| [`MODEL_SELECTION.md`](MODEL_SELECTION.md) | 登录用户的模型切换、凭据与研究上下文边界 |
| [`PREDICTION_TRACK_RECORD.md`](PREDICTION_TRACK_RECORD.md) | 固定 US20 公开预测账本、冻结口径、结算与独立告警 |
| [`../DESIGN.md`](../DESIGN.md) | 自主研究与对话视觉设计合同 |
| [`../CONTRIBUTING.md`](../CONTRIBUTING.md) / [`../frontend/README.md`](../frontend/README.md) | 开发环境、测试与前端架构说明 |

## 维护规则

- 代码和测试是事实裁决源；架构变化在同一变更中同步更新对应文档。
- 不在 `docs/` 下堆积一次性计划、过程截图或冗余归档副本；历史事实以 Git 记录为准。
- 文档不得包含真实密钥、token、Cookie 或生产凭据。
