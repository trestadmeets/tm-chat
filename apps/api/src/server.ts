import { loadConfig } from './config';
import { buildApp, createDeps } from './app';
import { expireReservations } from './routes/competitions';
import { sealLegacyIps } from './services/ip';

const config = loadConfig();
const deps = createDeps(config);
const app = await buildApp(deps, { logger: true });

const close = async () => {
  await app.close();
  await deps.sql.end();
  deps.redis.disconnect();
  process.exit(0);
};
process.on('SIGTERM', close);
process.on('SIGINT', close);

// IP-nät från före krypteringen krypteras en gång.
void sealLegacyIps(deps.sql, deps.cipher)
  .then((n) => { if (n) app.log.info(`Krypterade ${n} äldre IP-nät i loggarna`); })
  .catch((err) => app.log.error({ err }, 'Kunde inte kryptera äldre IP-nät'));

await app.listen({ port: config.API_PORT, host: config.API_HOST });

// Avstämning av chattens rum och medlemskap: vid start och var tionde minut.
// Fångar ändringar som inte gått via API:t, t.ex. om Synapse var nere en stund.
if (deps.matrix) {
  const matrix = deps.matrix;
  const run = () => matrix.reconcileAll().catch((err) => app.log.error({ err }, 'Avstämning av chatten misslyckades'));
  void run();
  setInterval(run, 10 * 60_000).unref();
}

// Tävlingar: reservationer som gått ut släpps var tionde sekund, så att lediga platser syns live.
// Reglerna gäller ändå utan jobbet – databasen räknar aldrig en utgången reservation som en plats.
setInterval(() => { void expireReservations(app).catch((err) => app.log.error({ err }, 'Kunde inte släppa utgångna reservationer')); }, 10_000).unref();
