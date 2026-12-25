import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt:${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const expected = Buffer.from(hex, 'hex');
  const derived = (await scrypt(password, salt, expected.length)) as Buffer;
  return expected.length === derived.length && timingSafeEqual(expected, derived);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function hmacSha256Hex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

/**
 * AES-256-GCM envelope encryption supporting master key rotation via keyVersion.
 */
export class SecretVault {
  private readonly keys: Map<number, Buffer>;
  private readonly activeVersion: number;

  constructor(masterKeyRingRaw?: string) {
    this.keys = new Map();
    if (masterKeyRingRaw && masterKeyRingRaw.trim().length > 0) {
      // Format: "v1:<hex-or-passphrase>,v2:<hex-or-passphrase>" OR single key string
      const entries = masterKeyRingRaw.includes(':') ? masterKeyRingRaw.split(',') : [`1:${masterKeyRingRaw}`];
      let maxV = 1;
      for (const entry of entries) {
        const idx = entry.indexOf(':');
        if (idx === -1) continue;
        const ver = Number(entry.slice(0, idx).replace(/^v/i, '')) || 1;
        const raw = entry.slice(idx + 1).trim();
        const keyBuf = /^[a-f0-9]{64}$/i.test(raw)
          ? Buffer.from(raw, 'hex')
          : createHash('sha256').update(raw).digest();
        this.keys.set(ver, keyBuf);
        if (ver > maxV) maxV = ver;
      }
      this.activeVersion = maxV;
    } else {
      // Ephemeral fallback ONLY for non-production local startup; secrets cannot survive restart without PINRAG_MASTER_KEY
      this.keys.set(1, createHash('sha256').update('pinrag-ephemeral-dev-only').digest());
      this.activeVersion = 1;
    }
  }

  get currentVersion(): number {
    return this.activeVersion;
  }

  encrypt(plaintext: string): { ciphertext: string; keyVersion: number; mask: string } {
    const key = this.keys.get(this.activeVersion);
    if (!key) throw Error('MASTER_KEY_MISSING');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      ciphertext: `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`,
      keyVersion: this.activeVersion,
      mask: maskSecret(plaintext),
    };
  }

  decrypt(ciphertext: string, keyVersion = 1): string {
    const key = this.keys.get(keyVersion);
    if (!key) throw Error(`MASTER_KEY_VERSION_MISSING:${keyVersion}`);
    const [ivB64, tagB64, dataB64] = ciphertext.split('.');
    if (!ivB64 || !tagB64 || !dataB64) throw Error('INVALID_CIPHERTEXT');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
    return dec.toString('utf8');
  }
}

export function redactText(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]')
    .replace(/(api[_-]?key|token|secret|password)["']?\s*[:=]\s*["']?[^\s"',}]+/gi, '$1=[REDACTED]');
}
