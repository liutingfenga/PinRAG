import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, models, ProviderError, rank } from '../packages/rag-core/dist/index.js';
import { evaluate } from '../packages/eval-engine/dist/index.js';
import { randomUUID } from 'node:crypto';

const doc = {
  id: randomUUID(),
  key: 'rates',
  versionId: randomUUID(),
  text: 'SHA-01 每托每天仓储费 6 CNY',
  location: { kind: 'xlsx', sheet: '报价', row: 8 },
  similarity: 0.8,
};
const box = {
  ...doc,
  id: randomUUID(),
  text: doc.text.replace('托', '箱'),
  location: { ...doc.location, row: 9 },
};
const offline = models({});
test('BM25 and vector fusion rank the exact unit over another row with the same amount', () => {
  const result = rank('SHA-01 每托每天仓储费', [box, doc]);
  assert.equal(result[0].doc.id, doc.id);
  assert.ok(result[0].bm25 > result[1].bm25);
});
test('unseen code and missing unit stop generation, including under high similarity', async () => {
  const model = { ...offline, generate: async () => assert.fail('generator called') };
  const red = await decide('SHA-77 每托每天仓储费', [doc, box], model);
  assert.equal(red.status, 'red');
  assert.equal(red.generationCalled, false);
  const yellow = await decide('SHA-01 仓储费', [doc, box], model);
  assert.equal(yellow.status, 'yellow');
  assert.equal(yellow.answer, null);
});
test('generation cannot rewrite units or amounts or append claims', async () => {
  for (const draft of [box.text, doc.text.replace('6', '5'), doc.text + ' 可免费延期']) {
    const response = await decide('SHA-01 每托每天仓储费', [doc, box], {
      ...offline,
      generate: async () => draft,
    });
    assert.equal(response.reason, 'UNVERIFIED');
    assert.equal(response.generationCalled, true);
    assert.equal(response.answer, null);
  }
});
test('provider adapter validates dimensions and order and rejects faults', async (t) => {
  const api = models({
    EMBEDDING_URL: 'https://example.invalid/embeddings',
    EMBEDDING_MODEL: 'demo',
    EMBEDDING_DIMS: '2',
    RERANK_URL: 'https://example.invalid/rerank',
    RERANK_MODEL: 'rank',
    LLM_URL: 'https://example.invalid/chat',
    LLM_MODEL: 'test',
  });
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      data: [
        { index: 1, embedding: [1, 0] },
        { index: 0, embedding: [0, 1] },
      ],
    }),
  );
  assert.deepEqual(await api.embed(['a', 'b']), [
    [0, 1],
    [1, 0],
  ]);
  mock.mock.mockImplementation(async () => Response.json({ data: [{ index: 0, embedding: [1] }] }));
  await assert.rejects(api.embed(['a']), ProviderError);
  mock.mock.mockImplementation(async () =>
    Response.json({ results: [{ index: 0, relevance_score: 0.9 }] }),
  );
  assert.deepEqual(await api.rerank('a', ['a']), [0.9]);
  mock.mock.mockImplementation(async () =>
    Response.json({ choices: [{ message: { content: doc.text } }] }),
  );
  assert.equal(await api.generate('question', doc.text), doc.text);
  mock.mock.mockImplementation(async () => new Response(null, { status: 429 }));
  await assert.rejects(api.generate('a', 'a'), ProviderError);
});
test('evaluation rejects the wrong document version even when the text is identical', async () => {
  const response = await decide('SHA-01 每托每天仓储费', [doc], offline);
  const { summary } = await evaluate(
    [['SHA-01', 'green', 'rates', 8, '6 CNY']],
    { rates: randomUUID() },
    async () => response,
  );
  assert.equal(summary.passed, 0);
});
