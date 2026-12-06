// Gemensamt för webbläsartesterna. Läser .env i repots rot.
const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '..', '.env');
const env = {
  ...(fs.existsSync(envFile)
    ? Object.fromEntries(fs.readFileSync(envFile, 'utf8').split('\n').map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]))
    : {}),
  ...process.env,
};
const shots = path.join(__dirname, 'skarmbilder');
fs.mkdirSync(shots, { recursive: true });

module.exports = {
  env,
  BASE: env.E2E_BASE_URL || 'http://localhost:3000',
  // Testerna kontrollerar direkt i Synapses databas att ingen klartext finns där.
  SYNAPSE_DB_URL: env.E2E_SYNAPSE_DB_URL || 'postgres://postgres:postgres@127.0.0.1:5432/synapse',
  shot: (prefix) => path.join(shots, prefix),
};
