import { z } from 'zod';
import { createHash, timingSafeEqual } from 'node:crypto';

export const pluginType = z.enum(['connector', 'parser', 'tool', 'workflow_template']);
export type PluginType = z.infer<typeof pluginType>;

export const pluginPermission = z.enum([
  'network:allowlisted',
  'kb:read_scoped',
  'parser:invoke',
  'mcp:stdio_allowlisted',
  'secret:read_scoped',
]);
export type PluginPermission = z.infer<typeof pluginPermission>;

export const pluginManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/),
  name: z.string().min(1).max(100),
  description: z.string().max(1000),
  type: pluginType,
  author: z.string().min(1).max(100),
  license: z.string().min(1).max(64),
  source: z.string().min(1).max(200),
  capabilities: z.array(z.string()).default([]),
  permissions: z.array(pluginPermission).default([]),
  inputSchema: z.record(z.string(), z.unknown()).default({}),
  outputSchema: z.record(z.string(), z.unknown()).default({}),
  configSchema: z.record(z.string(), z.unknown()).default({}),
  runtime: z.enum(['openapi_http', 'mcp_client', 'sandbox_js', 'template']).default('openapi_http'),
  entryPoint: z.string().optional(),
  sha256Digest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

export function computeDigest(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export function verifyPluginDigest(content: string | Uint8Array, expectedHex: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(expectedHex)) return false;
  const actual = Buffer.from(computeDigest(content), 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// --- ADR-003 Sandbox executor wire protocol ---
export const sandboxExecuteRequestSchema = z.object({
  invocationId: z.string().uuid(),
  pluginId: z.string(),
  pluginVersion: z.string(),
  runtime: z.enum(['openapi_http', 'mcp_client', 'sandbox_js']),
  timeoutMs: z.number().int().min(500).max(30_000).default(10_000),
  maxOutputBytes: z.number().int().min(1024).max(4 * 1024 * 1024).default(1024 * 1024),
  allowedHosts: z.array(z.string()).default([]),
  input: z.record(z.string(), z.unknown()),
  config: z.record(z.string(), z.unknown()).default({}),
  scopedSecrets: z.record(z.string(), z.string()).default({}),
  script: z.string().max(64 * 1024).optional(),
  mcpCommand: z.string().optional(),
  mcpArgs: z.array(z.string()).optional(),
});
export type SandboxExecuteRequest = z.infer<typeof sandboxExecuteRequestSchema>;

export const sandboxExecuteResponseSchema = z.object({
  invocationId: z.string().uuid(),
  ok: z.boolean(),
  output: z.unknown().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  durationMs: z.number().nonnegative(),
  truncated: z.boolean().default(false),
});
export type SandboxExecuteResponse = z.infer<typeof sandboxExecuteResponseSchema>;

export function validatePluginOutput(
  output: unknown,
  requiredFields: string[] = [],
): { ok: boolean; error?: string } {
  if (output === null || typeof output !== 'object') {
    return { ok: false, error: 'PLUGIN_OUTPUT_NOT_OBJECT' };
  }
  const obj = output as Record<string, unknown>;
  for (const field of requiredFields) {
    if (!(field in obj)) return { ok: false, error: `PLUGIN_OUTPUT_MISSING_FIELD:${field}` };
  }
  return { ok: true };
}

export function buildBuiltInCatalog(): PluginManifest[] {
  const entries: Array<Omit<PluginManifest, 'sha256Digest'>> = [
    {
      id: 'builtin.openapi-tool',
      version: '1.0.0',
      name: 'OpenAPI 工具适配器',
      description: '调用经域名白名单授权的外部 REST/OpenAPI 工具，自动执行 SSRF 保护与响应校验。',
      type: 'tool',
      author: 'PinRAG',
      license: 'Apache-2.0',
      source: 'builtin://catalog',
      capabilities: ['http_call', 'schema_validation'],
      permissions: ['network:allowlisted', 'secret:read_scoped'],
      inputSchema: { type: 'object', properties: { method: { type: 'string' }, path: { type: 'string' }, body: { type: 'object' } } },
      outputSchema: { type: 'object', properties: { status: { type: 'number' }, data: {} } },
      configSchema: { type: 'object', properties: { baseUrl: { type: 'string' }, allowedHosts: { type: 'array' } } },
      runtime: 'openapi_http',
    },
    {
      id: 'builtin.mcp-client',
      version: '1.0.0',
      name: 'MCP 工具客户端（Client）',
      description: '通过独立沙箱执行器调用管理员白名单登记的 MCP 工具（区分于对外提供检索的 MCP Server）。',
      type: 'tool',
      author: 'PinRAG',
      license: 'Apache-2.0',
      source: 'builtin://catalog',
      capabilities: ['mcp_tools_list', 'mcp_tools_call'],
      permissions: ['mcp:stdio_allowlisted', 'network:allowlisted'],
      inputSchema: { type: 'object', properties: { toolName: { type: 'string' }, arguments: { type: 'object' } } },
      outputSchema: { type: 'object', properties: { content: { type: 'array' } } },
      configSchema: { type: 'object', properties: { transport: { enum: ['http', 'stdio'] }, command: { type: 'string' }, url: { type: 'string' } } },
      runtime: 'mcp_client',
    },
    {
      id: 'builtin.http-connector',
      version: '1.0.0',
      name: 'HTTP JSON 连接器样例',
      description: '示例数据源连接器插件，拉取结构化 JSON 记录并转换为 PinRAG 可入库文档。',
      type: 'connector',
      author: 'PinRAG',
      license: 'Apache-2.0',
      source: 'builtin://catalog',
      capabilities: ['incremental_sync'],
      permissions: ['network:allowlisted', 'kb:read_scoped'],
      inputSchema: { type: 'object', properties: { cursor: { type: 'string' } } },
      outputSchema: { type: 'object', properties: { items: { type: 'array' }, nextCursor: { type: 'string' } } },
      configSchema: { type: 'object', properties: { endpointUrl: { type: 'string' } } },
      runtime: 'openapi_http',
    },
    {
      id: 'builtin.cs-workflow-template',
      version: '1.0.0',
      name: '客服与合同核验工作流模板',
      description: '内置三套受门控问答、合同条款核验和文档入库处理模板。',
      type: 'workflow_template',
      author: 'PinRAG',
      license: 'Apache-2.0',
      source: 'builtin://catalog',
      capabilities: ['template_install'],
      permissions: [],
      inputSchema: {},
      outputSchema: {},
      configSchema: {},
      runtime: 'template',
    },
  ];
  return entries.map((entry) => ({
    ...entry,
    sha256Digest: computeDigest(JSON.stringify(entry)),
  }));
}

export async function runPluginContractTests(manifest: PluginManifest): Promise<{
  passed: boolean;
  checks: Array<{ name: string; pass: boolean; detail: string }>;
}> {
  const parsed = pluginManifestSchema.safeParse(manifest);
  const checks = [
    {
      name: 'manifest_schema',
      pass: parsed.success,
      detail: parsed.success ? 'Manifest conforms to schema v1' : parsed.error.message,
    },
    {
      name: 'pinned_semver',
      pass: /^\d+\.\d+\.\d+/.test(manifest.version),
      detail: `version=${manifest.version}`,
    },
    {
      name: 'license_declared',
      pass: manifest.license.trim().length > 0,
      detail: `license=${manifest.license}`,
    },
    {
      name: 'digest_present',
      pass: /^[a-f0-9]{64}$/.test(manifest.sha256Digest),
      detail: `sha256=${manifest.sha256Digest.slice(0, 12)}...`,
    },
  ];
  return { passed: checks.every((c) => c.pass), checks };
}
