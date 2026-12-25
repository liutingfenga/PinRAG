/**
 * End-to-end HTTP smoke test script (requires running PostgreSQL + PinRAG API).
 * Run with: `pnpm run test:e2e`
 */
const base = process.env.E2E_BASE_URL || `http://127.0.0.1:${process.env.APP_PORT || 17321}`;

async function main() {
  const healthRes = await fetch(`${base}/health`);
  if (!healthRes.ok) throw new Error(`Health failed: ${healthRes.status}`);
  const health = await healthRes.json();
  console.log('GET /health =>', health);

  const apiProxyHealth = await fetch(`${base}/api/health`);
  if (!apiProxyHealth.ok) throw new Error(`Same-origin /api/health failed: ${apiProxyHealth.status}`);

  const openApi = await fetch(`${base}/api/v2/openapi.json`);
  if (!openApi.ok) throw new Error(`OpenAPI endpoint failed: ${openApi.status}`);
  console.log('PASS: e2e health, /api prefix rewrite, and OpenAPI spec reachable');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
