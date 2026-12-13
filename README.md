# PinRAG

[简体中文](README.zh-CN.md) · [Project plan in Chinese](PROJECT_PLAN.zh-CN.md) · [Contributing](CONTRIBUTING.md) · [Apache-2.0](LICENSE)

**Pin each answer to its source.** PinRAG is a proposed self-hosted knowledge base for teams that need to verify answers against the right document, version and table row.

> **Backend developer preview.** The REST API, offline demo and tests are available. The web interface, multi-department isolation and production deployment are pending. Use trusted test data only.

## Run the offline demo

Use Node.js 24, pnpm 12.25.1 and Docker Compose from the repository root. The first build downloads dependencies and images. Skip initialization if you already have a configured `.env`.

```sh
pnpm install --frozen-lockfile
node scripts/init-env.mjs
pnpm run up
pnpm run demo
pnpm run ask "SHA-01 每托每天仓储费"
```

Check [readiness](http://127.0.0.1:17321/health). The demo loads two rate sheets, a procedure manual and a dock guide into a dedicated demo database, then checks 30 synthetic cases. No model key is required. Stop with `pnpm run down` to retain the volumes. See the [API guide in Chinese](docs/backend.zh-CN.md).

## What should happen when a rate sheet changes?

Imagine a warehouse publishes a new price list. A colleague asks for the storage fee for a particular weight band. A useful answer needs to identify the applicable version, currency, unit and row. Finding the same number elsewhere in the workbook is insufficient.

| Evidence | Planned behavior |
| --- | --- |
| 🟢 The current row supports the answer and its conditions | Answer with a link to the sheet and row, or the relevant PDF page. |
| 🟡 The evidence covers only part of the question | Show a warning and the supporting text. Flag what is missing. |
| 🔴 The question is outside the knowledge base or evidence is too weak | Decline before calling the answer generator. |

These labels describe decisions made by rules. They do not estimate the probability that a claim is true.

## Architecture and roadmap

NestJS handles HTTP and background work. PostgreSQL 16 hosts pgvector and pg-boss. The application combines BM25 over active chunks with vector similarity. Offline mode uses hashed tokens, quotes exact evidence for green responses and returns references for yellow responses. Optional remote model calls can incur costs and transfer data.

| Target | Planned scope |
| --- | --- |
| v0.1 · Q1 2027 | Two-container demo, model setup, PDF/DOCX/XLSX ingestion, hybrid retrieval, decision rules and source previews |
| v0.4 · Q2 | Department access controls, OIDC, document rollback, evaluation UI and messaging integrations |
| v0.7 · Q3 | Long-document routing, optional local OCR, entailment checks and knowledge-gap tickets |
| v1.0 · Q4 | Stable APIs, sync plugins, monitoring and public benchmarks |

## Help shape the first release

Start with a [proposal or pull request](CONTRIBUTING.md). A useful first contribution is a synthetic rate table with a merged header, two versions, a question and the exact row that should be cited. Include a question the system should decline. Keep private data and API keys out of public reports.

See the [implementation and acceptance plan](PROJECT_PLAN.zh-CN.md) and [license](LICENSE). Project attribution is in [NOTICE](NOTICE).
