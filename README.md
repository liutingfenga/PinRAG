# PinRAG

[简体中文](README.zh-CN.md) · [Project plan in Chinese](PROJECT_PLAN.zh-CN.md) · [Contributing](CONTRIBUTING.md) · [Apache-2.0](LICENSE)

**Pin each answer to its source.** PinRAG is a proposed self-hosted knowledge base for teams that need to verify answers against the right document, version and table row.

> **Planning stage.** This repository contains the design and contribution guidelines. There is no runnable application, published benchmark or supported installation procedure yet. The first MVP is targeted for Q1 2027.

## What should happen when a rate sheet changes?

Imagine a warehouse publishes a new price list. A colleague asks for the storage fee for a particular weight band. A useful answer needs to identify the applicable version, currency, unit and row. Finding the same number elsewhere in the workbook is insufficient.

| Evidence | Planned behavior |
| --- | --- |
| 🟢 The current row supports the answer and its conditions | Answer with a link to the sheet and row, or the relevant PDF page. |
| 🟡 The evidence covers only part of the question | Show a warning and the supporting text. Flag what is missing. |
| 🔴 The question is outside the knowledge base or evidence is too weak | Decline before calling the answer generator. |

These labels describe decisions made by rules. They do not estimate the probability that a claim is true.

## Proposed architecture

The default deployment pairs one application container (NestJS, Vue 3 and background processing) with PostgreSQL 16 (pgvector, lexical search and pg-boss). Users would configure their own generation, embedding and reranking services. Those services may involve additional costs and data transfers. The lexical ranking implementation and model compatibility matrix are open decisions.

| Target | Planned scope |
| --- | --- |
| v0.1 · Q1 2027 | Two-container demo, model setup, PDF/DOCX/XLSX ingestion, hybrid retrieval, decision rules and source previews |
| v0.4 · Q2 | Department access controls, OIDC, document rollback, evaluation UI and messaging integrations |
| v0.7 · Q3 | Long-document routing, optional local OCR, entailment checks and knowledge-gap tickets |
| v1.0 · Q4 | Stable APIs, sync plugins, monitoring and public benchmarks |

## Help shape the first release

Start with a [proposal or pull request](CONTRIBUTING.md). A useful first contribution is a synthetic rate table with a merged header, two versions, a question and the exact row that should be cited. Include a question the system should decline. Keep private data and API keys out of public reports.

See the [implementation and acceptance plan](PROJECT_PLAN.zh-CN.md) and [license](LICENSE). Project attribution is in [NOTICE](NOTICE).
