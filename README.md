<div align="center">

<img src="frontend/public/logo.svg" alt="FinSight AI Logo" width="76" height="76" />

# FinSight AI

**Autonomous Multi-Agent Financial Research & Visual Workbench**

*Native tool-calling research loop · Autonomous TODO planning · Multi-source market & filing fallback · Data-bound ECharts & safe freeform SVG visuals · Read-only verification*

<p align="center">
  <a href="https://finsight-ai.chat/"><img src="https://img.shields.io/badge/Live_Demo-finsight--ai.chat-6366F1?style=for-the-badge&logo=vercel&logoColor=white" alt="Live Demo" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10B981?style=for-the-badge" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Python-3.11+-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/FastAPI-SSE-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/PostgreSQL-16%20%2F%20pgvector-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL 16" />
</p>

<p align="center">
  <strong>English</strong> · <a href="README_CN.md">简体中文</a> · <a href="https://finsight-ai.chat/">Live Demo ↗</a> · <a href="https://finsight-ai.chat/track-record">Public Track Record ↗</a> · <a href="docs/DOCS_INDEX.md">Docs</a>
</p>

<a href="https://finsight-ai.chat/">
  <img src="docs/assets/demo.gif" alt="FinSight AI Product Walkthrough" width="100%" />
</a>

</div>

---

## Why FinSight?

Most financial AI demos either wrap an LLM around raw web search—hallucinating numbers and fabricating chart values—or lock reasoning into rigid multi-stage graphs that break on follow-up questions.

**FinSight AI** takes a strict evidence-first approach: a single **native tool-calling research runtime** (`backend/agent_runtime/`) where every quote, financial table, chart, and claim stays anchored to persisted raw records (`RunData`), integer citations (`[1]`, `[2]`), isolated Python calculations, and a read-only verifier.

| Dimension | Generic Finance Chatbot | Fixed Workflow Graph | FinSight AI |
| :--- | :--- | :--- | :--- |
| **Orchestration** | Single-turn prompt + web snippets | Hardcoded stages / regex intent routing | **Native tool-calling loop** with autonomous TODO planning & 1-level parallel specialist delegation |
| **Charts & Visuals** | Model retypes numbers into JSON/Markdown | Static templates | **Interleaved data-bound ECharts/Tables** (`render_chart` / `render_table` + `/chart-range`) & **sanitized freeform SVG diagrams** (`render_svg`) |
| **Quantitative Math** | Mental math by the LLM | Limited built-in scripts | **Isolated Docker Python worker** (`run_python`) + deterministic `finsight` compute library |
| **Hallucination Control** | Prompt-only disclaimers | Post-hoc rewriting | **Read-only verifier** (up to 4 turns / 90s) + inline integer citations + versioned revisions |
| **Accountability** | No public track record | Cherry-picked examples | **Public immutable US20 5-day prediction ledger** compared against an always-bullish baseline |

---

## Product Tour

<table>
  <tr>
    <td width="50%">
      <a href="docs/assets/dashboard-overview.png"><img src="docs/assets/dashboard-overview.png" alt="Live Market Overview & Curve/K-Line Toggle" width="100%" /></a>
      <p align="center"><sub><strong>Market Overview</strong> — Real quotes, interactive Curve / K-Line toggle, and source-attributed KPIs</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/chat-research.png"><img src="docs/assets/chat-research.png" alt="Evidence-Backed AI Research Chat with Interleaved ECharts and SVG" width="100%" /></a>
      <p align="center"><sub><strong>AI Research Chat</strong> — Folded TODOs, inline citations <code>[1]</code>, data-bound ECharts, and safe freeform SVG diagrams</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <a href="docs/assets/dashboard-financials.png"><img src="docs/assets/dashboard-financials.png" alt="Quarterly Financials & Margins" width="100%" /></a>
      <p align="center"><sub><strong>Quarterly Financials</strong> — Multi-quarter P&amp;L statements and dual-axis revenue/margin charts</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/dashboard-technical.png"><img src="docs/assets/dashboard-technical.png" alt="Technical K-Line & Auto S/R" width="100%" /></a>
      <p align="center"><sub><strong>Technical K-Line</strong> — Candlesticks, auto support/resistance levels, and 12 indicator signals</sub></p>
    </td>
  </tr>
</table>

<details>
<summary>More Screenshots (Minimal Vector Landing Page, News Sentiment &amp; Public Track Record)</summary>
<br />
<table>
  <tr>
    <td width="50%">
      <a href="docs/assets/welcome.png"><img src="docs/assets/welcome.png" alt="FinSight Minimal Landing Page" width="100%" /></a>
      <p align="center"><sub><strong>Landing Page</strong> — Pure dark/light layout with adaptive SVG capability diagram, GitHub / Email OTP auth, and guest market access</sub></p>
    </td>
    <td width="50%">
      <a href="docs/assets/dashboard-news.png"><img src="docs/assets/dashboard-news.png" alt="News Sentiment & Catalysts" width="100%" /></a>
      <p align="center"><sub><strong>News &amp; Sentiment</strong> — Source reliability scoring, sentiment distribution, and catalyst feed</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <a href="docs/assets/track-record.png"><img src="docs/assets/track-record.png" alt="Public US20 Track Record & Personal Predictions" width="100%" /></a>
      <p align="center"><sub><strong>Public Track Record</strong> — US20 benchmark vs. personal predictions scope switcher, searchable ticker &amp; grouped status popovers, and transparent scoring rules</sub></p>
    </td>
  </tr>
</table>
</details>

---

## Core Capabilities

- **Native Multi-Role Research Runtime & Autonomous TODOs** — One native tool-calling loop (`backend/agent_runtime/loop.py`) shared by the lead researcher and 7 declarative specialist profiles (`price`, `technical`, `fundamental`, `news`, `macro`, `risk`, `deep_search`). The lead researcher maintains an autonomous TODO checklist (`update_plan`) and fans out 1-level parallel specialist tasks via `spawn_agents` sharing run data and budgets.
- **Unified Tool Envelope, Multi-Source Fallback & Pluggable Skills** — Every tool returns a structured `ToolResult` (`status`, `kind`, raw `data`, source, timestamp, notes, error). Daily price retrieval supports multi-source fallback with indicator warmup (`adapters/daily_prices.py`), macro calendars pull official Fed/BLS/BEA schedules (`adapters/economic_calendar.py`), providers swap cleanly via `set_provider`, and Markdown research/visual skills (`backend/agent_runtime/skills/`) snapshot per run.
- **Verifiable Data Handles & Context Compaction** — Raw market, filing, and news payloads are stored under owner/session/run isolation (`RunData`) with type-specific TTLs and integer citation IDs. Older tool turns compact into re-readable stubs accessible via paginated `read_data`, and `strict_selection` enforces scoped visibility across read/compute/chart tools.
- **Interleaved ECharts, Safe Freeform SVG & Isolated Python Compute** — `render_chart` and `render_table` bind directly to real data handles with interactive range switching (`POST /api/execute/chart-range`) and SVG/PNG/CSV export; `render_svg` produces conceptual/mechanism vector diagrams rebuilt through a strict static XML whitelist (`svg_sanitizer.py`) and rendered in theme-adaptive isolated `Blob` `<img>` sandboxes (`SvgArtifactView.tsx`), interleaved inline with prose via `blocks.py`. `run_python` dispatches open quantitative code to an isolated `analysis_worker` container with the deterministic `finsight` library—never falling back into the API process.
- **Read-Only Fact Verification & Versioned Delivery** — Regular chats stream and deliver directly; formal reports and explicit user revisions undergo read-only verification (`read_data`, `run_python`, `submit_review` only; capped at 4 turns / 90s). Verifier findings never silently overwrite already-streamed prose; revisions preserve `revision_of` history and commit atomically across 4 PostgreSQL tables.
- **Resilient Market Workspace** — Primary workspace views (`Today`, `Dashboard`, `Chat`, `History`) alongside independent `Track Record` and read-only `Shared Report` pages. Dashboard sections fetch concurrently with multi-source fallback, explicit timestamps, and an interactive **Curve / K-Line** toggle right on Market Overview.
- **Public Benchmark & Personal Prediction Track Record** — `/track-record` separates the frozen US20 public benchmark ledger (isolated persistent SQLite, searchable 20-ticker filter, grouped status popover, keeping every miss visible) from authenticated personal arbitrary-ticker `Prediction / Outcome` records in PostgreSQL via a top scope switcher.
- **Scoped Knowledge Base** — Supports session memory, working set, and user knowledge base with lexical retrieval by default and optional hosted semantic embeddings or a dedicated `local-ml` worker.

> **Explicit Non-Goals:** Portfolio management, stock screening, strategy backtesting, and automated trading are intentionally outside the current product scope.

---

## Architecture

Production traffic runs exclusively on `backend/agent_runtime/` (legacy LangGraph orchestration has been retired and is retained only inside `tests/agent_eval/reference/` for benchmark comparison).

```mermaid
flowchart LR
    UI[React Terminal Workspace] -->|HTTP / SSE & /chart-range| API[FastAPI Execution Gateway]
    API -->|TTL-scoped recent_run_ids| LOOP[Native Tool-Calling Loop & TODO Plan]
    LOOP <--> MODEL[OpenAI-Compatible LLM]
    LOOP --> TOOLS[Tool Registry & Unified Envelope]
    TOOLS --> DATA[RunData Raw Records / Multi-Source & Official Calendars]
    DATA --> LOOP
    TOOLS --> ART[Data-Bound ECharts / Tables & Sanitized Freeform SVG]
    TOOLS -. optional compute profile .-> JOB[Isolated Python Worker + finsight lib]
    TOOLS --> RAG[Scoped Knowledge & Memory]
    LOOP --> ANSWER[Interleaved Prose & Visual Blocks]
    ANSWER --> MODE{Formal Report or Explicit Revision?}
    MODE -->|Yes| REVIEW[Read-Only Verifier]
    MODE -->|Standard Chat| ATOMIC
    REVIEW --> REVISE[Structured Findings & Bounded Revision]
    REVISE --> ATOMIC[Atomic 4-Table Commit + Lease Release]
    ATOMIC -->|persistence_status=saved| UI
    ATOMIC --> PG[(PostgreSQL + pgvector)]
    RAG --> PG
    API --> USERPRED[User Prediction / Outcome]
    USERPRED --> PG
    API --> BENCH[Public US20 Benchmark]
    BENCH --> LEDGER[(Isolated Persistent SQLite)]
```

### Repository Map

| Path | Responsibility |
| :--- | :--- |
| `backend/api/` | HTTP/SSE gateways, authentication, owner isolation, quotas, and run lifecycle |
| `backend/agent_runtime/` | Native research loop, specialist profiles, tool catalog, data handles, compactor, verifier, and finalization |
| `backend/analysis_worker/` | Isolated Python compute container and deterministic `finsight` financial library |
| `backend/services/` & `backend/rag/` | Persistence, market data providers, independent prediction services, and scoped retrieval |
| `frontend/src/` | React 19 + TypeScript + Vite SPA, domain stores, OpenAPI-typed clients, and lazy-loaded ECharts |
| `tests/agent_eval/` | 60-prompt fixed evaluation suite, recorded tool replay, independent grader, and reference baselines |
| `docs/` | Architecture specs, agent guide, verification contracts, and production runbooks |

---

## Quick Start

### Option 1: Try the Live App

Visit **[finsight-ai.chat](https://finsight-ai.chat/)** to explore live market dashboards immediately (click **Direct Market View** / 直接看行情), check the [Public Track Record](https://finsight-ai.chat/track-record), or sign in with GitHub / Email OTP for full AI research.

### Option 2: Self-Host with Docker Compose

Requires **Docker** and **Compose v2**.

```bash
git clone https://github.com/kkkano/FinSight.git
cd FinSight

# Copy the server template and fill in PostgreSQL, Auth, and your LLM API settings
cp .env.server.example .env.server

# Start PostgreSQL, FastAPI backend, and React frontend
docker compose --env-file .env.server up -d --build
```

Optional Compose profiles:
- `compute` — isolated Python sandbox worker for `run_python`
- `local-ml` — optional local embedding/reranker worker (disabled by default)
- `predictions` — scheduled US20 public prediction ledger worker

### Option 3: Local Development

**Prerequisites:** Python 3.11+, Node.js 26 (CI/Docker uses 26; verified locally on 24.14.1), PostgreSQL 16 (`pgvector`), and any OpenAI-compatible LLM endpoint.

```bash
# 1. Backend virtual environment & dependencies
python -m venv .venv
# Activate: .venv/Scripts/activate (Windows) or source .venv/bin/activate (macOS/Linux)
python -m pip install -r requirements.txt

# 2. Configure local environment (kept out of git)
# Provide FINSIGHT_POSTGRES_DSN, auth settings, and:
#   FINSIGHT_AGENT_API_BASE=...
#   FINSIGHT_AGENT_MODEL=...
#   FINSIGHT_AGENT_API_KEY=...
cp .env.example .env.runtime.local

# 3. Run database migrations & start the agent runtime
python -m alembic upgrade head
python scripts/run_agent_runtime.py --env-file .env.runtime.local --host 127.0.0.1 --port 8000

# 4. Start the frontend dev server
npm ci --prefix frontend
npm run dev --prefix frontend
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/11_PRODUCTION_RUNBOOK.md](docs/11_PRODUCTION_RUNBOOK.md) for full database, authentication, and deployment details.

---

## Testing & Evaluation

```bash
# Core agent runtime & tool envelope tests
python -m pytest backend/tests/test_agent_runtime.py backend/tests/test_runtime_envelope.py -q

# Frontend unit tests & production build check
npm run test:unit --prefix frontend
npm run build --prefix frontend
```

FinSight also ships a reproducible benchmark suite under `tests/agent_eval/` featuring **60 fixed research prompts**, deterministic tool-output replay, independent content grading, and separate error-injected vs. clean-sample scoring for the read-only verifier.

---

## Extending & Contributing

Contributions are welcome! Three clean extension points make it easy to add capabilities without touching the core loop:

1. **Research Skills (`backend/agent_runtime/skills/`)** — Add domain-specific Markdown analysis playbooks (e.g., semiconductor cycles, SaaS unit economics, bank balance-sheet checks) automatically surfaced via `GET /api/skills` and `load_skill`.
2. **Data Providers (`backend/agent_runtime/adapters/`)** — Plug in new market, filing, macro, or news feeds via the unified `ToolResult` envelope and `set_provider`.
3. **Deterministic Finance Helpers (`backend/analysis_worker/`)** — Contribute audited quantitative helpers available to `run_python`.

Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/AGENTS_GUIDE.md](docs/AGENTS_GUIDE.md) before opening a pull request.

---

## Documentation

| Topic | Document |
| :--- | :--- |
| System Architecture & Data Flow | [docs/01_ARCHITECTURE.md](docs/01_ARCHITECTURE.md) |
| Agent Loop, Specialist Profiles & Tools | [docs/AGENTS_GUIDE.md](docs/AGENTS_GUIDE.md) |
| SSE Execution Event Contract | [docs/execution-event-contract.md](docs/execution-event-contract.md) |
| Read-Only Verification & Hallucination Governance | [docs/HALLUCINATION_MITIGATION.md](docs/HALLUCINATION_MITIGATION.md) |
| Data-Bound Report & Chart Specification | [docs/REPORT_CHART_SPEC.md](docs/REPORT_CHART_SPEC.md) |
| Scoped RAG & Knowledge Architecture | [docs/05_RAG_ARCHITECTURE.md](docs/05_RAG_ARCHITECTURE.md) |
| Public US20 Prediction Track Record Protocol | [docs/PREDICTION_TRACK_RECORD.md](docs/PREDICTION_TRACK_RECORD.md) |
| Model Selection & Budgets | [docs/MODEL_SELECTION.md](docs/MODEL_SELECTION.md) |
| Production Runbook & Rollback Guide | [docs/11_PRODUCTION_RUNBOOK.md](docs/11_PRODUCTION_RUNBOOK.md) |
| Full Documentation Index | [docs/DOCS_INDEX.md](docs/DOCS_INDEX.md) |

---

## Disclaimer & License

- **Disclaimer:** FinSight AI is built for financial research and software engineering practice. All outputs, charts, and forecasts are for informational purposes only and do **not** constitute investment advice.
- **License:** Released under the [MIT License](LICENSE).
