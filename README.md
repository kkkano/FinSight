<div align="center">

<img src="frontend/public/logo.svg" alt="FinSight AI Logo" width="72" height="72" />

# FinSight AI

**Evidence-First Multi-Agent Financial Research & Visual Workbench**

*Autonomous research loop · Multi-source market & filing data · Interactive ECharts & safe SVG visuals · Read-only verification*

<p align="center">
  <a href="https://finsight-ai.chat/"><img src="https://img.shields.io/badge/Live_Demo-finsight--ai.chat-6366F1?style=for-the-badge&logo=vercel&logoColor=white" alt="Live Demo" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10B981?style=for-the-badge" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Python-3.11+-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/FastAPI-SSE-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/PostgreSQL-16%20%2F%20pgvector-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL 16" />
</p>

<p align="center">
  <strong>English</strong> · <a href="README_CN.md">简体中文</a> · <a href="https://finsight-ai.chat/">Live Demo ↗</a> · <a href="https://finsight-ai.chat/track-record">Track Record ↗</a> · <a href="docs/DOCS_INDEX.md">Docs</a>
</p>

<a href="https://finsight-ai.chat/">
  <img src="docs/assets/demo.gif" alt="FinSight AI Product Walkthrough" width="100%" />
</a>

</div>

---

## Why FinSight?

Generic financial AI tools either hallucinate numbers from web snippets or trap research inside rigid workflow graphs.

**FinSight AI** runs on a single **native tool-calling research runtime** where every quote, financial table, chart, and claim stays bound to verifiable raw records, clickable citations (`[1]`, `[2]`), isolated Python calculations, and read-only fact verification.

| | Generic Finance Chatbot | Fixed Workflow Graph | FinSight AI |
| :--- | :--- | :--- | :--- |
| **Research Loop** | Single-turn prompt + search | Hardcoded stages & regex | **Native tool loop** with autonomous TODOs & parallel specialists |
| **Visuals** | LLM-retyped numbers | Static chart templates | **Data-bound ECharts/Tables** & **sanitized freeform SVG** inline |
| **Quant Compute** | LLM mental math | Fixed helper scripts | **Isolated Docker Python worker** + deterministic `finsight` lib |
| **Fact Checking** | Prompt disclaimers | Silent text rewriting | **Read-only verifier**, inline citations & versioned revisions |
| **Track Record** | None | Cherry-picked examples | **Public immutable US20 5-day ledger** vs. always-bullish baseline |

---

## Product Tour

<table>
  <tr>
    <td width="50%">
      <a href="docs/assets/dashboard-overview.png"><img src="docs/assets/dashboard-overview.png" alt="Market Overview with Curve and K-Line Toggle" width="100%" /></a>
      <p align="center"><sub><strong>Market Overview</strong> — Live quotes, Curve / K-Line toggle &amp; source-attributed KPIs</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/chat-research.png"><img src="docs/assets/chat-research.png" alt="AI Research Chat with Interleaved ECharts and SVG" width="100%" /></a>
      <p align="center"><sub><strong>AI Research Chat</strong> — Citations, data-bound ECharts &amp; safe mechanism SVG diagrams</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <a href="docs/assets/dashboard-financials.png"><img src="docs/assets/dashboard-financials.png" alt="Quarterly Financials" width="100%" /></a>
      <p align="center"><sub><strong>Quarterly Financials</strong> — Multi-quarter P&amp;L statements &amp; dual-axis margin trends</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/dashboard-technical.png"><img src="docs/assets/dashboard-technical.png" alt="Technical K-Line & Auto S/R" width="100%" /></a>
      <p align="center"><sub><strong>Technical K-Line</strong> — Candlesticks, auto support/resistance &amp; 12 indicator signals</sub></p>
    </td>
  </tr>
</table>

<details>
<summary>More Screenshots — Landing Page, News Sentiment &amp; Track Record</summary>
<br />
<table>
  <tr>
    <td width="50%">
      <a href="docs/assets/welcome.png"><img src="docs/assets/welcome.png" alt="FinSight Landing Page" width="100%" /></a>
      <p align="center"><sub><strong>Landing Page</strong> — Clean dark/light cover with adaptive SVG capability overview</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/dashboard-news.png"><img src="docs/assets/dashboard-news.png" alt="News & Sentiment" width="100%" /></a>
      <p align="center"><sub><strong>News &amp; Catalysts</strong> — Source reliability scoring, sentiment &amp; event timeline</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <a href="docs/assets/track-record.png"><img src="docs/assets/track-record.png" alt="Track Record" width="100%" /></a>
      <p align="center"><sub><strong>Track Record</strong> — Public US20 benchmark &amp; personal predictions with searchable filters</sub></p>
    </td>
  </tr>
</table>
</details>

---

## Key Features

- **Autonomous Multi-Role Research** — A lead researcher plans steps dynamically and fans out parallel tasks across 7 specialist profiles (`price`, `technical`, `fundamental`, `news`, `macro`, `risk`, `deep_search`).
- **Interleaved Charts & Safe SVG Visuals** — Financial charts bind directly to raw market/filing handles with interactive range switching and SVG/PNG/CSV export; conceptual diagrams render as theme-adaptive, static-sanitized SVGs inline with prose.
- **Isolated Python Quant Worker** — Quantitative scripts run inside a network-isolated Docker sandbox backed by a deterministic financial math library—never inside the API process.
- **Read-Only Verification & Citations** — Every claim links to raw persisted sources (`[1]`, `[2]`). Formal reports undergo read-only verification without silently overwriting already-streamed prose.
- **Real-Time Market Dashboard** — Concurrent multi-source quotes, Curve / K-Line toggle on Overview, quarterly financials, technical indicators, and one-click *Ask AI* handoff.
- **Transparent Prediction Track Record** — Separates the public immutable US20 5-day benchmark from private arbitrary-ticker user predictions.

> **Out of Scope:** Portfolio management, stock screening, strategy backtesting, and automated trading.

---

## Architecture

```mermaid
flowchart LR
    UI[React Workspace] -->|HTTP / SSE| API[FastAPI Gateway]
    API --> LOOP[Native Tool Loop & TODOs]
    LOOP <--> MODEL[OpenAI-Compatible LLM]
    LOOP --> TOOLS[Tool Registry & Specialists]
    TOOLS --> DATA[Market / SEC / Macro / News]
    DATA --> LOOP
    TOOLS --> VIS[Data-Bound ECharts & Safe SVG]
    TOOLS -. optional .-> PY[Isolated Python Worker]
    TOOLS --> RAG[Scoped Knowledge & Memory]
    LOOP --> OUT[Interleaved Prose & Visuals]
    OUT --> CHECK{Formal Report?}
    CHECK -->|Yes| VERIFY[Read-Only Verifier]
    CHECK -->|Chat| SAVE
    VERIFY --> SAVE[Atomic Commit]
    SAVE --> PG[(PostgreSQL + pgvector)]
    RAG --> PG
    API --> BENCH[Public US20 Ledger]
    BENCH --> SQLITE[(SQLite)]
```

<details>
<summary>Repository Structure</summary>

| Path | Responsibility |
| :--- | :--- |
| `backend/api/` | FastAPI HTTP/SSE gateways, authentication, quotas & run lifecycle |
| `backend/agent_runtime/` | Native tool loop, specialist profiles, adapters, visual sanitizers & verifier |
| `backend/analysis_worker/` | Isolated Docker Python sandbox & deterministic `finsight` compute library |
| `backend/services/` & `backend/rag/` | Persistence, market providers, prediction ledgers & scoped retrieval |
| `frontend/src/` | React 19 + TypeScript + Vite SPA, ECharts & domain stores |
| `tests/agent_eval/` | 60-prompt fixed evaluation benchmark & independent grader |
| `docs/` | Architecture specs, event contracts & production runbooks |

</details>

---

## Quick Start

### 1. Try Online

Open **[finsight-ai.chat](https://finsight-ai.chat/)**, click **Direct Market View** to browse dashboards without signing in, or log in with GitHub / Email OTP for full AI research.

### 2. Self-Host with Docker Compose

```bash
git clone https://github.com/kkkano/FinSight.git
cd FinSight
cp .env.server.example .env.server
docker compose --env-file .env.server up -d --build
```

Optional profiles: `--profile compute` (isolated Python worker), `--profile local-ml` (local embedding/reranker), `--profile predictions` (US20 benchmark scheduler).

### 3. Local Development

Requires **Python 3.11+**, **Node.js 24+**, **PostgreSQL 16 (`pgvector`)**, and any OpenAI-compatible LLM API.

```bash
# Backend
python -m venv .venv
python -m pip install -r requirements.txt
cp .env.example .env.runtime.local
python -m alembic upgrade head
python scripts/run_agent_runtime.py --env-file .env.runtime.local --host 127.0.0.1 --port 8000

# Frontend
npm ci --prefix frontend
npm run dev --prefix frontend
```

---

## Contributing & Documentation

Contributions are welcome via new research skills (`backend/agent_runtime/skills/`), data adapters (`backend/agent_runtime/adapters/`), or quant helpers (`backend/analysis_worker/`). See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

| Topic | Link |
| :--- | :--- |
| System Architecture | [docs/01_ARCHITECTURE.md](docs/01_ARCHITECTURE.md) |
| Agent Loop, Specialists & Tools | [docs/AGENTS_GUIDE.md](docs/AGENTS_GUIDE.md) |
| SSE Event & Visual Artifact Specs | [docs/execution-event-contract.md](docs/execution-event-contract.md) · [docs/REPORT_CHART_SPEC.md](docs/REPORT_CHART_SPEC.md) |
| Fact Verification & RAG | [docs/HALLUCINATION_MITIGATION.md](docs/HALLUCINATION_MITIGATION.md) · [docs/05_RAG_ARCHITECTURE.md](docs/05_RAG_ARCHITECTURE.md) |
| Track Record & Production Runbook | [docs/PREDICTION_TRACK_RECORD.md](docs/PREDICTION_TRACK_RECORD.md) · [docs/11_PRODUCTION_RUNBOOK.md](docs/11_PRODUCTION_RUNBOOK.md) |
| Complete Docs Index | [docs/DOCS_INDEX.md](docs/DOCS_INDEX.md) |

---

## Disclaimer & License

- **Disclaimer:** Built for financial research and engineering practice. All outputs, charts, and forecasts are for informational purposes only and do **not** constitute investment advice.
- **License:** [MIT License](LICENSE)
