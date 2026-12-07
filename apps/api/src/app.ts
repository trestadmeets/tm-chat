import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { Redis } from 'ioredis';
import type { Config } from './config';
import { createSql, type Sql } from './db';
import { FieldCipher, ipRateKey } from './crypto';
import { PushService } from './services/push';
import { HttpError } from './errors';
import { PermissionService } from './services/permissions';
import { EventBus } from './services/events';
import { MatrixService, matrixConfigFrom } from './services/matrix';
import authPlugin from './plugins/auth';
import authRoutes from './routes/auth';
import meRoutes from './routes/me';
import channelRoutes from './routes/channels';
import adminRoutes from './routes/admin';
import wsRoutes from './routes/ws';
import matrixRoutes from './routes/matrix';
import conversationRoutes from './routes/conversations';
import competitionRoutes from './routes/competitions';
import pollRoutes from './routes/polls';
import listRoutes from './routes/lists';
import raceRoutes from './routes/race';
import alertRoutes from './routes/alerts';
import pushRoutes from './routes/push';
import appserviceRoutes from './routes/appservice';
import devRoutes from './routes/dev';

export interface Deps {
  config: Config;
  sql: Sql;
  redis: Redis;
  redisSub: () => Redis;
  permissionService: PermissionService;
  events: EventBus;
  cipher: FieldCipher;
  /** null när chatten inte är konfigurerad */
  matrix: MatrixService | null;
  /** Pushnotiser. Avstängda (enabled = false) utan VAPID-nycklar. */
  push: PushService;
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: Deps;
    sql: Sql;
  }
}

export function createDeps(config: Config): Deps {
  const sql = createSql(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 });
  const events = new EventBus(redis);
  const mcfg = matrixConfigFrom(config);
  const matrix = mcfg ? new MatrixService(mcfg, sql) : null;
  if (matrix) {
    // Rolländringar, inaktiverade konton och återkallade sessioner slår igenom i chatten direkt.
    events.onUserEvent((userId, event) => {
      const job = event.type === 'session.revoked' ? matrix.logoutDevices(userId) : matrix.reconcileUser(userId);
      job.catch((err) => console.error('Matrix-synk misslyckades', userId, err));
    });
  }
  return {
    config,
    sql,
    redis,
    redisSub: () => new Redis(config.REDIS_URL),
    permissionService: new PermissionService(sql, redis),
    events,
    cipher: new FieldCipher(config.APP_ENCRYPTION_KEY),
    matrix,
    push: new PushService(sql, redis, config),
  };
}

export async function buildApp(deps: Deps, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    // Loggen får metod och adress, aldrig klientens IP.
    logger: opts.logger ? { serializers: { req: (r) => ({ method: r.method, url: r.routeOptions?.url ?? r.url.split('?')[0] }) } } : false,
    trustProxy: deps.config.TRUST_PROXY === 'true',
    bodyLimit: 64 * 1024,
    // Loggar aldrig cookies eller lösenord
    disableRequestLogging: false,
  });
  app.decorate('deps', deps);
  app.decorate('sql', deps.sql);
  // Fylls i av race-routes; finns här så att testerna kan köra jobben direkt.
  app.decorate('jobs', { notifyDue: async () => {}, expireRoles: async () => {} });

  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: deps.config.ANROP_PER_MINUT,
    timeWindow: '1 minute',
    redis: deps.redis,
    nameSpace: 'rl:',
    // Adressen hamnar aldrig i klartext i Redis.
    keyGenerator: (req) => ipRateKey(deps.config.APP_ENCRYPTION_KEY, req.ip),
    errorResponseBuilder: (_req, ctx) => ({
      statusCode: 429,
      error: 'for_manga_anrop',
      message: `För många anrop. Försök igen om ${Math.ceil(ctx.ttl / 1000)} sekunder.`,
    }),
  });
  await app.register(websocket);
  await app.register(authPlugin);
  deps.push.setLogger(app.log);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details });
    }
    const e = err as { statusCode?: number; code?: string; message: string; error?: string };
    if (e.statusCode === 429) return reply.status(429).send({ error: 'for_manga_anrop', message: e.message });
    // Postgres-fel från säkerhetstriggers och constraints
    if (e.code === '42501') return reply.status(403).send({ error: 'atkomst_nekad', message: e.message });
    if (e.code === '23514') return reply.status(409).send({ error: 'regel_bruten', message: e.message });
    if (e.code === '23505' && (e as { constraint_name?: string }).constraint_name === 'user_profiles_alias_unique') {
      return reply.status(409).send({ error: 'alias_upptaget', message: 'Aliaset är redan taget. Välj ett annat.' });
    }
    if (e.code === '23505') return reply.status(409).send({ error: 'finns_redan', message: 'Det finns redan en post med dessa uppgifter.' });
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: 'ogiltig_begaran', message: 'Ogiltig begäran' });
    }
    req.log.error(err);
    return reply.status(500).send({ error: 'serverfel', message: 'Ett oväntat fel inträffade.' });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'hittades_inte', message: 'Hittades inte' }));

  app.get('/health', { config: { access: 'public' } }, async () => ({ ok: true }));
  await app.register(authRoutes, { prefix: '/auth' });
  await app.register(meRoutes, { prefix: '/me' });
  await app.register(channelRoutes, { prefix: '/channels' });
  await app.register(adminRoutes, { prefix: '/admin' });
  await app.register(matrixRoutes, { prefix: '/matrix' });
  await app.register(conversationRoutes, { prefix: '/conversations' });
  await app.register(competitionRoutes, { prefix: '/competitions' });
  await app.register(pollRoutes, { prefix: '/polls' });
  await app.register(listRoutes, { prefix: '/lists' });
  await app.register(raceRoutes, { prefix: '/race' });
  await app.register(alertRoutes, { prefix: '/alerts' });
  await app.register(pushRoutes, { prefix: '/push' });
  await app.register(appserviceRoutes, { prefix: '/matrix-as' });
  // Bara lokal testning; loadConfig vägrar annars starta med flaggan på.
  if (deps.config.DEV_SNABBINLOGGNING === 'på' && deps.config.NODE_ENV === 'development' && !deps.config.secureCookies) {
    await app.register(devRoutes, { prefix: '/dev' });
  }
  await app.register(wsRoutes);
  return app;
}
