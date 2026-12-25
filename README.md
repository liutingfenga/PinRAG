<div align="center">

<p align="center">
  <img src="./docs/images/pinrag.svg" width="100%" alt="PinRAG · Pin each answer to its source. The 15-minute chat response target comes from row 8 of the current spreadsheet.">
</p>

<h3>Pin every answer to its exact source — verifiable, traceable, and refusal-safe enterprise RAG.</h3>
<p><i>Self-hosted knowledge base with deterministic Green / Yellow / Red confidence gates in 2 containers.</i></p>

<p align="center">
  <a href="#-quick-start"><img alt="Status" src="https://img.shields.io/badge/version-0.1.0--dev.0_preview-6756e8?style=flat-square&labelColor=191b38"></a>
  <a href="./deploy/docker-compose.yml"><img alt="Docker" src="https://img.shields.io/badge/Docker-2_Containers-2496ED?style=flat-square&labelColor=191b38&logo=docker&logoColor=white"></a>
  <a href="./deploy/docker-compose.yml"><img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-16_+_pgvector-4169E1?style=flat-square&labelColor=191b38&logo=postgresql&logoColor=white"></a>
  <a href="./deploy/sample-data/golden.json"><img alt="Offline Cases" src="https://img.shields.io/badge/offline_eval-30_cases-087f70?style=flat-square&labelColor=191b38"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-6756e8?style=flat-square&labelColor=191b38"></a>
</p>

<p align="center">
  <b>English</b> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#-web-workbench-demo">Web Workbench Demo</a> ·
  <a href="#-why-pinrag">Why PinRAG</a> ·
  <a href="#-core-features">Features</a> ·
  <a href="#-use-cases">Use Cases</a> ·
  <a href="#-system-architecture">Architecture</a> ·
  <a href="#-quick-start">Quick Start</a> ·
  <a href="#-roadmap">Roadmap</a> ·
  <a href="#-docs--contributing">Docs &amp; Contributing</a>
</p>

</div>

---

## 🖥️ Web Workbench Demo

The repository includes a synthetic **e-commerce customer-service** dataset for a quick UI preview. Demo mode renders the workspace overview, evidence coverage, QA outcomes, and recent activity from local frontend data, so it works without PostgreSQL, model keys, or an account.

![PinRAG web workbench in light and dark modes](./docs/images/web-workbench-themes.png)

<p align="center">
  <a href="./docs/images/web-workbench-ecommerce-light.png">View light mode</a> ·
  <a href="./docs/images/web-workbench-ecommerce-dark.png">View dark mode</a>
</p>

```bash
pnpm install
pnpm dev:web:demo
```

Open `http://localhost:5173/workspaces/ecommerce-demo/overview` after startup. Use `pnpm dev:web` when connecting the workbench to the real API and server-side authentication.

---

## 💡 Why PinRAG?

**PinRAG** is an open-source, self-hosted RAG knowledge base built for **verifiable answers**. It searches only **active document versions** and pins every answer to its exact source location (Excel sheet & row, PDF page, Word paragraph, or text line). When evidence is missing or ambiguous, PinRAG uses **deterministic confidence gates** to return candidate passages for review or decline before calling a generator.

Most RAG prototypes look impressive in demos and break in real business workflows for predictable reasons. PinRAG addresses them at the storage and gating layers:

| Production Pain Point | Common RAG Failure | PinRAG Approach |
| :--- | :--- | :--- |
| **Misaligned complex tables** | Multi-row merged Excel headers break during chunking and cite adjacent rows | Expands 1–8 merged header rows and pins every row to `{ sheet, row }` |
| **Stale policy leakage** | Superseded SOP chunks stay searchable after uploading a replacement | Atomic version swap: active only after parse + index succeed; old citations expire (`404`) |
| **Unsupported hallucinations** | LLMs invent figures or rules when docs are silent or incomplete | Code-level 🟢/🟡/🔴 deterministic gate; Red declines before calling any generation LLM |
| **Heavy infrastructure** | Maintaining Elasticsearch, Milvus, Redis, and MinIO for internal docs | **2 containers total** (NestJS app + PostgreSQL 16); offline demo needs zero API keys |

---

## ✨ Core Features

### 1. Deterministic 3-State Confidence Gate (No LLM Self-Rating)

Instead of asking an LLM how confident it feels, PinRAG checks **alphanumeric code presence, term coverage, competing matches, and verbatim evidence reproduction** in code. Colors represent evidence handling decisions, not a probability that an answer is correct:

| Gate | Reason (`reason`) | System Behavior | Demo Example |
| :--- | :--- | :--- | :--- |
| 🟢 **Green (Answer)** | `SUPPORTED` | Single unambiguous match with all required terms, coverage ≥ 80%, score ≥ 0.45, and verbatim match | `CS-01 在线客服首次响应时限` → Row 8 of `support-v2.xlsx` (15 min) |
| 🟡 **Yellow (Review)** | `AMBIGUOUS` / `PARTIAL` / `UNVERIFIED` | Competing rows, partial conditions, low score, or unverified LLM rewrite; leaves `answer` null and returns up to 3 candidate citations | `CS-01 首次响应时限` (channel omitted) or `续约通知需要盖章吗` (seal not stated) |
| 🔴 **Red (Decline)** | `NO_EVIDENCE` | Missing numeric code or term coverage < 42%; returns no citations and **skips LLM generation** | `积分兑换规则` or `违约金上限是多少` |

<details>
<summary><b>View sample <code>POST /v1/questions</code> response (pinned to row 8 of <code>support-v2.xlsx</code>)</b></summary>

```json
{
  "requestId": "7f3c8d12-...",
  "status": "green",
  "reason": "SUPPORTED",
  "answer": "客服方案=CS-01 | 首次响应/渠道=在线客服 | 首次响应/时限=15 | 单位=分钟",
  "citations": [
    {
      "id": "c1a9b2e0-...",
      "key": "support",
      "versionId": "a91d4f20-...",
      "text": "客服方案=CS-01 | 首次响应/渠道=在线客服 | 首次响应/时限=15 | 单位=分钟",
      "location": { "kind": "xlsx", "sheet": "客服响应", "row": 8 }
    }
  ],
  "generationCalled": false
}
```

</details>

### 2. Exact Source Pinning & Multi-Format Parsing

Every chunk retains 1-based source coordinates that can be inspected at any time via `GET /v1/citations/{id}`:

| Format | Anchor (`location`) | Parsing Behavior & Current Limits |
| :--- | :--- | :--- |
| **XLSX** | `{ kind: "xlsx", sheet, row }` | Expands 1–8 contiguous merged header rows and skips hidden sheets; fails fast on formulas, error cells, or data-area merges to prevent silent row drift |
| **PDF** | `{ kind: "pdf", page }` | Text-based PDFs up to 100 pages; rejects the file with `NO_TEXT_PAGES` if any page has no extractable text (run OCR on scans before upload) |
| **DOCX** | `{ kind: "docx", paragraph }` | Preserves main-document paragraph numbering including empty paragraphs |
| **MD / TXT** | `{ kind: "text", line }` | UTF-8 line-based chunking preserving true 1-based line numbers across blank lines |

### 3. Atomic Document Versioning

* **SHA-256 Deduplication**: Re-uploading identical content with the same logical `key`, format, header setting, and vector profile reuses the active or queued version.
* **Transactional Switch**: Uses PostgreSQL advisory locks (`pg_advisory_xact_lock`) and `pg-boss` queues so a replacement becomes `active` only after parsing and embedding succeed.
* **Automatic Expiration**: Archived versions leave search immediately, and lookups to expired citations return `404`.

### 4. Single-DB Hybrid Retrieval & Offline-First BYO-API

* **Hybrid Ranking**: Searches only `active` versions by combining **BM25 keyword matching** (Chinese uni/bigram + alphanumeric code tokenization, 60%) with **pgvector cosine similarity** (40%), plus optional Rerank over the top 10 candidates (40% retrieval / 60% rerank).
* **Offline-First & BYO-API**: Defaults to local 256-dim hashed vectors and verbatim extractive checks—**zero external API keys required**. When ready, independently configure HTTPS OpenAI-compatible `EMBEDDING`, `RERANK`, or `LLM` endpoints in `.env`.

---

## 💼 Use Cases

| Scenario | Typical Documents | How PinRAG Helps |
| :--- | :--- | :--- |
| **Customer Support SLAs & Helpdesk** | Multi-header response spreadsheets (XLSX), agent playbooks (DOCX) | Distinguishes identical numbers across channels (Row 8 live chat vs. Row 9 callback) and retires superseded SLAs (30 min → 15 min) upon upload |
| **Contract & Internal Approval Checks** | Agreements (DOCX), clause appendices (PDF) | Pins exact paragraphs/pages, flags missing conditions for human review, and declines unspecified terms *(demo legal fixtures are synthetic and not legal advice)* |
| **Internal SOPs & Technical Ops** | Runbooks, troubleshooting guides (MD / TXT / PDF) | Combines exact code/identifier matching (BM25 + numeric code checks) with semantic search so models never fabricate thresholds or procedures |

---

## 🏗️ System Architecture

PinRAG runs as a **2-container, single-database stack**—no external Elasticsearch, Milvus, Redis, or MinIO required:

```mermaid
flowchart LR
  Client["REST API / CLI / Future Web UI"] --> Api["PinRAG App Container (NestJS + TypeScript)"]

  subgraph AppCore["Core Pipeline"]
    direction TB
    Ingest["Document Parser (@pinrag/doc-parser) · XLSX/PDF/DOCX/MD/TXT"]
    Queue["Async Worker (pg-boss)"]
    Search["Hybrid Search (@pinrag/rag-core) · BM25 60% + pgvector 40%"]
    Gate["Deterministic 3-State Gate · 🟢 Answer / 🟡 Review / 🔴 Decline"]
  end

  Api --> Ingest --> Queue
  Api --> Search --> Gate

  subgraph Storage["PostgreSQL 16 Container + Local Volume"]
    direction TB
    PG["PostgreSQL 16 (versions / chunks / pgvector / pg-boss / decisions)"]
    Vol["Uploads Volume (Original files stored by version UUID)"]
  end

  Queue --> PG
  Ingest --> Vol
  Search --> PG
  Gate -.->|"Optional HTTPS BYO-API (Embedding / Rerank / LLM)"| Ext["External Model APIs (Off by default)"]
```

### Tech Stack

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Runtime & Monorepo** | Node.js 24.x (`>=24.13`) · TypeScript 5.9 · pnpm 12.25.1 | `pnpm workspace` monorepo with shared Zod 4 contracts |
| **API & Workers** | NestJS 12 · `pg` · `pg-boss` | `/health` and `/v1/*` endpoints, transactional enqueueing and version switching |
| **Database & Vector** | PostgreSQL 16 (`pgvector/pgvector:pg16`) | Stores document versions, chunks, embeddings, job queues, and decision audit logs |
| **Parsing** | `@pinrag/doc-parser` (`fflate` + `pdfjs-dist`) | Native Office XML and text-PDF parsing with exact coordinate preservation |
| **Models** | Offline default / Optional HTTPS BYO-API | Independently configure `EMBEDDING_*`, `RERANK_*`, and `LLM_*` in `.env` |

---

## 🚀 Quick Start

> [!IMPORTANT]
> **Developer Preview (`0.1.0-dev.0`)**: This branch ships the REST API, 2-container Docker Compose stack, CLI demo, automated tests, and Vue web workbench. Use trusted test files in a dedicated database and **keep the service off the public internet**.

### Prerequisites

* **Node.js** `24.13+` (24.x) and **pnpm** `12.25.1`
* **Docker** and **Docker Compose v2+**
* First build requires internet access for packages and container images; **the default demo runs locally with no API keys**

### 1. Install dependencies & initialize `.env`

Run from the repository root (skip `init-env.mjs` if you already have a `.env` file; it refuses to overwrite existing configs):

```sh
git clone https://github.com/liutingfenga/PinRAG.git
cd PinRAG
pnpm install --frozen-lockfile
node scripts/init-env.mjs
```

### 2. Start the 2-container stack & run the 30-case demo

```sh
pnpm run up
pnpm run demo
```

* The API binds to `http://127.0.0.1:17321` only. Check [service health](http://127.0.0.1:17321/health) once containers start.
* On an empty database, `pnpm run demo` imports `support-v1.xlsx` followed by `support-v2.xlsx`, a helpdesk guide, a fictional contract, and a PDF clause appendix, then verifies all [30 regression cases](./deploy/sample-data/golden.json).

### 3. Try the 3-state gate & inspect citations

```sh
# 🟢 Green (Answer): Pins to row 8 (live chat, 15 min) of support-v2.xlsx, not row 9 (callback)
pnpm run ask "CS-01 在线客服首次响应时限"

# 🟡 Yellow (Review - Ambiguous): Channel omitted; returns candidate rows across live chat, callback & email
pnpm run ask "CS-01 首次响应时限"

# 🟡 Yellow (Review - Partial): Paragraph 2 requires 30-day written notice, says nothing about a seal
pnpm run ask "续约通知需要盖章吗"

# 🔴 Red (Decline): No matching evidence; returns no citations and skips LLM generation
pnpm run ask "积分兑换规则"
```

* **Verify citations**: Compare `citations[0].versionId` with the active version from `GET /v1/documents`, check `location.sheet` and `location.row`, or fetch the source passage via `GET /v1/citations/{id}`.
* **Stop & keep data**: Run `pnpm run down` to stop containers while retaining database and upload volumes.

---

## 📦 Project Structure & Verification

### Monorepo Layout

```text
PinRAG/
├── apps/
│   └── api/                # NestJS REST API, Bearer auth, PostgreSQL store & pg-boss worker
├── packages/
│   ├── doc-parser/         # XLSX (merged headers) / PDF / DOCX / MD / TXT parsing & anchors
│   ├── rag-core/           # BM25 + pgvector hybrid ranking, 3-state gate & optional model clients
│   ├── eval-engine/        # Offline regression evaluation runner
│   └── shared/             # Shared Zod request/response and source-location schemas
├── deploy/
│   ├── docker-compose.yml  # Minimal 2-container stack (app + postgres)
│   └── sample-data/        # Synthetic support & contract fixtures + 30-case golden suite
├── scripts/                # Env init, demo eval, CLI ask, retrieval benchmark & integration tests
├── tests/                  # Unit tests for parsers, hybrid ranking, gating & mock providers
└── docs/                   # Backend API guide & repository visual assets
```

### Automated Checks

| Command | What It Verifies |
| :--- | :--- |
| `pnpm run check` | Prettier formatting, TypeScript build, and parser / retrieval / gating / evaluator unit tests |
| `pnpm run benchmark` | Compares BM25, 256-dim hashed vectors, and hybrid ranking locally (no HTTP/DB required) |
| `pnpm run demo` | Imports the 5 sample files into a dedicated DB and checks decisions, versions, and anchors across 30 cases |
| `pnpm run integration` | Requires `demo` first; verifies auth, dedup, bad-file rejection, version swaps, and expired citations |

> **Baseline Note**: All 30 synthetic cases (15 support + 15 fictional contract; 18 green / 5 yellow / 7 red) pass script assertions in default offline mode. These are deterministic regression tests and do not represent accuracy on real-world production corpora.

---

## 🗺️ Roadmap

| Milestone | Status | Planned Scope |
| :--- | :---: | :--- |
| **v0.1 · Backend Developer Preview** | ✅ Shipped | 2-container deployment, 5-format coordinate anchors, atomic versioning, BM25 + pgvector hybrid search, 3-state gate, optional HTTPS BYO-API, 30-case offline suite |
| **v0.2 · Governance & Web Workbench** | 🛠️ In progress | Vue 3 web workbench, chunk review & Diff rollback, Golden QA fast-path, retrieval sandbox, dynamic embedding dimension lock, parse tracing |
| **v0.3 · Complex SOP & Compliance** | 🚧 Planned | Department-level RBAC pre-filtering, parent-child chunking & outline routing, native ParadeDB BM25, air-gapped local model stack |
| **v0.4 – v1.0 · Ecosystem & GA** | 🚧 Planned | OpenAI-compatible API, MCP Server, Dify external KB connector, WeCom/Feishu/DingTalk bots, Risk-Coverage threshold calibration & GA release |

---

## 📚 Docs & Contributing

### Documentation Index

| Document | Description |
| :--- | :--- |
| [Backend & API Guide (ZH)](./docs/backend.zh-CN.md) | HTTP endpoints, auth, upload limits, external model endpoints, auditing, and verification |
| [Sample Data Guide (ZH)](./deploy/sample-data/README.md) | Purpose of each synthetic fixture, expected citation anchors, and regeneration via `fixtures.mjs` |
| [Project Plan & Architecture (ZH)](./PROJECT_PLAN.zh-CN.md) | Background, explicit non-goals, milestone acceptance criteria, and architectural decisions |
| [Contributing Guide](./CONTRIBUTING.md) | Local verification workflow, reproducible case submission rules, Conventional Commits, and PR checklist |

### Contributing

Contributions are welcome via [Issues](https://github.com/liutingfenga/PinRAG/issues) and Pull Requests! A great first contribution is a **synthetic bad case** (for example, a tricky merged-header spreadsheet or version-conflict pair with the expected source anchor and an out-of-scope question). Pull requests modifying retrieval or gating logic must include before-and-after results on the 30-case baseline.

### License

Licensed under [Apache License 2.0](./LICENSE) — free for private deployment, modification, and commercial use. Please retain the [LICENSE](./LICENSE) and [NOTICE](./NOTICE) attribution files in any redistribution or derivative work.
