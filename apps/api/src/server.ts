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
