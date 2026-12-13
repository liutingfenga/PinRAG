import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { evaluate } from '../packages/eval-engine/dist/index.js';
import { ask, checkTarget, call, upload, waitForVersion } from './client.mjs';

await checkTarget();
const before = await call('documents');
async function load(key, name) {
  const { id } = await upload(key, name);
  return (await waitForVersion(id)).id;
}
if (!before.some((doc) => doc.key === 'support' && doc.status === 'active')) {
  const old = await load('support', 'support-v1.xlsx');
  const previous = await ask('CS-01 在线客服首次响应时限');
  assert.equal(previous.citations[0].versionId, old);
  assert.match(previous.answer, /时限=30/);
  await load('support', 'support-v2.xlsx');
  await waitForVersion(old, 'archived');
  await call('citations/' + previous.citations[0].id, undefined, 404);
}
const versions = {
  support: await load('support', 'support-v2.xlsx'),
  helpdesk: await load('helpdesk', 'helpdesk.docx'),
  contract: await load('contract', 'contract.docx'),
  clauses: await load('clauses', 'clauses.pdf'),
};
const cases = JSON.parse(await readFile('deploy/sample-data/golden.json', 'utf8'));
assert.equal(cases.length, 30);
const { results, summary } = await evaluate(cases, versions, ask);
console.table(results);
console.log(summary);
assert.equal(summary.passed, summary.total);
