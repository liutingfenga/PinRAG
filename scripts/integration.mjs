import assert from 'node:assert/strict';
import { ask, base, checkTarget, call, upload, waitForVersion } from './client.mjs';

await checkTarget();
assert.equal((await fetch(base + '/v1/documents')).status, 401);
await call('questions', { question: '  ' }, 400);
const prior = await ask('SHA-01 每托每天仓储费');
assert.equal(prior.status, 'green');
const source = prior.citations[0];
assert.deepEqual(await call('citations/' + source.id), source);
const duplicates = await Promise.all(
  Array.from({ length: 12 }, () => upload('rates', 'rates-v2.xlsx')),
);
assert.ok(duplicates.every((v) => v.id === source.versionId));
const bad = await upload('rates', 'invalid.xlsx', 'malformed');
await waitForVersion(bad.id, 'failed');
assert.equal((await ask('SHA-01 每托每天仓储费')).citations[0].id, source.id);
const v1 = await upload('rates', 'rates-v1.xlsx');
const v2 = await upload('rates', 'rates-v2.xlsx');
await waitForVersion(v2.id);
await waitForVersion(v1.id, 'archived');
assert.equal((await ask('SHA-01 每托每天仓储费')).citations[0].versionId, v2.id);
await call('citations/' + source.id, undefined, 404);
console.log(
  'PASS: auth, validation, active citation, deduplication, failed import, version switch and stale citation',
);
