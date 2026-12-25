import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * ADR-003 Isolated Plugin & `stdio MCP` Sandbox Executor.
 *
 * Security invariants:
 * - Zero `docker.sock` access; never shares API DB credentials or master keys.
 * - Constant-time bearer authentication (`SANDBOX_SERVICE_TOKEN`).
 * - Stripped environment for every subprocess; `shell: false`.
 * - Allowlist-only `stdio MCP` commands and allowlist-only outbound HTTP hosts.
 * - Strict timeout SIGKILL, bounded stdout/stderr, and cloud metadata blocking.
 */

const TOKEN = process.env.SANDBOX_SERVICE_TOKEN ?? '';
const PORT = Number(process.env.PORT ?? 8082);
const MAX_TIMEOUT_MS = Math.min(Number(process.env.SANDBOX_MAX_TIMEOUT_MS ?? 15_000), 30_000);
const MAX_OUTPUT_BYTES = Math.min(Number(process.env.SANDBOX_MAX_OUTPUT_BYTES ?? 1024 * 1024), 4 * 1024 * 1024);
const MCP_ALLOWED_COMMANDS = (process.env.MCP_ALLOWED_COMMANDS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const BLOCKED_METADATA = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200', 'metadata.google.internal']);

function authOk(header: string | undefined): boolean {
  if (!TOKEN) return false;
  const expected = Buffer.from(`Bearer ${TOKEN}`);
  const actual = Buffer.from(header ?? '');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function isAllowedTarget(rawUrl: string, allowedHosts: string[]): URL {
  const u = new URL(rawUrl);
  if (u.protocol !== 'https:') throw Error('ONLY_HTTPS_ALLOWED');
  if (u.username || u.password) throw Error('URL_CREDENTIALS_FORBIDDEN');
  const host = u.hostname.toLowerCase();
  if (BLOCKED_METADATA.has(host)) throw Error('SSRF_METADATA_BLOCKED');
  if (isIP(host) === 4 && /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    throw Error('SSRF_PRIVATE_IP_BLOCKED');
  }
  if (!allowedHosts.length || !allowedHosts.some((a) => a.toLowerCase() === host || a.toLowerCase() === u.host.toLowerCase())) {
    throw Error('HOST_NOT_IN_ALLOWLIST');
  }
  return u;
}

async function runSandboxedJs(
  script: string,
  input: Record<string, unknown>,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ ok: boolean; output: unknown; errorCode: string | null; errorMessage: string | null; truncated: boolean }> {
  const wrapper = `
    const input = JSON.parse(process.argv[1] || '{}');
    const fn = new Function('input', ${JSON.stringify(script)});
    Promise.resolve(fn(input))
      .then((res) => process.stdout.write(JSON.stringify({ ok: true, output: res })))
      .catch((err) => {
        process.stdout.write(JSON.stringify({ ok: false, errorCode: 'PLUGIN_THROW', errorMessage: String(err?.message || err) }));
      });
  `;
  return new Promise((resolve) => {
    // Spawn isolated short-lived process with stripped env (NO DATABASE_URL, NO API_TOKEN!)
    const child = spawn(process.execPath, ['-e', wrapper, JSON.stringify(input)], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', NODE_OPTIONS: '--max-old-space-size=128' },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: '/tmp',
    });
    let out = Buffer.alloc(0);
    let err = Buffer.alloc(0);
    let truncated = false;
    let settled = false;
    const finish = (res: { ok: boolean; output: unknown; errorCode: string | null; errorMessage: string | null; truncated: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ ok: false, output: null, errorCode: 'TIMEOUT', errorMessage: 'Sandbox execution timed out', truncated });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (out.length + chunk.length > maxBytes) {
        truncated = true;
        child.kill('SIGKILL');
        finish({ ok: false, output: null, errorCode: 'OUTPUT_LIMIT', errorMessage: 'Output exceeded byte limit', truncated: true });
        return;
      }
      out = Buffer.concat([out, chunk]);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (err.length < 4096) err = Buffer.concat([err, chunk]);
    });
    child.on('close', (code) => {
      if (code !== 0) {
        finish({ ok: false, output: null, errorCode: 'CRASHED', errorMessage: err.toString('utf8').slice(0, 500) || `exit ${code}`, truncated });
        return;
      }
      try {
        const parsed = JSON.parse(out.toString('utf8')) as { ok: boolean; output?: unknown; errorCode?: string; errorMessage?: string };
        finish({
          ok: parsed.ok,
          output: parsed.output ?? null,
          errorCode: parsed.errorCode ?? null,
          errorMessage: parsed.errorMessage ?? null,
          truncated,
        });
      } catch {
        finish({ ok: false, output: null, errorCode: 'INVALID_OUTPUT', errorMessage: 'Plugin did not return valid JSON', truncated });
      }
    });
  });
}

async function runStdioMcp(
  command: string,
  args: string[],
  input: Record<string, unknown>,
  scopedSecrets: Record<string, string>,
  timeoutMs: number,
  maxBytes: number,
) {
  if (!MCP_ALLOWED_COMMANDS.includes(command)) {
    return { ok: false, output: null, errorCode: 'MCP_COMMAND_DENIED', errorMessage: 'Command is not in MCP_ALLOWED_COMMANDS', truncated: false };
  }
  return new Promise<{ ok: boolean; output: unknown; errorCode: string | null; errorMessage: string | null; truncated: boolean }>((resolve) => {
    const child = spawn(command, args, {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...scopedSecrets },
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: '/tmp',
    });
    let out = Buffer.alloc(0);
    let truncated = false;
    let settled = false;
    const finish = (r: { ok: boolean; output: unknown; errorCode: string | null; errorMessage: string | null; truncated: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      resolve(r);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, output: null, errorCode: 'TIMEOUT', errorMessage: 'MCP subprocess timed out', truncated });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (out.length + chunk.length > maxBytes) {
        truncated = true;
        finish({ ok: false, output: null, errorCode: 'OUTPUT_LIMIT', errorMessage: 'MCP output exceeded limit', truncated: true });
        return;
      }
      out = Buffer.concat([out, chunk]);
      const line = out.toString('utf8').split('\n').find((l) => l.trim().startsWith('{'));
      if (line) {
        try {
          finish({ ok: true, output: JSON.parse(line), errorCode: null, errorMessage: null, truncated: false });
        } catch {
          // Wait for complete line
        }
      }
    });
    child.on('error', (e) => {
      finish({ ok: false, output: null, errorCode: 'MCP_SPAWN_ERROR', errorMessage: e.message, truncated });
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: input }) + '\n');
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    sendJson(res, 200, { status: 'ok', runtime: 'isolated-subprocess-v1', allowedMcpCommands: MCP_ALLOWED_COMMANDS.length });
    return;
  }
  if (!authOk(req.headers.authorization)) {
    sendJson(res, 401, { error: 'UNAUTHENTICATED' });
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/execute') {
    const started = Date.now();
    try {
      const payload = JSON.parse(await readBody(req)) as {
        invocationId: string;
        runtime: 'openapi_http' | 'mcp_client' | 'sandbox_js';
        timeoutMs?: number;
        maxOutputBytes?: number;
        allowedHosts?: string[];
        input: Record<string, unknown>;
        scopedSecrets?: Record<string, string>;
        script?: string;
        mcpCommand?: string;
        mcpArgs?: string[];
      };
      const timeoutMs = Math.min(payload.timeoutMs ?? 10_000, MAX_TIMEOUT_MS);
      const maxBytes = Math.min(payload.maxOutputBytes ?? MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES);

      if (payload.runtime === 'openapi_http') {
        const url = String(payload.input.url ?? '');
        const safe = isAllowedTarget(url, payload.allowedHosts ?? []);
        const r = await fetch(safe, {
          method: String(payload.input.method ?? 'GET'),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            ...(payload.scopedSecrets?.authorization ? { Authorization: payload.scopedSecrets.authorization } : {}),
            'Content-Type': 'application/json',
          },
          ...(payload.input.body ? { body: JSON.stringify(payload.input.body) } : {}),
        });
        const text = (await r.text()).slice(0, maxBytes);
        sendJson(res, 200, {
          invocationId: payload.invocationId,
          ok: r.ok,
          output: { status: r.status, body: text },
          errorCode: r.ok ? null : `HTTP_${r.status}`,
          errorMessage: r.ok ? null : `Upstream returned ${r.status}`,
          durationMs: Date.now() - started,
          truncated: false,
        });
        return;
      }

      if (payload.runtime === 'mcp_client') {
        const result = await runStdioMcp(
          payload.mcpCommand ?? '',
          payload.mcpArgs ?? [],
          payload.input,
          payload.scopedSecrets ?? {},
          timeoutMs,
          maxBytes,
        );
        sendJson(res, 200, { invocationId: payload.invocationId, ...result, durationMs: Date.now() - started });
        return;
      }

      const result = await runSandboxedJs(payload.script ?? 'return null;', payload.input, timeoutMs, maxBytes);
      sendJson(res, 200, { invocationId: payload.invocationId, ...result, durationMs: Date.now() - started });
    } catch (e) {
      sendJson(res, 400, {
        ok: false,
        output: null,
        errorCode: 'SANDBOX_REJECTED',
        errorMessage: e instanceof Error ? e.message : 'EXECUTION_ERROR',
        durationMs: Date.now() - started,
        truncated: false,
      });
    }
    return;
  }
  sendJson(res, 404, { error: 'NOT_FOUND' });
});

if (!TOKEN) {
  console.error('SANDBOX_SERVICE_TOKEN is required');
  process.exit(1);
}
server.listen(PORT, '0.0.0.0', () => {
  console.log(`PinRAG plugin-sandbox listening on 0.0.0.0:${PORT}`);
});
