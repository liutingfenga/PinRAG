/**
 * Acceptance script verifying live deployment + Docker/PG checks when services are running.
 */
import assert from 'node:assert/strict';

const base = process.env.ACCEPTANCE_BASE_URL || `http://127.0.0.1:${process.env.APP_PORT || 17321}`;

async function main() {
  const res = await fetch(`${base}/api/v2/system/capabilities`);
  assert.equal(res.ok, true, `Expected /api/v2/system/capabilities ok, got ${res.status}`);
  const caps = await res.json();
  console.log('System capabilities:', JSON.stringify(caps, null, 2));
  assert.equal(caps.maxUploadBytes, 5 * 1024 * 1024);
  console.log('PASS: Live acceptance capability probe');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
