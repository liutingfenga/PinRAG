import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, models, ProviderError, rank } from '../packages/rag-core/dist/index.js';
import { evaluate } from '../packages/eval-engine/dist/index.js';
import { randomUUID } from 'node:crypto';

const doc = {
  id: randomUUID(),
  key: 'support',
  versionId: randomUUID(),
  text: 'CS-01 在线客服首次响应时限 15 分钟',
  location: { kind: 'xlsx', sheet: '客服响应', row: 8 },
  similarity: 0.8,
};
const callback = {
  ...doc,
  id: randomUUID(),
  text: doc.text.replace('在线客服', '电话回拨'),
  location: { ...doc.location, row: 9 },
};
const offline = models({});
test('BM25 and vector fusion rank the exact channel over another row with the same deadline', () => {
  const result = rank('CS-01 在线客服首次响应时限', [callback, doc]);
  assert.equal(result[0].doc.id, doc.id);
  assert.ok(result[0].bm25 > result[1].bm25);
});
test('unseen code and missing channel stop generation, including under high similarity', async () => {
  const model = { ...offline, generate: async () => assert.fail('generator called') };
  const red = await decide('CS-77 在线客服首次响应时限', [doc, callback], model);
  assert.equal(red.status, 'red');
  assert.equal(red.generationCalled, false);
  const yellow = await decide('CS-01 首次响应', [doc, callback], model);
  assert.equal(yellow.status, 'yellow');
  assert.equal(yellow.answer, null);
});
test('generation cannot rewrite channels or deadlines or append claims', async () => {
  for (const draft of [callback.text, doc.text.replace('15', '30'), doc.text + ' 可免费延期']) {
    const response = await decide('CS-01 在线客服首次响应时限', [doc, callback], {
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
  const response = await decide('CS-01 在线客服首次响应时限', [doc], offline);
  const { summary } = await evaluate(
    [['CS-01', 'green', 'support', 8, '15 分钟']],
    { support: randomUUID() },
    async () => response,
  );
  assert.equal(summary.passed, 0);
});

test('a fictional renewal clause supports a deadline, not a seal requirement or penalty cap', async () => {
  const clause = {
    ...doc,
    key: 'contract',
    text: '虚构合同示例：续约通知应提前 30 天书面发出。',
    location: { kind: 'docx', paragraph: 2 },
  };
  const result = await decide('续约通知应提前多少天', [clause], offline);
  assert.equal(result.status, 'green');
  assert.equal(result.answer, clause.text);
  assert.equal(result.citations[0].location.paragraph, 2);
  const noGeneration = { ...offline, generate: async () => assert.fail('unsupported claim') };
  const partial = await decide('续约通知需要盖章吗', [clause], noGeneration);
  assert.equal(partial.status, 'yellow');
  assert.equal(partial.answer, null);
  const absent = await decide('违约金上限是多少', [clause], noGeneration);
  assert.equal(absent.status, 'red');
  assert.deepEqual(absent.citations, []);
});
