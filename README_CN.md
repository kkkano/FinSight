<div align="center">

<img src="frontend/public/logo.svg" alt="FinSight AI Logo" width="72" height="72" />

# FinSight AI

**证据优先的多智能体金融研究与可视化工作台**

*原生工具研究循环 · 多源行情与财报数据 · 交互式 ECharts 与安全 SVG 图解 · 只读事实核查*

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

市面上的金融 AI 工具大多走向两个极端：要么套一层网页搜索导致数据幻觉，要么把流程写死在固定编排图里无法灵活追问。

**FinSight AI** 采用单一**原生工具调用研究运行时**，让每一次行情读取、财务表格、图表与研究结论都锚定在真实原始记录、可点击引用（`[1]`、`[2]`）、隔离 Python 计算和只读事实核查之上。

| | 普通金融对话机器人 | 固定多阶段 Workflow | FinSight AI |
| :--- | :--- | :--- | :--- |
| **研究编排** | 单轮问答 + 搜索摘要 | 写死阶段 / 正则路由 | **原生工具循环** + 自主 TODO 规划 + 并行专业分工 |
| **图表与图解** | 模型手抄数值 | 固定静态模板 | **真实数据直出 ECharts/表格** & **安全自由 SVG 混排** |
| **量化计算** | 大模型心算 | 少量固定脚本 | **隔离 Docker Python 沙箱** + 确定性 `finsight` 计算库 |
| **事实核查** | 仅靠提示词免责 | 事后静默改写 | **只读核查员**、逐条来源引用与保留旧版的修订 |
| **预测留痕** | 无公开记录 | 挑好样本展示 | **公开不可篡改 US20 5 日预测账本**，对照「永远看多」基准 |

---

## 产品界面预览

<table>
  <tr>
    <td width="50%">
      <a href="docs/assets/dashboard-overview.png"><img src="docs/assets/dashboard-overview.png" alt="行情概览（曲线/K线双模式）" width="100%" /></a>
      <p align="center"><sub><strong>行情概览</strong> — 实时/收盘报价、曲线 / K 线一键切换与带出处的关键指标</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/chat-research.png"><img src="docs/assets/chat-research.png" alt="证据化 AI 研究对话与图文混排" width="100%" /></a>
      <p align="center"><sub><strong>AI 研究对话</strong> — 整数引用、真实数据直出 ECharts 与安全传导图解混排</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <a href="docs/assets/dashboard-financials.png"><img src="docs/assets/dashboard-financials.png" alt="季度财务分析" width="100%" /></a>
      <p align="center"><sub><strong>财务分析</strong> — 多季度单季利润表与营收/净利润/利润率双轴趋势</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/dashboard-technical.png"><img src="docs/assets/dashboard-technical.png" alt="技术面 K 线与支撑阻力" width="100%" /></a>
      <p align="center"><sub><strong>技术面 K 线</strong> — 日线蜡烛图、自动支撑/阻力位与 12 项指标信号</sub></p>
    </td>
  </tr>
</table>

<details>
<summary>展开更多截图 — 欢迎页、新闻舆情与公开战绩</summary>
<br />
<table>
  <tr>
    <td width="50%">
      <a href="docs/assets/welcome.png"><img src="docs/assets/welcome.png" alt="FinSight 欢迎页" width="100%" /></a>
      <p align="center"><sub><strong>欢迎页</strong> — 极简深浅双主题与自适应 SVG 核心能力示意图</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/dashboard-news.png"><img src="docs/assets/dashboard-news.png" alt="新闻与舆情" width="100%" /></a>
      <p align="center"><sub><strong>新闻与催化</strong> — 信源可靠性评分、情绪分布与近期催化流</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <a href="docs/assets/track-record.png"><img src="docs/assets/track-record.png" alt="预测战绩" width="100%" /></a>
      <p align="center"><sub><strong>预测战绩</strong> — 公开 US20 基准与个人预测一键切换，配可搜索与分组筛选</sub></p>
    </td>
  </tr>
</table>
</details>

---

## 核心特性

- **自主多角色研究** — 主研究员动态规划研究步骤，并按需并行委派 7 个专业角色（`price`、`technical`、`fundamental`、`news`、`macro`、`risk`、`deep_search`）。
- **图文与安全 SVG 混排** — 金融图表直接绑定真实行情/财报句柄，支持区间切换与 SVG/PNG/CSV 导出；概念与传导机制通过静态白名单净化的自适应 SVG 与正文自然穿插。
- **隔离 Python 量化计算** — 开放计算脚本运行在无网络的独立 Docker 沙箱容器内，内置确定性金融计算库，绝不侵入主 API 进程。
- **只读核查与可追溯引用** — 关键论断绑定持久化原始记录（`[1]`、`[2]`），正式报告经只读核查员复核，修订保留旧版不静默覆盖原文。
- **多维度实时个股看板** — 多源行情并发获取与显式降级兜底，概览支持「曲线 / K线」双模式直切，并可一键带上下文「问 AI」。
- **透明公开预测战绩** — 冻结 US20 公开基准账本（猜错不删）与登录用户的个人任意标的预测清晰分离。

> **非目标边界：** 投资组合管理、选股筛选器（Screener）、策略回测与自动交易不在当前产品范围内。

---

## 系统架构

```mermaid
flowchart LR
    UI[React 工作台] -->|HTTP / SSE| API[FastAPI 网关]
    API --> LOOP[原生工具循环与 TODO 规划]
    LOOP <--> MODEL[OpenAI 兼容模型]
    LOOP --> TOOLS[工具注册表与专业角色]
    TOOLS --> DATA[行情 / 财报 / 宏观 / 新闻]
    DATA --> LOOP
    TOOLS --> VIS[真实句柄 ECharts 与安全 SVG]
    TOOLS -. 可选 .-> PY[隔离 Python 沙箱]
    TOOLS --> RAG[按作用域知识与记忆]
    LOOP --> OUT[图文与视觉产物穿插流式输出]
    OUT --> CHECK{正式报告?}
    CHECK -->|是| VERIFY[只读核查员]
    CHECK -->|普通对话| SAVE
    VERIFY --> SAVE[单事务原子落库]
    SAVE --> PG[(PostgreSQL + pgvector)]
    RAG --> PG
    API --> BENCH[US20 公开账本]
    BENCH --> SQLITE[(SQLite)]
```

<details>
<summary>目录结构</summary>

| 路径 | 职责说明 |
| :--- | :--- |
| `backend/api/` | FastAPI HTTP/SSE 网关、认证、配额与运行生命周期 |
| `backend/agent_runtime/` | 原生工具循环、专业角色、数据源适配器、SVG 净化与只读核查 |
| `backend/analysis_worker/` | 隔离 Docker Python 沙箱与确定性 `finsight` 计算库 |
| `backend/services/` & `backend/rag/` | 持久化存储、行情数据源、预测账本与按作用域检索 |
| `frontend/src/` | React 19 + TypeScript + Vite 前端、ECharts 与按域状态 |
| `tests/agent_eval/` | 60 题固定研究评测集与独立评分器 |
| `docs/` | 架构设计、事件与图表规范及生产运维手册 |

</details>

---

## 快速开始

### 1. 在线体验

打开 **[finsight-ai.chat](https://finsight-ai.chat/)**，点击「**直接看行情**」即可免登录浏览完整看板；使用 GitHub 或邮箱验证码登录后可体验完整 AI 研究。

### 2. Docker Compose 自托管

```bash
git clone https://github.com/kkkano/FinSight.git
cd FinSight
cp .env.server.example .env.server
docker compose --env-file .env.server up -d --build
```

可选 Profile：`--profile compute`（隔离 Python 沙箱）、`--profile local-ml`（本地向量/重排服务）、`--profile predictions`（US20 公开预测定时采集）。

### 3. 本地开发

环境要求：**Python 3.11+**、**Node.js 24+**、**PostgreSQL 16（`pgvector`）** 及任意 OpenAI 兼容模型接口。

```bash
# 后端
python -m venv .venv
python -m pip install -r requirements.txt
cp .env.example .env.runtime.local
python -m alembic upgrade head
python scripts/run_agent_runtime.py --env-file .env.runtime.local --host 127.0.0.1 --port 8000

# 前端
npm ci --prefix frontend
npm run dev --prefix frontend
```

---

## 贡献与文档

欢迎通过新增研究技能（`backend/agent_runtime/skills/`）、数据源适配器（`backend/agent_runtime/adapters/`）或金融计算函数（`backend/analysis_worker/`）参与贡献，详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

| 主题 | 文档 |
| :--- | :--- |
| 系统架构 | [docs/01_ARCHITECTURE.md](docs/01_ARCHITECTURE.md) |
| Agent 循环、专业角色与工具 | [docs/AGENTS_GUIDE.md](docs/AGENTS_GUIDE.md) |
| SSE 事件与图表/图解规范 | [docs/execution-event-contract.md](docs/execution-event-contract.md) · [docs/REPORT_CHART_SPEC.md](docs/REPORT_CHART_SPEC.md) |
| 事实核查与 RAG 架构 | [docs/HALLUCINATION_MITIGATION.md](docs/HALLUCINATION_MITIGATION.md) · [docs/05_RAG_ARCHITECTURE.md](docs/05_RAG_ARCHITECTURE.md) |
| 预测战绩与生产运维手册 | [docs/PREDICTION_TRACK_RECORD.md](docs/PREDICTION_TRACK_RECORD.md) · [docs/11_PRODUCTION_RUNBOOK.md](docs/11_PRODUCTION_RUNBOOK.md) |
| 完整文档索引 | [docs/DOCS_INDEX.md](docs/DOCS_INDEX.md) |

---

## 免责声明与协议

- **免责声明：** 本项目用于金融研究与工程实践，所有输出内容、图表与预测数据仅供参考，**不构成任何投资建议**。
- **开源协议：** [MIT License](LICENSE)
