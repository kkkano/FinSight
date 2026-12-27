<div align="center">

# FinSight AI

**Open-source financial research with AI agents. Check filings and market data, then revisit your conclusions as evidence changes.**

<p align="center">
  <a href="README_CN.md">简体中文</a> · <a href="https://finsight-ai.chat/">Live App ↗</a> · <a href="#product-tour">Tour</a> · <a href="#quick-start">Quick Start</a> · <a href="docs/DOCS_INDEX.md">Docs</a>
</p>

<a href="docs/assets/demo.gif">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/cover-mobile.png" />
    <img src="docs/assets/cover.png" alt="Play the FinSight demo. In a sample Apple filing, services growth falls from $3 billion to $1.5 billion, covering 75% of a $2 billion hardware decline." width="100%" />
  </picture>
</a>

<sub>Click the cover for a 20.5-second walkthrough in Chinese. All visuals use the same local sample data. See the <a href="docs/11_PRODUCTION_RUNBOOK.md">runbook</a> for the live release.</sub>

</div>

---

## Start with a question

After signing in, ask a question in Chat, such as “Can growth in Apple’s services offset a decline in hardware?” Select a table cell or chart interval to follow up. Open **⋯** under the answer, choose **跟踪这个问题** (Track this question), select a ticker and save. When a new filing, news lead or linked prediction appears on the home screen, open the update and review the draft before sending it. The new answer links back to the original research.

| Task | Where to start |
|---|---|
| Find an earlier conclusion | Press `Ctrl / ⌘ K` to search the text and reopen a specific turn. All Research also lists reports, tracked questions and personal predictions. |
| Check the market | Guests can open a public quote from Welcome. Signed-in users can compare two watchlist entries or ask about a specific company metric with its value and date attached. |
| Review a prediction | Choose **日线预测** (Daily prediction) from **⋯** under an answer linked to a ticker or start from a company page. Confirm the prediction and review its conditions and outcome by ID. The [public US20 benchmark](https://finsight-ai.chat/track-record) has a separate ledger. |

While visible, the chat home refreshes conversation summaries every minute. Home and Tracking check the tracking list every minute and look for filings, news and linked prediction updates every five minutes. Markets checks quotes every minute and daily prices every five minutes. Source timestamps, close prices, cached values and unavailable feeds are shown where applicable. Stale data is rechecked on return.

## Product Tour

In the sample filings, services revenue grew by $3 billion year over year last quarter and $1.5 billion this quarter. Hardware sales fell by $2 billion in each period. Watch the researcher open the latest filing, edit a follow-up and return to the earlier answer to check the figures.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/updated-answer.png" />
  <img src="docs/assets/demo.gif" alt="Inspect a chart interval, open a new filing from tracked updates, edit and send a follow-up, then reopen the original answer from the revised conclusion." width="100%" />
</picture>

| Task | Screenshots of the Chinese interface |
|---|---|
| Revisit a question | [Chat home](docs/assets/research-home.png) · [Answer and table](docs/assets/chat-research.png) · [Chart interval](docs/assets/research-answer.png) · [Updated answer](docs/assets/updated-answer.png) |
| Compare companies | [Welcome](docs/assets/welcome.png) · [Watchlist comparison](docs/assets/watchlist-markets.png) |
| Inspect a stock | [Daily candles](docs/assets/dashboard-overview.png) · [Financials](docs/assets/dashboard-financials.png) · [News](docs/assets/dashboard-news.png) · [Technical indicators](docs/assets/dashboard-technical.png) |
| Review a prediction | [Personal prediction and linked research](docs/assets/prediction-review.png) · [Sample US20 record](docs/assets/track-record.png) |

Start the local demo from the repository root. It signs you in with a sample account.

```bash
npm ci --prefix frontend
node frontend/e2e/research-preview.mjs
```

Open [Chat](http://127.0.0.1:5174/chat) and click the Apple question under **跟踪变化** to start with the original answer. Select **重置回访数据** from the top menu to restore the sample session. Quotes and answers come from local fixtures. See [Quick Start](#quick-start) for authentication, market data and model configuration.

---

## Key Features

- **Autonomous Multi-Role Research** — A lead researcher plans steps dynamically and fans out parallel tasks across 7 specialist profiles (`price`, `technical`, `fundamental`, `news`, `macro`, `risk`, `deep_search`).
- **Interleaved Charts & Safe SVG Visuals** — Financial charts bind directly to raw market/filing handles with interactive range switching and SVG/PNG/CSV export; conceptual diagrams render as theme-adaptive, static-sanitized SVGs inline with prose.
- **Isolated Python Quant Worker** — Quantitative scripts run inside a network-isolated Docker sandbox backed by a deterministic financial math library—never inside the API process.
- **Read-Only Verification & Citations** — Every claim links to raw persisted sources (`[1]`, `[2]`). Formal reports undergo read-only verification without silently overwriting already-streamed prose.
- **Watchlist and Markets** — Company logos, a month of daily closes, line and candlestick charts, financials, technical indicators and selection-based questions.
- **Personal Predictions and the US20 Benchmark** — Separates the public US20 five-session benchmark from private arbitrary-ticker user predictions.

> **Out of Scope:** Portfolio management, stock screening, strategy backtesting, and automated trading.

---

## Architecture

React 19 connects to FastAPI (Python 3.11+) over HTTP and SSE. PostgreSQL 16 with pgvector stores research records and search data.

```mermaid
flowchart LR
    UI[React Workspace] -->|HTTP / SSE| API[FastAPI Gateway]
    API --> LIB[Research search and tracking] --> PG
    LIB --> FEED[Filings and news leads]
    API --> PRED[Personal predictions and outcomes] --> PG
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
# Configure authentication, models, database, trusted market data and unique image tags.
docker compose -p finsight --env-file .env.server config --quiet
docker compose -p finsight --env-file .env.server build backend frontend
docker compose -p finsight --env-file .env.server up -d --wait postgres
# New, empty database only. For an existing deployment, verify backups and revision first.
docker compose -p finsight --env-file .env.server run --rm --no-deps backend python -m alembic upgrade head
docker compose -p finsight --env-file .env.server up -d --wait backend frontend
```

By default Nginx proxies API requests on the same origin. Check readiness at `http://127.0.0.1:5173/readyz`. For a separate API host, set `VITE_API_BASE_URL` before building. Optional profiles include `compute` for isolated jobs, `local-ml` for the private embedding and reranking worker, and `predictions` for the public benchmark watchdog. For production rollout, collection settings and rollback see the [runbook](docs/11_PRODUCTION_RUNBOOK.md).

### 3. Local Development

Requires **Python 3.11+**, **Node.js 26**, **PostgreSQL 16 (`pgvector`)**, and an OpenAI-compatible model with native tool calling.

```bash
# Backend
python -m venv .venv
# Activate the virtual environment. In Windows PowerShell use .\.venv\Scripts\Activate.ps1
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env.runtime.local
# Fill in local settings. Initialize an approved empty development DB with FINSIGHT_POSTGRES_DSN in the process.
python -m alembic upgrade head
python scripts/run_agent_runtime.py --env-file .env.runtime.local --host 127.0.0.1 --port 8000

# Frontend
npm ci --prefix frontend
npm run dev --prefix frontend
```

---

## Documentation

| Topic | Link |
| :--- | :--- |
| Product scope, routes and checks | [Implementation plan](docs/plans/2026-12-26_conversation_first_research_product_plan.md) |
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
