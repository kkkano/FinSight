<div align="center">

# FinSight AI

**开源多智能体金融研究助手。查财报、核对行情，在新证据出现时重看上次的判断。**

<p align="center">
  <a href="README.md">English</a> · <a href="https://finsight-ai.chat/">在线体验 ↗</a> · <a href="#产品界面预览">演示</a> · <a href="#快速开始">快速开始</a> · <a href="docs/DOCS_INDEX.md">文档</a>
</p>

<a href="docs/assets/demo.gif">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/cover-cn-mobile.png" />
    <img src="docs/assets/cover-cn.png" alt="播放 FinSight 演示。苹果模拟财报中，服务收入增量从 30 亿降至 15 亿美元，本季只能补上 20 亿美元硬件缺口的 75%。" width="100%" />
  </picture>
</a>

<sub>点击封面播放 20.5 秒操作演示。封面、动图和截图使用同一套固定样例。线上版本见<a href="docs/11_PRODUCTION_RUNBOOK.md">生产运行手册</a>。</sub>

</div>

---

## 从一个问题开始研究

登录后试着问「苹果的服务收入增长能抵消硬件下滑吗？」选中回答里的一格数据或一段图表就能追问。点击回答下方的「⋯」，选择「跟踪这个问题」，选定股票后保存。等新财报、相关报道或关联预测有进展时，从首页打开「对照原判断」。核对随问题带入的材料，编辑后发送。新回答可以跳回原文。

| 我想做什么 | 从哪里开始 |
|---|---|
| 找回上次的判断 | 用 `Ctrl / ⌘ K` 搜正文，点击结果回到原消息。进入「全部研究」可查对话、报告、跟踪和个人预测。 |
| 看行情或比较两家公司 | 访客从欢迎页直接看行情。登录后在「自选与行情」查看来源和时点、选两只股票比较，或从个股指标带值提问。 |
| 核对一条预测 | 在关联股票的回答下方点击「⋯」并选择「日线预测」，也可从个股「我的研究」确认生成。复盘按预测 ID 读取入场条件与结果。另可查看[公开 US20 基准](https://finsight-ai.chat/track-record)。 |

前台对话首页每分钟更新会话摘要，首页和跟踪页每分钟读取跟踪清单，每五分钟检查已加载的标的及关联预测。自选与行情页每分钟检查报价、每五分钟检查日线。实际数据时点取决于市场和来源，页面会标出收盘价、缓存与读取失败。进入页面或从后台返回会按数据新鲜度补查。

## 产品界面预览

模拟财报中，上季服务收入同比增加 30 亿美元，本季增量降至 15 亿美元。两季硬件收入都同比减少了 20 亿美元。录屏从上次的回答开始，演示如何带着新季报追问，再点「查看引用的原研究」核对原始数字。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/updated-answer.png" />
  <img src="docs/assets/demo.gif" alt="查看原财报和图表区间，回到首页选择新季报，编辑追问并发送，读完新判断后打开引用的原回答。" width="100%" />
</picture>

| 操作 | 查看静态截图 |
|---|---|
| 接续上次的问题 | [对话首页](docs/assets/research-home.png) · [原回答与数据表](docs/assets/chat-research.png) · [区间追问](docs/assets/research-answer.png) · [对照新季报](docs/assets/updated-answer.png) |
| 比较公司 | [欢迎页](docs/assets/welcome.png) · [自选与双股对比](docs/assets/watchlist-markets.png) |
| 核对个股数据 | [日 K 线](docs/assets/dashboard-overview.png) · [财务](docs/assets/dashboard-financials.png) · [新闻](docs/assets/dashboard-news.png) · [技术指标](docs/assets/dashboard-technical.png) |
| 复盘预测 | [个人预测与原研究](docs/assets/prediction-review.png) · [公开 US20 样例记录](docs/assets/track-record.png) |

在仓库根目录安装前端依赖并启动免登录演示。

```bash
npm ci --prefix frontend
node frontend/e2e/research-preview.mjs
```

打开[对话首页](http://127.0.0.1:5174/chat)，在「跟踪变化」中点击苹果的问题，即可从原回答开始体验。顶部「重置回访数据」可恢复初始场景。演示账户、行情和回答都来自本地样例，正式应用的登录、行情和模型配置见[快速开始](#快速开始)。

---

## 核心特性

- **自主多角色研究** — 主研究员动态规划研究步骤，并按需并行委派 7 个专业角色（`price`、`technical`、`fundamental`、`news`、`macro`、`risk`、`deep_search`）。
- **图文与安全 SVG 混排** — 金融图表直接绑定真实行情/财报句柄，支持区间切换与 SVG/PNG/CSV 导出；概念与传导机制通过静态白名单净化的自适应 SVG 与正文自然穿插。
- **隔离 Python 量化计算** — 开放计算脚本运行在无网络的独立 Docker 沙箱容器内，内置确定性金融计算库，绝不侵入主 API 进程。
- **只读核查与可追溯引用** — 关键论断绑定持久化原始记录（`[1]`、`[2]`），正式报告经只读核查员复核，修订保留旧版不静默覆盖原文。
- **自选与行情** — 公司标志、近月收盘走势、曲线与 K 线、季度财务及技术指标，支持携带选区提问。
- **个人复盘与公开基准** — 冻结 US20 公开基准账本（猜错不删）与登录用户的个人任意标的预测清晰分离。

> **非目标边界：** 投资组合管理、选股筛选器（Screener）、策略回测与自动交易不在当前产品范围内。

---

## 系统架构

React 19 通过 HTTP 和 SSE 连接 FastAPI（Python 3.11+）。研究记录和检索数据存储在 PostgreSQL 16 与 pgvector 中。

```mermaid
flowchart LR
    UI[对话与行情工作区] -->|HTTP / SSE| API[FastAPI 网关]
    API --> LIB[本人研究检索与跟踪] --> PG
    LIB --> FEED[财报与报道线索]
    API --> PRED[个人预测与核对] --> PG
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
# 填好身份、模型、数据库和受信行情配置，给前后端指定唯一镜像标签。
docker compose -p finsight --env-file .env.server config --quiet
docker compose -p finsight --env-file .env.server build backend frontend
docker compose -p finsight --env-file .env.server up -d --wait postgres
# 仅用于已确认的新建空库。存量环境按运行手册核验备份与 revision。
docker compose -p finsight --env-file .env.server run --rm --no-deps backend python -m alembic upgrade head
docker compose -p finsight --env-file .env.server up -d --wait backend frontend
```

默认通过 Nginx 同源访问 API，使用 `http://127.0.0.1:5173/readyz` 检查就绪状态。若使用独立 API 域名，构建前设置 `VITE_API_BASE_URL`。`compute` 用于隔离计算，`local-ml` 用于私网向量与重排服务，`predictions` 启动公开基准看门狗。生产切换、采集开关和回滚见[运行手册](docs/11_PRODUCTION_RUNBOOK.md)。

### 3. 本地开发

环境要求：**Python 3.11+**、**Node.js 26**、**PostgreSQL 16（`pgvector`）** 及支持原生工具调用的 OpenAI 兼容模型接口。

```bash
# 后端
python -m venv .venv
# 激活虚拟环境。Windows PowerShell 使用 .\.venv\Scripts\Activate.ps1
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env.runtime.local
# 填好本机配置。在已授权的空开发库初始化，Alembic 从进程读取 FINSIGHT_POSTGRES_DSN。
python -m alembic upgrade head
python scripts/run_agent_runtime.py --env-file .env.runtime.local --host 127.0.0.1 --port 8000

# 前端
npm ci --prefix frontend
npm run dev --prefix frontend
```

---

## 文档

| 主题 | 文档 |
| :--- | :--- |
| 产品方案、路由与验收 | [完整实施计划](docs/plans/2026-12-26_conversation_first_research_product_plan.md) |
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
