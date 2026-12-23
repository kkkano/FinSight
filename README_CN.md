<div align="center">

<img src="frontend/public/logo.svg" alt="FinSight AI Logo" width="76" height="76" />

# FinSight AI

**原生多智能体自主金融研究与可视化工作台**

*原生工具调用研究循环 · 自主 TODO 规划 · 多源行情与官方日程兜底 · 真实句柄图表与安全自由 SVG 图解 · 只读事实核查*

<p align="center">
  <a href="https://finsight-ai.chat/"><img src="https://img.shields.io/badge/在线体验-finsight--ai.chat-6366F1?style=for-the-badge&logo=vercel&logoColor=white" alt="在线体验" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10B981?style=for-the-badge" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Python-3.11+-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/FastAPI-SSE-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/PostgreSQL-16%20%2F%20pgvector-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL 16" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="https://finsight-ai.chat/">在线体验 ↗</a> · <a href="https://finsight-ai.chat/track-record">公开战绩 ↗</a> · <a href="docs/DOCS_INDEX.md">文档索引</a>
</p>

<a href="https://finsight-ai.chat/">
  <img src="docs/assets/demo.gif" alt="FinSight AI 产品演示" width="100%" />
</a>

</div>

---

## 为什么做 FinSight？

市面上的金融 AI 工具大多落入两个极端：要么给大模型套一层网页搜索，数值张口就来、图表全靠模型手抄；要么把研究流程写死在刚性编排图和关键词正则里，一到追问或跨维度对比就僵硬失效。

**FinSight AI** 选择彻底的**证据优先（Evidence-First）**路线：生产链路收敛为单一**原生工具调用研究运行时**（`backend/agent_runtime/`），让每一次行情读取、财务表格、交互图表和研究结论都锚定在持久化的原始数据句柄（`RunData`）、整数引用编号（`[1]`、`[2]`）、隔离 Python 计算和只读事实核查之上。

| 维度 | 普通金融对话机器人 | 固定多阶段 Workflow | FinSight AI |
| :--- | :--- | :--- | :--- |
| **Agent 编排** | 单轮问答 + 搜索摘要 | 写死阶段 / 正则关键词路由 | **原生工具调用循环** + 自主 TODO 规划 + 一层并行专业角色委派 |
| **图表与图解** | 模型手抄数值拼 JSON / Markdown | 固定模板 | **正文穿插真实句柄 ECharts/表格**（`render_chart` / `render_table` + `/chart-range`）与 **白名单净化自由 SVG 图解**（`render_svg`） |
| **量化与财务计算** | 模型心算易出错 | 少量固定脚本 | **隔离 Docker Python 计算服务**（`run_python`）+ 确定性 `finsight` 计算库 |
| **幻觉治理** | 仅靠提示词免责声明 | 事后静默改写正文 | **只读核查员**（最多 4 轮 / 90 秒）+ 整数来源引用 + 保留历史版本的修订 |
| **预测可验证性** | 无公开留痕 | 挑好结果展示 | **公开不可篡改 US20 5 日预测账本**，猜错一条不删并与「永远看多」基准对照 |

---

## 产品界面预览

<table>
  <tr>
    <td width="50%">
      <a href="docs/assets/dashboard-overview.png"><img src="docs/assets/dashboard-overview.png" alt="个股看板概览（曲线/K线双模式）" width="100%" /></a>
      <p align="center"><sub><strong>行情概览</strong> — 实时/收盘报价、曲线 / 日 K 线一键切换与带出处时间戳的关键指标</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/chat-research.png"><img src="docs/assets/chat-research.png" alt="证据化 AI 研究对话与图文 SVG 混排" width="100%" /></a>
      <p align="center"><sub><strong>AI 研究对话</strong> — 折叠 TODO 规划、整数引用 <code>[1]</code>、真实句柄 ECharts 与安全自由 SVG 传导图解混排</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <a href="docs/assets/dashboard-financials.png"><img src="docs/assets/dashboard-financials.png" alt="季度财务报表与盈利趋势" width="100%" /></a>
      <p align="center"><sub><strong>财务分析</strong> — 多季度单季利润表与营收/净利润/利润率双轴趋势图</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/dashboard-technical.png"><img src="docs/assets/dashboard-technical.png" alt="技术面 K 线与支撑阻力" width="100%" /></a>
      <p align="center"><sub><strong>技术面 K 线</strong> — 日线蜡烛图、自动支撑/阻力位标注与 12 项指标综合状态</sub></p>
    </td>
  </tr>
</table>

<details>
<summary>展开更多界面截图（极简矢量欢迎页、舆情新闻流 &amp; 公开预测战绩）</summary>
<br />
<table>
  <tr>
    <td width="50%">
      <a href="docs/assets/welcome.png"><img src="docs/assets/welcome.png" alt="FinSight 极简矢量欢迎页" width="100%" /></a>
      <p align="center"><sub><strong>欢迎页</strong> — 纯黑/纯白极简居中布局、自适应主题 SVG 核心能力示意图，支持 GitHub / 邮箱登录与直接看行情</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/dashboard-news.png"><img src="docs/assets/dashboard-news.png" alt="舆情总览与催化报道" width="100%" /></a>
      <p align="center"><sub><strong>新闻与舆情</strong> — 信源可靠性评估、多空情绪分布与近期催化事件追踪</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <a href="docs/assets/track-record.png"><img src="docs/assets/track-record.png" alt="US20 公开基准与我的预测战绩" width="100%" /></a>
      <p align="center"><sub><strong>预测战绩</strong> — 顶部「公开基准 / 我的预测」范围切换、可搜索 20 标的与分组状态自定义弹层、透明统计口径</sub></p>
    </td>
  </tr>
</table>
</details>

---

## 核心能力与边界

- **原生多角色研究运行时与自主 TODO 规划** — 主研究员与 7 个声明式专业角色（`price`、`technical`、`fundamental`、`news`、`macro`、`risk`、`deep_search`）共用 `backend/agent_runtime/loop.py` 原生工具循环。主研究员通过 `update_plan` 维护自主 TODO 清单，并可通过 `spawn_agents` 并行派发一层独立研究任务，共享本轮资料与预算，不嵌套委派。
- **统一工具信封、多源兜底与可插拔技能** — 所有工具返回结构化 `ToolResult`（`status`、`kind`、原始 `data`、来源、时点、notes、error）。日线行情内置多源兜底与均线指标预热（`adapters/daily_prices.py`），宏观日程直连美联储/BLS/BEA 官方日历（`adapters/economic_calendar.py`）；支持通过 `set_provider` 切换数据源；Markdown 研究与图解技能（`backend/agent_runtime/skills/`）在每次研究启动时快照固定版本。
- **可回读资料句柄与上下文压缩** — 原始行情、财报与新闻记录按 owner/session/run 隔离持久化（`RunData`），按类型写入 TTL 并分配 `[1]`、`[2]` 整数引用编号；旧工具轮次自动压缩为可经 `read_data` 分页回读的存根，`strict_selection` 严格约束选区可见句柄。
- **图文与安全自由 SVG 混排 + 隔离 Python 计算** — `render_chart` 与 `render_table` 直接引用真实数据句柄生成图表/数据表，支持 `POST /api/execute/chart-range` 按需切换历史区间及 SVG/PNG/CSV 导出；`render_svg` 专用于概念与传导机制图解，经严格静态 XML 白名单净化（`svg_sanitizer.py`）并由前端 `SvgArtifactView` 通过自适应主题 `Blob` `<img>` 隔离渲染，与正文通过 `blocks.py` 无缝穿插。`run_python` 将开放量化脚本发往独立隔离的 `analysis_worker` 容器执行（内置确定性 `finsight` 计算库），绝不回退到 API 进程。
- **只读核查与保留版本修订** — 普通聊天流式输出后直接交付；正式报告与用户显式修订进入只读核查阶段（仅开放 `read_data`、`run_python`、`submit_review`，上限 4 轮 / 90 秒）。核查标注与已显示正文分离，支持有界追加或保留 `revision_of` 历史的版本修订，最终通过单事务 4 表原子提交持久化。
- **高可用终端级工作区** — 主工作区涵盖 `Today`、`Dashboard`、`Chat`、`History`，公开 `Track Record` 与只读 `Shared Report` 保持独立。看板后端分区并发取数并支持前端多源降级兜底，概览页股价走势支持「曲线 / K线」双模式直切，对话过程/资料/核查收拢至侧边抽屉。
- **公开基准与个人预测战绩分离** — `/track-record` 顶部支持「公开基准 / 我的预测」切换：固定 US20 公开基准账本（[finsight-ai.chat/track-record](https://finsight-ai.chat/track-record)）运行在独立持久 SQLite 上，配可搜索 20 标的与分组状态自定义筛选弹层，猜错记录完整保留；登录用户的任意标的 `Prediction / Outcome` 独立存入 PostgreSQL。
- **按作用域检索的知识库** — 覆盖会话轻记忆、工作集与个人知识库；默认词法检索，可选托管语义 API 或独立 `local-ml` worker。

> **明确的非目标边界：** 投资组合管理、选股筛选器（Screener）、策略回测与自动交易不属于当前产品范围。

---

## 系统架构

生产入口仅依赖 `backend/agent_runtime/`，不再保留旧研究图开关（已退役源码保留在 `tests/agent_eval/reference/` 中专用于评测基线对照，排除在生产镜像之外）。

```mermaid
flowchart LR
    UI[React 终端工作区] -->|HTTP / SSE 与 /chart-range| API[FastAPI 执行入口]
    API -->|按 TTL 恢复 recent_run_ids| LOOP[原生工具调用循环与 TODO 规划]
    LOOP <--> MODEL[OpenAI 兼容模型]
    LOOP --> TOOLS[工具注册表与统一信封]
    TOOLS --> DATA[RunData 原始资料 / 多源行情与官方日程]
    DATA --> LOOP
    TOOLS --> ART[真实句柄 ECharts / 表格与白名单 SVG 图解]
    TOOLS -. 可选 compute profile .-> JOB[隔离 Python 与 finsight 计算库]
    TOOLS --> RAG[按作用域知识与记忆检索]
    LOOP --> ANSWER[图文与视觉产物穿插流式交付]
    ANSWER --> MODE{正式报告或显式修订?}
    MODE -->|是| REVIEW[只读核查员]
    MODE -->|普通聊天| ATOMIC
    REVIEW --> REVISE[结构化标注与有界版本修订]
    REVISE --> ATOMIC[单事务 4 表原子提交 + 租约释放]
    ATOMIC -->|persistence_status=saved| UI
    ATOMIC --> PG[(PostgreSQL + pgvector)]
    RAG --> PG
    API --> USERPRED[用户 Prediction / Outcome]
    USERPRED --> PG
    API --> BENCH[公开 US20 预测基准]
    BENCH --> LEDGER[(独立持久 SQLite 账本)]
```

### 源码目录导航

| 路径 | 职责说明 |
| :--- | :--- |
| `backend/api/` | HTTP/SSE 路由、身份认证、owner 隔离、配额与运行生命周期 |
| `backend/agent_runtime/` | 原生研究循环、专业角色、工具注册表、原始资料句柄、压缩、核查与原子交付 |
| `backend/analysis_worker/` | 独立隔离 Python 计算作业与确定性 `finsight` 金融计算库 |
| `backend/services/` & `backend/rag/` | 持久化存储、行情数据源、独立预测服务与按作用域知识检索 |
| `frontend/src/` | React 19 + TypeScript + Vite 前端、按域状态管理、OpenAPI 客户端与懒加载 ECharts |
| `tests/agent_eval/` | 60 题固定评测集、同资料工具回放、独立评分器与历史冻结对照 |
| `docs/` | 系统架构、Agent 指南、事件与核查契约及生产运行手册 |

---

## 快速开始

### 方式一：直接在线体验

打开 **[finsight-ai.chat](https://finsight-ai.chat/)**，点击「**直接看行情**」即可免登录体验完整的多维度个股看板，或访问 [公开预测战绩](https://finsight-ai.chat/track-record)；使用 GitHub 或邮箱验证码登录后即可发起完整 AI 研究对话。

### 方式二：Docker Compose 一键部署（推荐自托管）

环境要求：**Docker** 与 **Compose v2**。

```bash
git clone https://github.com/kkkano/FinSight.git
cd FinSight

# 复制服务端配置模板，按需填写 PostgreSQL、认证与大模型接口信息
cp .env.server.example .env.server

# 启动 PostgreSQL、FastAPI 后端与 React 前端
docker compose --env-file .env.server up -d --build
```

可选 Compose Profile：
- `compute` — 启用隔离 Python 沙箱计算容器（供 `run_python` 调用）
- `local-ml` — 可选本地 embedding / reranker 服务（默认不下载本地模型）
- `predictions` — 固定 US20 公开预测账本定时采集服务

### 方式三：本地开发环境运行

**前置要求：** Python 3.11+、Node.js 26（CI 与容器构建使用 26，本地已验证 24.14.1）、PostgreSQL 16（`pgvector`），以及任意 OpenAI 兼容模型接口。

```bash
# 1. 创建虚拟环境并安装后端依赖
python -m venv .venv
# 激活虚拟环境：Windows 执行 .venv/Scripts/activate；macOS/Linux 执行 source .venv/bin/activate
python -m pip install -r requirements.txt

# 2. 准备本地私密配置（已被 Git 忽略）
# 填写 FINSIGHT_POSTGRES_DSN、认证配置，以及模型三元组：
#   FINSIGHT_AGENT_API_BASE=...
#   FINSIGHT_AGENT_MODEL=...
#   FINSIGHT_AGENT_API_KEY=...
cp .env.example .env.runtime.local

# 3. 执行数据库迁移并启动研究运行时
python -m alembic upgrade head
python scripts/run_agent_runtime.py --env-file .env.runtime.local --host 127.0.0.1 --port 8000

# 4. 启动前端开发服务器
npm ci --prefix frontend
npm run dev --prefix frontend
```

数据库、认证及生产发布与回滚细节见 [贡献指南](CONTRIBUTING.md) 与 [生产运行手册](docs/11_PRODUCTION_RUNBOOK.md)。

---

## 测试与评测体系

```bash
# 后端原生运行时与工具信封测试
python -m pytest backend/tests/test_agent_runtime.py backend/tests/test_runtime_envelope.py -q

# 前端单元测试与生产构建校验
npm run test:unit --prefix frontend
npm run build --prefix frontend
```

项目在 `tests/agent_eval/` 内置可复现评测集：包含 **60 道固定研究评测题**、录制资料同源回放、独立内容评分，以及面向只读核查员的「注错样本 vs 未注错样本」分离计分基准。

---

## 扩展与贡献

欢迎提交 Issue 和 PR！FinSight 提供三个低耦合扩展面，无需改动核心循环即可贡献新能力：

1. **研究方法技能（`backend/agent_runtime/skills/`）** — 新增 Markdown 行业/财报分析框架（如半导体周期分析、SaaS 指标拆解、银行财报核查），自动通过 `GET /api/skills` 与 `load_skill` 生效。
2. **数据源适配器（`backend/agent_runtime/adapters/`）** — 按统一 `ToolResult` 信封接入新的行情、财报、宏观或新闻源，支持通过 `set_provider` 切换。
3. **确定性金融计算库（`backend/analysis_worker/`）** — 为隔离沙箱 `run_python` 补充经过单测的量化/估值指标计算函数。

提交代码前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [docs/AGENTS_GUIDE.md](docs/AGENTS_GUIDE.md)。

---

## 文档导航

| 主题 | 文档入口 |
| :--- | :--- |
| 系统架构与数据流 | [docs/01_ARCHITECTURE.md](docs/01_ARCHITECTURE.md) |
| Agent 循环、专业角色与工具契约 | [docs/AGENTS_GUIDE.md](docs/AGENTS_GUIDE.md) |
| SSE 执行事件合同 | [docs/execution-event-contract.md](docs/execution-event-contract.md) |
| 只读核查与事实治理 | [docs/HALLUCINATION_MITIGATION.md](docs/HALLUCINATION_MITIGATION.md) |
| 真实句柄报告与图表规范 | [docs/REPORT_CHART_SPEC.md](docs/REPORT_CHART_SPEC.md) |
| 按作用域 RAG 与知识库架构 | [docs/05_RAG_ARCHITECTURE.md](docs/05_RAG_ARCHITECTURE.md) |
| 固定 US20 公开预测账本协议 | [docs/PREDICTION_TRACK_RECORD.md](docs/PREDICTION_TRACK_RECORD.md) |
| 模型选择与预算规范 | [docs/MODEL_SELECTION.md](docs/MODEL_SELECTION.md) |
| 生产运行手册与回滚指南 | [docs/11_PRODUCTION_RUNBOOK.md](docs/11_PRODUCTION_RUNBOOK.md) |
| 完整文档索引 | [docs/DOCS_INDEX.md](docs/DOCS_INDEX.md) |

---

## 免责声明与开源协议

- **免责声明：** 本项目用于金融研究与工程实践，所有输出内容、图表与预测数据仅供参考，**不构成任何投资建议**。
- **开源协议：** 本项目基于 [MIT License](LICENSE) 开源。
