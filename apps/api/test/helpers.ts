import postgres from 'postgres';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { RoleKey } from '@tm/shared';
import { loadConfig } from '../src/config';
import { buildApp, createDeps, type Deps } from '../src/app';
import { withTx } from '../src/db';
import { createAccount } from '../src/services/accounts';
import { createSession } from '../src/services/sessions';
import { hashPassword } from '../src/services/passwords';
import { TEST_ENV, dbUrl } from './env';

export const ORIGIN = 'http://localhost:3000';
export const PASSWORD = 'ett-langt-testlosenord';
let pwHash: string | null = null;

export interface Ctx {
  app: FastifyInstance;
  deps: Deps;
  sql: Deps['sql'];
  superadminId: string;
  close: () => Promise<void>;
}

export async function createCtx(opts: { env?: Record<string, string> } = {}): Promise<Ctx> {
  const name = `tm_test_${randomBytes(4).toString('hex')}`;
  const admin = postgres(TEST_ENV.adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${name} TEMPLATE ${TEST_ENV.template} OWNER ${TEST_ENV.migratorUser}`);
  await admin.unsafe(`GRANT CONNECT ON DATABASE ${name} TO ${TEST_ENV.appUser}`);
  await admin.end();

  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: dbUrl(TEST_ENV.appUser, TEST_ENV.appPassword, name),
    REDIS_URL: TEST_ENV.redisUrl,
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    PUBLIC_ORIGIN: ORIGIN,
    ...opts.env,
  });
  const deps = createDeps(config);
  await deps.redis.flushdb();
  const app = await buildApp(deps);
  await app.ready();
  pwHash ??= await hashPassword(PASSWORD);

  // Installationens första superadmin – samma väg som CLI-kommandot
  const superadminId = await withTx(deps.sql, null, async (tx) => {
    const id = await createAccount(tx, { username: 'superadmin', displayName: 'Super Admin', passwordHash: pwHash! });
    await tx`UPDATE user_verifications SET status = 'verifierad', changed_by = NULL WHERE user_id = ${id}`;
    await tx`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${id}, id, NULL FROM roles WHERE key = 'superadmin'`;
    return id;
  });

  return {
    app, deps, sql: deps.sql, superadminId,
    close: async () => {
      await app.close();
      await deps.sql.end();
      deps.redis.disconnect();
      const a = postgres(TEST_ENV.adminUrl, { max: 1, onnotice: () => {} });
      await a.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}

/**
 * Skapar en användare via samma kodväg som registrering (BAS), och låter sedan
 * en administratör (som standard superadmin) verifiera och tilldela roller.
 */
export async function makeUser(ctx: Ctx, username: string, opts: { verified?: boolean; roles?: RoleKey[]; by?: string } = {}) {
  const by = opts.by ?? ctx.superadminId;
  return withTx(ctx.sql, null, async (tx) => {
    const id = await createAccount(tx, { username, displayName: username.toUpperCase(), passwordHash: pwHash! });
    if (opts.verified || opts.roles?.length) {
      await tx`UPDATE user_verifications SET status = 'verifierad', changed_by = ${by} WHERE user_id = ${id}`;
    }
    for (const r of opts.roles ?? []) {
      await tx`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${id}, id, ${by} FROM roles WHERE key = ${r}`;
    }
    return id;
  });
}

export interface Auth { cookie: string; csrf: string; userId: string }

/** Inloggad session (med genomförd MFA, eftersom MFA testas separat i auth.test.ts). */
export async function sessionFor(ctx: Ctx, userId: string, mfaVerified = true): Promise<Auth> {
  const { token } = await createSession(ctx.sql, userId, { mfaVerified, ip: null, remember: true });
  const [s] = await ctx.sql<{ csrfToken: string }[]>`SELECT csrf_token FROM sessions WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 1`;
  return { cookie: `${ctx.deps.config.cookieName}=${token}`, csrf: s!.csrfToken, userId };
}

export function call(ctx: Ctx, auth: Auth | null, method: InjectOptions['method'], url: string, payload?: unknown, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = { origin: ORIGIN, ...extraHeaders };
  if (auth) {
    headers.cookie = auth.cookie;
    headers['x-csrf-token'] = auth.csrf;
  }
  return ctx.app.inject({ method, url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
}

export async function createInvite(ctx: Ctx, opts: { email?: string; maxUses?: number } = {}) {
  const admin = await sessionFor(ctx, ctx.superadminId);
  const r = await call(ctx, admin, 'POST', '/admin/invitations', { ...opts });
  if (r.statusCode !== 201) throw new Error(r.body);
  return new URL(r.json().link).searchParams.get('kod')!;
}

export async function activeRoles(ctx: Ctx, userId: string) {
  const rows = await ctx.sql<{ key: string }[]>`SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id
    WHERE ur.user_id = ${userId} AND ur.revoked_at IS NULL ORDER BY r.key`;
  return rows.map((r) => r.key);
}
