import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { evaluate } from '../packages/eval-engine/dist/index.js';
import { ask, checkTarget, call, upload, waitForVersion } from './client.mjs';

await checkTarget();
const before = await call('documents');
assert.ok(
  before.every((doc) => ['rates', 'sop', 'docks'].includes(doc.key)),
  'Use an isolated demo database',
);
async function load(key, name) {
  const { id } = await upload(key, name);
  return (await waitForVersion(id)).id;
}
if (!before.some((doc) => doc.key === 'rates' && doc.status === 'active')) {
  const old = await load('rates', 'rates-v1.xlsx');
  const previous = await ask('SHA-01 每托每天仓储费');
  assert.equal(previous.citations[0].versionId, old);
  assert.match(previous.answer, /单价=5/);
  await load('rates', 'rates-v2.xlsx');
  await waitForVersion(old, 'archived');
  await call('citations/' + previous.citations[0].id, undefined, 404);
}
const versions = {
  rates: await load('rates', 'rates-v2.xlsx'),
  sop: await load('sop', 'warehouse.docx'),
  docks: await load('docks', 'docks.pdf'),
};
const cases = JSON.parse(await readFile('deploy/sample-data/golden.json', 'utf8'));
assert.equal(cases.length, 30);
const { results, summary } = await evaluate(cases, versions, ask);
console.table(results);
console.log(summary);
assert.equal(summary.passed, summary.total);
