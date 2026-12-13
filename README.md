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
pnpm run ask "CS-01 在线客服首次响应时限"
pnpm run ask "续约通知应提前多少天"
```

Check [readiness](http://127.0.0.1:17321/health). The demo loads two versions of a support response table, a helpdesk guide, a fictional contract with internal review rules and a two-page exhibit into a dedicated demo database, then checks 30 synthetic cases. No model key is required. Stop with `pnpm run down` to retain the volumes. See the [API guide in Chinese](docs/backend.zh-CN.md).

## Try customer support and legal document review

**Customer support.** The CS-01 chat response target changed from 30 to 15 minutes. Row 9 also says 15 minutes, but it covers callbacks. The correct citation is row 8 in the current sheet.

**Legal documents.** The fictional agreement requires 30 days’ written notice for renewal. It says nothing about a seal or a penalty cap. Compare the references for those three questions. This exercise tests document retrieval and provides no legal advice. [See all 30 cases](deploy/sample-data/golden.json).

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

Start with a [proposal or pull request](CONTRIBUTING.md). A useful first contribution is a synthetic support table or a fictional contract clause with a question and an exact reference. Include a question the system should decline. Keep private data and API keys out of public reports.

See the [implementation and acceptance plan](PROJECT_PLAN.zh-CN.md) and [license](LICENSE). Project attribution is in [NOTICE](NOTICE).
