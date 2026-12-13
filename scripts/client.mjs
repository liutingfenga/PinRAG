import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

export const base = 'http://127.0.0.1:' + (process.env.APP_PORT || 17321);
export async function checkTarget() {
  const settings = await (await fetch(base + '/health')).json();
  assert.deepEqual(
    settings,
    { status: 'ok', embedding: 'hash', rerank: false, generation: false },
    'Expected the local offline PinRAG API',
  );
  assert.ok(process.env.API_TOKEN);
  const allowed = new Map();
  for (const [key, files] of Object.entries({
    support: ['support-v1.xlsx', 'support-v2.xlsx'],
    helpdesk: ['helpdesk.docx'],
    contract: ['contract.docx'],
    clauses: ['clauses.pdf'],
  })) {
    allowed.set(
      key,
      await Promise.all(
        files.map(async (file) =>
          createHash('sha256')
            .update(await readFile('deploy/sample-data/' + file))
            .digest('hex'),
        ),
      ),
    );
  }
  const versions = await call('documents');
  assert.ok(
    versions.every(
      (v) =>
        v.status === 'failed' || v.status === 'archived' || allowed.get(v.key)?.includes(v.digest),
    ),
    'Only use the isolated demo database',
  );
}
export async function call(path, body, expected = 200) {
  const headers = { Authorization: 'Bearer ' + process.env.API_TOKEN };
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(base + '/v1/' + path, {
    headers,
    method: body ? 'POST' : 'GET',
    body,
    redirect: 'error',
  });
  const value = await response.json();
  assert.equal(response.status, expected, path + ' ' + JSON.stringify(value));
  return value;
}
export const ask = (question) => call('questions', { question });
export async function upload(key, name, data) {
  const form = new FormData();
  form.append('key', key);
  if (name.endsWith('.xlsx')) form.append('headerRows', '2');
  form.append('file', new Blob([data ?? (await readFile('deploy/sample-data/' + name))]), name);
  return call('documents', form, 202);
}
export async function waitForVersion(id, expected = 'active') {
  for (let i = 0; i < 90; i++) {
    const version = await call('documents/' + id);
    if (version.status !== 'queued') {
      assert.equal(version.status, expected, JSON.stringify(version));
      return version;
    }
    await delay(500);
  }
  throw Error('Import timed out ' + id);
}
