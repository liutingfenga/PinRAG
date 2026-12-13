import { ask } from './client.mjs';
const query = process.argv.slice(2).join(' ').trim();
if (!query || !process.env.API_TOKEN) {
  console.error('Usage: configure .env and run pnpm run ask "SHA-01 每托每天仓储费"');
  process.exitCode = 1;
} else {
  const result = await ask(query);
  console.log(JSON.stringify(result, null, 2));
}
