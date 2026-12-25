import { isIP } from 'node:net';

export interface UrlSecurityPolicy {
  /**
   * Explicit allowlist of private/loopback host[:port] or CIDR-like prefixes
   * authorized by an administrator (e.g. for local Ollama / vLLM / TEI).
   * Global SSRF checks are NEVER disabled.
   */
  allowedPrivateHosts?: string[];
  allowHttpForAllowlisted?: boolean;
  blockCloudMetadata?: boolean;
}

const CLOUD_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata.goog',
]);

function isPrivateOrLoopbackIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isPrivateOrLoopbackIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80') ||
    lower.startsWith('::ffff:127.') ||
    lower.startsWith('::ffff:10.') ||
    lower.startsWith('::ffff:192.168.') ||
    lower.startsWith('::ffff:169.254.')
  );
}

export function isHostInAllowlist(url: URL, allowlist: string[] = []): boolean {
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const hostPort = url.port ? `${hostname}:${url.port}` : hostname;
  return allowlist.some((raw) => {
    const entry = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!entry) return false;
    if (entry === hostname || entry === hostPort) return true;
    // Allow simple IPv4 prefix CIDR notation like 192.168.1.0/24
    if (entry.includes('/') && isIP(hostname) === 4) {
      const [base, bitsStr] = entry.split('/');
      const bits = Number(bitsStr);
      if (isIP(base) === 4 && Number.isInteger(bits) && bits >= 8 && bits <= 32) {
        const toInt = (addr: string) =>
          addr.split('.').reduce((acc, octet) => ((acc << 8) | Number(octet)) >>> 0, 0);
        const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
        return (toInt(hostname) & mask) === (toInt(base) & mask);
      }
    }
    return false;
  });
}

export function validateOutboundUrl(rawUrl: string, policy: UrlSecurityPolicy = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Error('INVALID_URL');
  }
  if (parsed.username || parsed.password) {
    throw Error('URL_CREDENTIALS_FORBIDDEN');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if ((policy.blockCloudMetadata ?? true) && CLOUD_METADATA_HOSTS.has(hostname)) {
    throw Error('SSRF_METADATA_BLOCKED');
  }

  const allowlisted = isHostInAllowlist(parsed, policy.allowedPrivateHosts);
  if (parsed.protocol === 'http:') {
    if (!policy.allowHttpForAllowlisted || !allowlisted) {
      throw Error('HTTP_NOT_ALLOWED');
    }
  } else if (parsed.protocol !== 'https:') {
    throw Error('UNSUPPORTED_PROTOCOL');
  }

  const ipVersion = isIP(hostname);
  const isLoopbackName = hostname === 'localhost' || hostname.endsWith('.localhost');
  const isPrivate =
    isLoopbackName ||
    (ipVersion === 4 && isPrivateOrLoopbackIPv4(hostname)) ||
    (ipVersion === 6 && isPrivateOrLoopbackIPv6(hostname));

  if (isPrivate && !allowlisted) {
    throw Error('SSRF_PRIVATE_HOST_BLOCKED');
  }

  return parsed;
}
