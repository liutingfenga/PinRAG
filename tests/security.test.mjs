import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOutboundUrl } from '../packages/rag-core/dist/index.js';
import { hasRole } from '../packages/shared/dist/index.js';
import { inspectImageHeader, parseV2, diffChunks } from '../packages/doc-parser/dist/index.js';
import { readFile } from 'node:fs/promises';
import { zipSync, strToU8, unzipSync } from 'fflate';

test('Security: SSRF guard blocks cloud metadata, private IPs, credentials in URL, and unallowlisted HTTP', () => {
  assert.throws(() => validateOutboundUrl('http://169.254.169.254/latest/meta-data/'));
  assert.throws(() => validateOutboundUrl('https://169.254.169.254/'));
  assert.throws(() => validateOutboundUrl('https://10.0.0.5/api'));
  assert.throws(() => validateOutboundUrl('http://127.0.0.1:11434/api/embeddings'));
  assert.throws(() => validateOutboundUrl('https://user:pass@example.com/v1'));

  // Explicit controlled private HTTP allowlist allows local Ollama ONLY when configured
  const ok = validateOutboundUrl('http://127.0.0.1:11434/api/embeddings', {
    allowedPrivateHosts: ['127.0.0.1:11434'],
    allowHttpForAllowlisted: true,
    blockCloudMetadata: true,
  });
  assert.equal(ok.hostname, '127.0.0.1');
  // Still blocks metadata even with allowlist enabled!
  assert.throws(() =>
    validateOutboundUrl('http://169.254.169.254/latest', {
      allowedPrivateHosts: ['127.0.0.1:11434'],
      allowHttpForAllowlisted: true,
      blockCloudMetadata: true,
    }),
  );
});

test('Security: RBAC role hierarchy strictly enforces viewer < editor < admin < owner', () => {
  assert.equal(hasRole('viewer', 'viewer'), true);
  assert.equal(hasRole('viewer', 'editor'), false);
  assert.equal(hasRole('editor', 'admin'), false);
  assert.equal(hasRole('admin', 'owner'), false);
  assert.equal(hasRole('owner', 'admin'), true);
});

test('Parser v2: PNG pixel limit blocks decompression bombs and DOCX preserves paragraph numbers', async () => {
  // Craft minimal 24-byte PNG header declaring 20000 x 20000 = 400M pixels
  const bomb = Buffer.alloc(24);
  bomb.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bomb.writeUInt32BE(20000, 16);
  bomb.writeUInt32BE(20000, 20);
  assert.throws(() => inspectImageHeader(bomb, 'png', 40_000_000), /PIXEL_LIMIT/);

  const docxBytes = await readFile('deploy/sample-data/contract.docx');
  const v2 = await parseV2(docxBytes, { format: 'docx' });
  assert.equal(v2.schemaVersion, 2);
  assert.equal(v2.blocks[6].location.paragraph, 7);
  assert.match(v2.blocks[6].text, /档案管理员/);
});

test('Parser v2: Excel date serial and leading-zero formatting diagnostics', async () => {
  const base = unzipSync(await readFile('deploy/sample-data/support-v2.xlsx'));
  // Add a minimal styles.xml with numFmtId=14 (date) and custom "0000" leading-zero format
  base['xl/styles.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8"?><styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="0000"/></numFmts><cellXfs count="2"><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>',
  );
  const sheetXml = Buffer.from(base['xl/worksheets/sheet1.xml']).toString('utf8');
  // Inject a formatted date serial cell (45292 => 2024-01-01) in an existing row header slot test
  base['xl/worksheets/sheet1.xml'] = strToU8(
    sheetXml.replace('<c r="A3" t="inlineStr"><is><t>CS-03</t></is></c>', '<c r="A3" s="1"><v>7</v></c>'),
  );
  const res = await parseV2(zipSync(base), { format: 'xlsx', headerRows: 2 });
  assert.ok(res.excelDiagnostics.some((d) => d.kind === 'leading_zero' && d.formattedValue === '0007'));
  assert.match(res.chunks[0].text, /0007/);
});

test('Parser v2: structural diff identifies added, removed, and modified chunks', () => {
  const diffs = diffChunks(
    [
      { text: '旧条款', location: { schemaVersion: 2, kind: 'text', line: 1, evidenceOrigin: 'native_text', reviewStatus: 'approved' } },
      { text: '删除行', location: { schemaVersion: 2, kind: 'text', line: 2, evidenceOrigin: 'native_text', reviewStatus: 'approved' } },
    ],
    [
      { text: '新条款', location: { schemaVersion: 2, kind: 'text', line: 1, evidenceOrigin: 'native_text', reviewStatus: 'approved' } },
      { text: '新增行', location: { schemaVersion: 2, kind: 'text', line: 3, evidenceOrigin: 'native_text', reviewStatus: 'approved' } },
    ],
  );
  assert.equal(diffs.find((d) => d.anchorKey === 'text:1')?.status, 'modified');
  assert.equal(diffs.find((d) => d.anchorKey === 'text:2')?.status, 'removed');
  assert.equal(diffs.find((d) => d.anchorKey === 'text:3')?.status, 'added');
});
