import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  decodeMultipartFilename,
  downgradeCitationToV1,
  downgradeResultToV1,
  generateOpenApiSpec,
  resolveEmbeddingDisplay,
  sanitizeDisplayName,
} from '../packages/shared/dist/index.js';
import {
  decideV2,
  getRerankAdapter,
  ProviderError,
  resolveIndexStrategy,
  resolveMultiTurnQuery,
} from '../packages/rag-core/dist/index.js';
import {
  compareEvaluationRuns,
  detectSnapshotInvalidation,
  evaluateV2,
  exportCasesToCsv,
  migrateGoldenV1ToV2,
  parseCasesFromCsv,
} from '../packages/eval-engine/dist/index.js';
import { readFile } from 'node:fs/promises';

test('F01: UTF-8 Chinese, long names (>50 chars), and 4-byte emoji filenames decode cleanly', () => {
  const original = '客服响应制度_2026_超长中文名称测试'.repeat(3) + '_📘🔥.xlsx';
  const mojibake = Buffer.from(original, 'utf8').toString('latin1');
  assert.equal(decodeMultipartFilename(mojibake), original.normalize('NFC'));
  assert.equal(sanitizeDisplayName(original).length > 50, true);
  assert.equal(sanitizeDisplayName('   '), '未命名文档');
});

test('F02: resolveEmbeddingDisplay accurately distinguishes hash, remote, unconfigured, disconnected, unknown', () => {
  assert.equal(resolveEmbeddingDisplay({ status: 'ok', embedding: 'hash' }).mode, 'local_hash');
  assert.equal(resolveEmbeddingDisplay({ status: 'ok', embedding: 'hash-256-v1' }).mode, 'local_hash');
  assert.equal(resolveEmbeddingDisplay({ status: 'ok', embedding: 'remote', provider: 'openai', model: 'text-embedding-3-small' }).mode, 'remote');
  assert.equal(resolveEmbeddingDisplay(null).mode, 'disconnected');
  assert.equal(resolveEmbeddingDisplay({ configured: false }).mode, 'unconfigured');
  const unknown = resolveEmbeddingDisplay({ embedding: 'mystery-v9' });
  assert.equal(unknown.mode, 'unknown');
  assert.notEqual(unknown.shortLabel, 'Cloud');
});

test('§3.1.4: v2 -> v1 downgrade mapping strictly blocks unreviewed OCR/VLM, graph_relation, and synthesized_text from green', () => {
  const baseCitation = {
    id: randomUUID(),
    documentId: randomUUID(),
    displayName: '测试文档',
    key: 'doc1',
    versionId: randomUUID(),
    text: '图表显示营收为 999 万元',
    location: { schemaVersion: 2, kind: 'pdf', page: 1, evidenceOrigin: 'vlm_description', reviewStatus: 'unreviewed' },
    evidenceOrigin: 'vlm_description',
    reviewStatus: 'unreviewed',
    active: true,
  };
  assert.equal(downgradeCitationToV1(baseCitation), null);
  const downgradedVlm = downgradeResultToV1({
    requestId: randomUUID(),
    outputKind: 'gated_qa',
    status: 'green',
    reason: 'SUPPORTED',
    answer: baseCitation.text,
    citations: [baseCitation],
    generationCalled: false,
  });
  assert.equal(downgradedVlm.status, 'yellow');
  assert.equal(downgradedVlm.answer, null);

  const downgradedSynth = downgradeResultToV1({
    requestId: randomUUID(),
    outputKind: 'general_generation',
    status: 'green',
    reason: 'SUPPORTED',
    answer: '综合推理结果',
    citations: [],
    generationCalled: true,
  });
  assert.equal(downgradedSynth.status, 'yellow');
  assert.equal(downgradedSynth.answer, null);
});

test('ADR-001: >5,000 chunk ambiguity adversarial test catches conflicting chunk beyond Top-10', async () => {
  const docs = [];
  for (let i = 0; i < 5050; i++) {
    docs.push({
      id: `doc-${String(i).padStart(5, '0')}`,
      documentId: randomUUID(),
      displayName: `filler-${i}`,
      versionId: randomUUID(),
      text: `无关填充条款 编号 Z-${i} 常规说明文本`,
      location: { schemaVersion: 2, kind: 'text', line: i + 1, evidenceOrigin: 'native_text', reviewStatus: 'approved' },
      similarity: 0.1,
      evidenceOrigin: 'native_text',
      reviewStatus: 'approved',
    });
  }
  // Place two equally strong conflicting chunks for CS-01 在线客服首次响应时限
  // with the second having much lower vector similarity so it falls outside Top-10!
  docs[0] = {
    id: 'conflict-top-1',
    documentId: randomUUID(),
    displayName: '客服制度A',
    versionId: randomUUID(),
    text: 'CS-01 在线客服首次响应时限 15 分钟',
    location: { schemaVersion: 2, kind: 'xlsx', sheet: '客服响应', row: 8, evidenceOrigin: 'native_text', reviewStatus: 'approved' },
    similarity: 0.99,
    evidenceOrigin: 'native_text',
    reviewStatus: 'approved',
  };
  docs[5049] = {
    id: 'conflict-outside-top10',
    documentId: randomUUID(),
    displayName: '客服制度B',
    versionId: randomUUID(),
    text: 'CS-01 在线客服首次响应时限 60 分钟',
    location: { schemaVersion: 2, kind: 'xlsx', sheet: '客服响应', row: 99, evidenceOrigin: 'native_text', reviewStatus: 'approved' },
    similarity: 0.01,
    evidenceOrigin: 'native_text',
    reviewStatus: 'approved',
  };

  // Inject external unbounded SQL ambiguity detection representing rank #11+
  const diag = await decideV2('CS-01 在线客服首次响应时限', docs, {
    policy: { topK: 10 },
    externalAmbiguity: { conflictCount: 2, conflictIds: ['conflict-top-1', 'conflict-outside-top10'] },
  });
  assert.equal(diag.gate.status, 'yellow');
  assert.equal(diag.gate.reason, 'AMBIGUOUS');
  assert.equal(diag.gate.answer, null);
  assert.equal(diag.gate.generationCalled, false);
  assert.equal(diag.ambiguityCheck.checkedBeyondTopK, true);
  assert.equal(diag.ambiguityCheck.unboundedConflictCount, 2);
});

test('F17/§3.1.2: unreviewed VLM or OCR description NEVER passes green gate even on verbatim match', async () => {
  const vlmChunk = {
    id: randomUUID(),
    documentId: randomUUID(),
    displayName: '营收图表.png',
    versionId: randomUUID(),
    text: 'Q4 营收增长率 88%',
    location: { schemaVersion: 2, kind: 'image', page: 1, evidenceOrigin: 'vlm_description', reviewStatus: 'unreviewed' },
    similarity: 0.99,
    evidenceOrigin: 'vlm_description',
    reviewStatus: 'unreviewed',
  };
  const res = await decideV2('Q4 营收增长率', [vlmChunk], {
    generate: async (_q, e) => e, // verbatim match!
  });
  assert.equal(res.gate.status, 'yellow');
  assert.equal(res.gate.reason, 'UNVERIFIED');
  assert.equal(res.gate.answer, null);
  assert.equal(res.gate.generationCalled, false);
});

test('ADR-002: pgvector index strategy respects 2000 (vector) and 4000 (halfvec) caps explicitly', () => {
  assert.equal(resolveIndexStrategy(256).strategy, 'hnsw_vector');
  assert.equal(resolveIndexStrategy(2000).strategy, 'hnsw_vector');
  assert.equal(resolveIndexStrategy(2001).strategy, 'hnsw_halfvec');
  assert.equal(resolveIndexStrategy(4000).strategy, 'hnsw_halfvec');
  const over = resolveIndexStrategy(4096);
  assert.equal(over.strategy, 'exact_scan');
  assert.equal(over.approximateIndexAllowed, false);
  assert.equal(over.noApproxIndexReason, 'EXCEEDS_PGVECTOR_HALFVEC_4000_CAP');
  assert.throws(() => resolveIndexStrategy(5000));
});

test('F09: Rerank adapters handle heterogeneous formats and strictly reject missing/out-of-range items', () => {
  assert.deepEqual(
    getRerankAdapter('tei_v1').parseResponse([{ index: 1, score: 0.2 }, { index: 0, score: 0.9 }], 2),
    [0.9, 0.2],
  );
  assert.deepEqual(
    getRerankAdapter('dashscope_v1').parseResponse({ output: { results: [{ index: 0, relevance_score: 0.7 }] } }, 1),
    [0.7],
  );
  const bge = getRerankAdapter('bge_raw_v1').parseResponse({ scores: [0] }, 1);
  assert.ok(Math.abs(bge[0] - 0.5) < 1e-6);
  // Missing item rejected (NO zero-padding!)
  assert.throws(() => getRerankAdapter('cohere_v1').parseResponse({ results: [{ index: 0, relevance_score: 0.9 }] }, 2), ProviderError);
  // Out-of-range rejected (NO clamping!)
  assert.throws(() => getRerankAdapter('cohere_v1').parseResponse({ results: [{ index: 0, relevance_score: 1.5 }] }, 1), ProviderError);
});

test('F07: Multi-turn query resolution asks for clarification on ambiguous pronouns', () => {
  const amb = resolveMultiTurnQuery('它的响应时限是多少？', [
    { role: 'user', content: 'CS-01 在线客服' },
    { role: 'user', content: 'CS-02 邮件响应' },
  ]);
  assert.equal(amb.needsClarification, true);
  assert.ok(amb.clarificationPrompt);

  const unique = resolveMultiTurnQuery('它的响应时限是多少？', [
    { role: 'user', content: 'CS-01 在线客服' },
  ]);
  assert.equal(unique.needsClarification, false);
  assert.match(unique.resolvedQuery, /CS-01/);
});

test('F08: Golden 30 migration, CSV roundtrip, snapshot invalidation, and non-comparable ACL check', async () => {
  const golden = JSON.parse(await readFile('deploy/sample-data/golden.json', 'utf8'));
  const migrated = migrateGoldenV1ToV2(golden);
  assert.equal(migrated.length, 30);
  const csv = exportCasesToCsv(migrated);
  const roundtrip = parseCasesFromCsv(csv);
  assert.equal(roundtrip.length, 30);

  const baseSnap = {
    corpusVersions: { d1: 'v1' },
    indexRevisionId: 'idx1',
    modelProfile: 'hash-256-v1',
    policyRevisionId: null,
    workflowRevisionId: null,
    annotationRevision: 1,
    metadataRevision: 1,
    graphRevision: 0,
    actorUserId: 'u1',
    workspaceId: 'w1',
    knowledgeBaseIds: ['kb1'],
    aclRevision: 1,
  };
  assert.equal(detectSnapshotInvalidation(baseSnap, { ...baseSnap, annotationRevision: 2 }).invalidated, true);
  assert.equal(detectSnapshotInvalidation(baseSnap, { ...baseSnap, aclRevision: 2 }).invalidated, true);

  const evalRes = await evaluateV2([], async () => {
    throw Error('not called');
  });
  assert.equal(evalRes.metrics.overallPassRate.ratio, null); // zero denominator safe!
  const cmp = compareEvaluationRuns(
    { id: 'r1', snapshot: baseSnap, results: [], metrics: evalRes.metrics },
    { id: 'r2', snapshot: { ...baseSnap, aclRevision: 9 }, results: [], metrics: evalRes.metrics },
  );
  assert.equal(cmp.comparable, false);
  assert.ok(cmp.nonComparableReasons.includes('ACL_REVISION_MISMATCH'));
});

test('OpenAPI 3.1 spec exposes v1 and v2 endpoints', () => {
  const spec = generateOpenApiSpec();
  assert.equal(spec.openapi, '3.1.0');
  assert.ok('/v1/questions' in spec.paths);
  assert.ok('/v2/auth/login' in spec.paths);
  assert.ok('/v2/citations/{id}' in spec.paths);
  assert.ok('/v2/workflows/{id}/runs' in spec.paths);
});
