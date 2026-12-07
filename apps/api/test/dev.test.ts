import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { call, createCtx, makeUser, type Ctx } from './helpers';

/** Snabbinloggningen för lokal testning får aldrig finnas utanför utvecklingsläget. */
const ctxs: Ctx[] = [];
afterAll(async () => { for (const c of ctxs) await c.close(); });

describe('Snabbinloggning för testkonton', () => {
  it('finns inte när flaggan är av, även i utvecklingsläge', async () => {
    const ctx = await createCtx({ env: { NODE_ENV: 'development' } }); ctxs.push(ctx);
    await makeUser(ctx, 'testperson', { verified: true });
    expect((await call(ctx, null, 'GET', '/dev/accounts')).statusCode).toBe(404);
    expect((await call(ctx, null, 'POST', '/dev/login', { username: 'testperson' })).statusCode).toBe(404);
  });

  it('kan inte slås på i produktion, test eller med https', () => {
    const base = { DATABASE_URL: 'postgres://a:b@localhost/x', REDIS_URL: 'redis://localhost', APP_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), DEV_SNABBINLOGGNING: 'på' };
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://trestad.example' })).toThrow(/DEV_SNABBINLOGGNING/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'test', PUBLIC_ORIGIN: 'http://localhost:3000' })).toThrow(/DEV_SNABBINLOGGNING/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'development', PUBLIC_ORIGIN: 'https://trestad.example' })).toThrow(/DEV_SNABBINLOGGNING/);
  });

  it('loggar in som kontot precis som det är, utan att ändra roller', async () => {
    const ctx = await createCtx({ env: { NODE_ENV: 'development', DEV_SNABBINLOGGNING: 'på' } }); ctxs.push(ctx);
    const id = await makeUser(ctx, 'publiken', { roles: ['kvallslista'] });
    const list = await call(ctx, null, 'GET', '/dev/accounts');
    expect(list.statusCode).toBe(200);
    expect(list.json().accounts.find((a: { username: string }) => a.username === 'publiken').roles).toEqual(['kvallslista']);

    const res = await call(ctx, null, 'POST', '/dev/login', { username: 'publiken' });
    expect(res.statusCode).toBe(200);
    const raw = res.headers['set-cookie'];
    const cookie = String((Array.isArray(raw) ? raw : [raw]).find((c) => String(c).startsWith(ctx.deps.config.cookieName))).split(';')[0]!;
    const s = await ctx.app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } });
    expect(s.json().user.id).toBe(id);
    expect(s.json().roles).toContain('kvallslista');
    expect(s.json().roles).not.toContain('forare');
    expect(s.json().permissions).not.toContain('race.manage');
    expect((await call(ctx, null, 'POST', '/dev/login', { username: 'finns-inte' })).statusCode).toBe(404);
  });
});
