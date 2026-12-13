import assert from 'node:assert/strict';
import { ask, base, checkTarget, call, upload, waitForVersion } from './client.mjs';

await checkTarget();
assert.equal((await fetch(base + '/v1/documents')).status, 401);
await call('questions', { question: '  ' }, 400);
const prior = await ask('CS-01 在线客服首次响应时限');
assert.equal(prior.status, 'green');
const source = prior.citations[0];
assert.deepEqual(await call('citations/' + source.id), source);
const duplicates = await Promise.all(
  Array.from({ length: 12 }, () => upload('support', 'support-v2.xlsx')),
);
assert.ok(duplicates.every((v) => v.id === source.versionId));
const bad = await upload('support', 'invalid.xlsx', 'malformed');
await waitForVersion(bad.id, 'failed');
assert.equal((await ask('CS-01 在线客服首次响应时限')).citations[0].id, source.id);
const v1 = await upload('support', 'support-v1.xlsx');
const v2 = await upload('support', 'support-v2.xlsx');
await waitForVersion(v2.id);
await waitForVersion(v1.id, 'archived');
assert.equal((await ask('CS-01 在线客服首次响应时限')).citations[0].versionId, v2.id);
await call('citations/' + source.id, undefined, 404);
console.log(
  'PASS: auth, validation, active citation, deduplication, failed import, version switch and stale citation',
);
