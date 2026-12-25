import type { CookieSecurityMode } from '@pinrag/shared';
import { SecretVault } from './crypto.js';

export interface AppConfig {
  nodeEnv: string;
  host: string;
  port: number;
  databaseUrl: string;
  apiToken: string;
  storageDir: string;
  stagingDir: string;
  webDistDir: string;
  pgPoolMax: number;
  cookieSecure: boolean;
  cookieSecurityMode: CookieSecurityMode;
  allowedPrivateModelHosts: string[];
  allowedServerDirs: string[];
  parserServiceUrl: string | null;
  parserServiceToken: string | null;
  sandboxServiceUrl: string | null;
  sandboxServiceToken: string | null;
  masterKeyConfigured: boolean;
  vault: SecretVault;
  publicBaseOrigins: string[];
}

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL ?? '';
  const apiToken = env.API_TOKEN ?? '';
  if (!apiToken || apiToken.length < 32 || !databaseUrl) {
    throw Error('Set API_TOKEN (>=32 characters) and DATABASE_URL');
  }
  const nodeEnv = env.NODE_ENV ?? 'development';
  const allowInsecureLan = env.ALLOW_INSECURE_LAN_HTTP_COOKIE === 'true';
  // Enforce Secure cookies in production unless explicitly opted into LAN HTTP mode (§3.2)
  const cookieSecure =
    nodeEnv === 'production'
      ? !allowInsecureLan
      : env.COOKIE_SECURE === 'true'
        ? true
        : false;
  const cookieSecurityMode: CookieSecurityMode = cookieSecure
    ? 'strict_https'
    : 'lan_http_insecure_opt_in';

  const masterKeyRaw = env.PINRAG_MASTER_KEY?.trim() ?? '';
  const allowedPrivateModelHosts = (env.ALLOWED_PRIVATE_MODEL_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedServerDirs = (env.ALLOWED_SERVER_DIRS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const publicBaseOrigins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    nodeEnv,
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.PORT ?? 3000),
    databaseUrl,
    apiToken,
    storageDir: env.STORAGE_DIR ?? './.uploads',
    stagingDir: env.STAGING_DIR ?? './.staging',
    webDistDir: env.WEB_DIST_DIR ?? './apps/web/dist',
    pgPoolMax: Math.min(Math.max(Number(env.PG_POOL_MAX ?? 20), 4), 100),
    cookieSecure,
    cookieSecurityMode,
    allowedPrivateModelHosts,
    allowedServerDirs,
    parserServiceUrl: env.PARSER_SERVICE_URL?.trim() || null,
    parserServiceToken: env.PARSER_SERVICE_TOKEN?.trim() || null,
    sandboxServiceUrl: env.SANDBOX_SERVICE_URL?.trim() || null,
    sandboxServiceToken: env.SANDBOX_SERVICE_TOKEN?.trim() || null,
    masterKeyConfigured: masterKeyRaw.length > 0,
    vault: new SecretVault(masterKeyRaw),
    publicBaseOrigins,
  };
}
