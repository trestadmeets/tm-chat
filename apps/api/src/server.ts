import { loadConfig } from './config';
import { buildApp, createDeps } from './app';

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

await app.listen({ port: config.API_PORT, host: config.API_HOST });

// Avstämning av chattens rum och medlemskap: vid start och var tionde minut.
// Fångar ändringar som inte gått via API:t, t.ex. om Synapse var nere en stund.
if (deps.matrix) {
  const matrix = deps.matrix;
  const run = () => matrix.reconcileAll().catch((err) => app.log.error({ err }, 'Avstämning av chatten misslyckades'));
  void run();
  setInterval(run, 10 * 60_000).unref();
}
