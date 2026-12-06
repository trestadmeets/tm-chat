// Fyller i Synapse-mallarna med värden från miljön. Saknas ett värde avbryts det.
// Användning: node render.mjs <utmapp>
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
if (!out) { console.error('Ange utmapp.'); process.exit(1); }
const env = {
  SYNAPSE_DATA_DIR: out,
  SYNAPSE_BIND: '127.0.0.1',
  SYNAPSE_DB_HOST: '127.0.0.1',
  SYNAPSE_DB_NAME: 'synapse',
  SYNAPSE_DB_USER: 'synapse',
  MATRIX_BOT_LOCALPART: 'trestad',
  SYNAPSE_RC_LOGIN_PER_SECOND: '0.17',
  SYNAPSE_RC_LOGIN_BURST: '10',
  ...process.env,
};
env.MATRIX_SERVER_NAME_REGEX ??= env.MATRIX_SERVER_NAME?.replace(/[.*+?^${}()|[\]\\]/g, '\\\\$&');
const missing = new Set();
const fill = (s) => s.replace(/\$\{([A-Z0-9_]+)\}/g, (_, k) => {
  if (!env[k]) missing.add(k);
  return env[k] ?? '';
});
mkdirSync(join(out, 'media'), { recursive: true });
const files = { 'homeserver.yaml': 'homeserver.template.yaml', 'appservice.yaml': 'appservice.template.yaml' };
const rendered = Object.fromEntries(Object.entries(files).map(([to, from]) => [to, fill(readFileSync(join(here, from), 'utf8'))]));
if (missing.size) { console.error(`Saknade värden: ${[...missing].join(', ')}`); process.exit(1); }
for (const [to, text] of Object.entries(rendered)) writeFileSync(join(out, to), text, { mode: 0o600 });
copyFileSync(join(here, 'log.yaml'), join(out, 'log.yaml'));
console.log(`Synapse-konfiguration skriven till ${out}`);
