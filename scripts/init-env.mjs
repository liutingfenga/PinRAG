import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
const settings = readFileSync('.env.example', 'utf8').replace(
  /^(API_TOKEN|POSTGRES_PASSWORD)=$/gm,
  (line) => line + randomBytes(32).toString('hex'),
);
writeFileSync('.env', settings, { mode: 0o600, flag: 'wx' });
