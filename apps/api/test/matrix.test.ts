import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCtx, makeUser, sessionFor, call, PASSWORD, type Ctx } from './helpers';
import { MATRIX_TEST_ENV } from './env';
import { LEVEL } from '../src/services/matrix';
import { generateKeyPairSync, sign } from 'node:crypto';

/** Kanonisk JSON enligt Matrix: sorterade nycklar, inga mellanslag. */
const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v);
const unpadded = (b: Buffer) => b.toString('base64').replace(/=+$/, '');

/** Skapar en uppsättning korssigneringsnycklar (bara publika delar skickas). */
function crossSigningKeys(mxid: string) {
  const kp = () => {
    const k = generateKeyPairSync('ed25519');
    const pub = unpadded(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
    return { pub, priv: k.privateKey };
  };
  const master = kp(); const ssk = kp(); const usk = kp();
  const key = (usage: string, k: { pub: string }) => ({ user_id: mxid, usage: [usage], keys: { [`ed25519:${k.pub}`]: k.pub } });
  const signed = (obj: Record<string, unknown>) => ({
    ...obj,
    signatures: { [mxid]: { [`ed25519:${master.pub}`]: unpadded(sign(null, Buffer.from(canonical(obj)), master.priv)) } },
  });
  return { master_key: key('master', master), self_signing_key: signed(key('self_signing', ssk)), user_signing_key: signed(key('user_signing', usk)) };
}

/**
 * Chatten mot en riktig Synapse. Visar att medlemskap i de krypterade rummen
 * följer rollerna, och att ingen kan ta sig förbi Trestad genom att prata direkt med Matrix.
 */
describe.skipIf(!MATRIX_TEST_ENV)('Krypterad chatt (Matrix)', () => {
  let ctx: Ctx;
  const hs = MATRIX_TEST_ENV?.MATRIX_INTERNAL_URL ?? '';
  const rooms = new Map<string, string>(); // kanalnamn → rum

  /** Loggar in i chatten som användaren, precis som webbläsaren gör. */
  async function chatLogin(userId: string) {
    const auth = await sessionFor(ctx, userId);
    const r = await call(ctx, auth, 'POST', '/matrix/login');
    expect(r.statusCode).toBe(200);
    const { loginToken, userId: mxid } = r.json();
    const res = await fetch(`${hs}/_matrix/client/v3/login`, { method: 'POST', body: JSON.stringify({ type: 'org.matrix.login.jwt', token: loginToken }) });
    const body = await res.json() as { access_token: string; user_id: string };
    if (!body.user_id) throw new Error(`Matrix-inloggning misslyckades: ${JSON.stringify(body)}`);
    expect(body.user_id).toBe(mxid);
    return { mxid: mxid as string, token: body.access_token, auth };
  }
  async function mx(token: string, method: string, path: string, body?: unknown) {
    const res = await fetch(`${hs}/_matrix/client/v3${path}`, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
  }
  const joined = async (token: string) => new Set((await mx(token, 'GET', '/joined_rooms')).json.joined_rooms as string[]);
  const level = async (token: string, room: string, mxid: string) => {
    const pl = (await mx(token, 'GET', `/rooms/${encodeURIComponent(room)}/state/m.room.power_levels/`)).json as { users?: Record<string, number>; users_default?: number };
    return pl.users?.[mxid] ?? pl.users_default ?? 0;
  };

  beforeAll(async () => {
    ctx = await createCtx({ env: MATRIX_TEST_ENV! });
    await ctx.deps.matrix!.reconcileAll();
    for (const r of await ctx.sql<{ name: string; matrixRoomId: string }[]>`SELECT name, matrix_room_id FROM channels WHERE kind = 'kanal'`) {
      rooms.set(r.name, r.matrixRoomId);
    }
  });
  afterAll(() => ctx?.close());

  it('skapar ett krypterat rum per kanal, där nya medlemmar inte ser äldre historik', async () => {
    expect(rooms.size).toBe(12);
    const bas = await chatLogin(await makeUser(ctx, 'rumkoll'));
    const room = rooms.get('Fordonsfrågor')!;
    const state = (await mx(bas.token, 'GET', `/rooms/${encodeURIComponent(room)}/state`)).json as unknown as { type: string; content: Record<string, unknown> }[];
    expect(state.find((e) => e.type === 'm.room.encryption')?.content.algorithm).toBe('m.megolm.v1.aes-sha2');
    expect(state.find((e) => e.type === 'm.room.history_visibility')?.content.history_visibility).toBe('joined');
    expect(state.find((e) => e.type === 'm.room.join_rules')?.content.join_rule).toBe('invite');
  });

  it('BAS kommer bara in i ALLMÄNT-kanalerna', async () => {
    const bas = await chatLogin(await makeUser(ctx, 'basperson'));
    const j = await joined(bas.token);
    expect(j.has(rooms.get('Fordonsfrågor')!)).toBe(true);
    expect(j.has(rooms.get('Köp och sälj')!)).toBe(true);
    for (const n of ['Förarchatt', 'Intern information', 'Kvällsplanering', 'Säsongsinformation', 'Administratörschatt', 'Moderatorchatt']) {
      expect(j.has(rooms.get(n)!), n).toBe(false);
    }
    expect(await level(bas.token, rooms.get('Fordonsfrågor')!, bas.mxid)).toBe(LEVEL.write);
  });

  it('verifierad FÖRARE får Förarchatt, och återkallad verifiering tar bort den direkt', async () => {
    const id = await makeUser(ctx, 'forare1', { roles: ['forare'] });
    const driver = await chatLogin(id);
    expect((await joined(driver.token)).has(rooms.get('Förarchatt')!)).toBe(true);
    const admin = await sessionFor(ctx, ctx.superadminId);
    const r = await call(ctx, admin, 'POST', `/admin/users/${id}/verification`, { action: 'aterkalla', note: 'Test' });
    expect(r.statusCode, r.body).toBe(200);
    await ctx.deps.matrix!.reconcileUser(id);
    const j = await joined(driver.token);
    expect(j.has(rooms.get('Förarchatt')!)).toBe(false);
    expect(j.has(rooms.get('Fordonsfrågor')!)).toBe(true);
  });

  it('läsrättighet utan skrivrätt: förare kan läsa men inte skriva i Intern information', async () => {
    const driver = await chatLogin(await makeUser(ctx, 'forare2', { roles: ['forare'] }));
    const room = rooms.get('Intern information')!;
    expect((await joined(driver.token)).has(room)).toBe(true);
    expect(await level(driver.token, room, driver.mxid)).toBe(LEVEL.read);
    const send = await mx(driver.token, 'PUT', `/rooms/${encodeURIComponent(room)}/send/m.room.message/t1`, { msgtype: 'm.text', body: 'hej' });
    expect(send.status).toBe(403);
  });

  it('när admin tar bort FÖRARE åker personen ut ur Förarchatt direkt, och övriga rum finns kvar', async () => {
    const id = await makeUser(ctx, 'forare3', { roles: ['forare', 'kvallslista'] });
    const u = await chatLogin(id);
    expect((await joined(u.token)).has(rooms.get('Förarchatt')!)).toBe(true);
    const admin = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, admin, 'DELETE', `/admin/users/${id}/roles/forare`, { reason: 'Test' })).statusCode).toBe(200);
    await ctx.deps.matrix!.reconcileUser(id); // väntar in kön; själva synken startades av rolländringen
    const j = await joined(u.token);
    expect(j.has(rooms.get('Förarchatt')!)).toBe(false);
    expect(j.has(rooms.get('Kvällsplanering')!)).toBe(true);
    expect(j.has(rooms.get('Fordonsfrågor')!)).toBe(true);
  });

  it('ingen kan gå förbi Trestad genom att prata direkt med Matrix', async () => {
    const bas = await chatLogin(await makeUser(ctx, 'fuskare'));
    const pub = encodeURIComponent(rooms.get('Fordonsfrågor')!);
    const internal = encodeURIComponent(rooms.get('Förarchatt')!);
    // Gå med i en kanal man inte har behörighet till
    expect((await mx(bas.token, 'POST', `/join/${internal}`, {})).status).toBe(403);
    // Skapa egna rum
    expect((await mx(bas.token, 'POST', '/createRoom', { name: 'eget' })).status).toBe(403);
    // Bjuda in någon
    const other = await chatLogin(await makeUser(ctx, 'annan'));
    expect((await mx(bas.token, 'POST', `/rooms/${pub}/invite`, { user_id: other.mxid })).status).toBe(403);
    // Höja sin egen nivå, öppna rummet eller stänga av historikskyddet
    const pl = (await mx(bas.token, 'GET', `/rooms/${pub}/state/m.room.power_levels/`)).json as { users: Record<string, number> };
    expect((await mx(bas.token, 'PUT', `/rooms/${pub}/state/m.room.power_levels/`, { ...pl, users: { ...pl.users, [bas.mxid]: 100 } })).status).toBe(403);
    expect((await mx(bas.token, 'PUT', `/rooms/${pub}/state/m.room.join_rules/`, { join_rule: 'public' })).status).toBe(403);
    expect((await mx(bas.token, 'PUT', `/rooms/${pub}/state/m.room.history_visibility/`, { history_visibility: 'shared' })).status).toBe(403);
    // Byta visningsnamn för att utge sig för att vara någon annan
    expect((await mx(bas.token, 'PUT', `/profile/${encodeURIComponent(bas.mxid)}/displayname`, { displayname: 'Admin' })).status).toBe(403);
    // Adminvägarna i Synapse
    const admin = await fetch(`${hs}/_synapse/admin/v2/users/${encodeURIComponent(other.mxid)}`, { headers: { authorization: `Bearer ${bas.token}` } });
    expect(admin.status).toBe(403);
  });

  it('en förfalskad eller utgången inloggningsbiljett avvisas', async () => {
    const login = (token: string) => fetch(`${hs}/_matrix/client/v3/login`, { method: 'POST', body: JSON.stringify({ type: 'org.matrix.login.jwt', token }) });
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const forged = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'tm-x', iss: 'trestad-api', aud: 'trestad-matrix', exp: 9e9 })}.ogiltig`;
    expect((await login(forged)).status).toBe(403);
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'tm-x', iss: 'trestad-api', aud: 'trestad-matrix', exp: 9e9 })}.`;
    expect((await login(none)).status).toBe(403);
  });

  it('inaktiverat konto: alla chattinloggningar upphör och personen lämnar alla rum', async () => {
    const id = await makeUser(ctx, 'inaktiveras', { roles: ['forare'] });
    const u = await chatLogin(id);
    const admin = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, admin, 'POST', `/admin/users/${id}/deactivate`, { reason: 'Test' })).statusCode).toBe(200);
    await ctx.deps.matrix!.reconcileUser(id);
    expect((await mx(u.token, 'GET', '/account/whoami')).status).toBe(401);
    // Ett inaktiverat konto får ingen ny biljett
    expect((await call(ctx, u.auth, 'POST', '/matrix/login')).statusCode).toBe(401);
    // Rummen: ingen av kanalerna har personen kvar som medlem
    const watcher = await chatLogin(await makeUser(ctx, 'observator'));
    const members = (await mx(watcher.token, 'GET', `/rooms/${encodeURIComponent(rooms.get('Fordonsfrågor')!)}/joined_members`)).json.joined as Record<string, unknown>;
    expect(Object.keys(members)).not.toContain(u.mxid);
  });

  it('återkallade sessioner loggar också ut chatten', async () => {
    const id = await makeUser(ctx, 'aterkallas');
    const u = await chatLogin(id);
    const admin = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, admin, 'POST', `/admin/users/${id}/sessions/revoke`)).statusCode).toBe(200);
    await ctx.deps.matrix!.logoutDevices(id); // väntar in kön
    expect((await mx(u.token, 'GET', '/account/whoami')).status).toBe(401);
  });

  it('logga ut andra chattenheter kräver lösenord och gäller bara egna enheter', async () => {
    const id = await makeUser(ctx, 'flerenheter');
    const a = await chatLogin(id);
    const b = await chatLogin(id);
    const other = await chatLogin(await makeUser(ctx, 'grannen'));
    const bDevice = (await mx(b.token, 'GET', '/account/whoami')).json.device_id as string;
    const otherDevice = (await mx(other.token, 'GET', '/account/whoami')).json.device_id as string;

    expect((await call(ctx, a.auth, 'POST', '/matrix/devices/delete', { password: 'fel-losenord', deviceIds: [bDevice] })).statusCode).toBe(400);
    expect((await mx(b.token, 'GET', '/account/whoami')).status).toBe(200);

    const r = await call(ctx, a.auth, 'POST', '/matrix/devices/delete', { password: PASSWORD, deviceIds: [bDevice, otherDevice] });
    expect(r.statusCode).toBe(200);
    expect(r.json().removed).toBe(1);
    expect((await mx(b.token, 'GET', '/account/whoami')).status).toBe(401);
    expect((await mx(a.token, 'GET', '/account/whoami')).status).toBe(200);
    expect((await mx(other.token, 'GET', '/account/whoami')).status).toBe(200); // någon annans enhet rörs inte
  });

  it('börja om med ny krypteringsidentitet: kräver lösenord, bara egna nycklar, och ersätter de gamla', async () => {
    const u = await chatLogin(await makeUser(ctx, 'borjaom'));
    // Första gången laddar klienten själv upp sina nycklar.
    const first = crossSigningKeys(u.mxid);
    expect((await mx(u.token, 'POST', '/keys/device_signing/upload', first)).status).toBe(200);
    // Att byta dem direkt mot Matrix kräver något chatten inte har: lösenord i Matrix.
    expect((await mx(u.token, 'POST', '/keys/device_signing/upload', crossSigningKeys(u.mxid))).status).toBe(401);

    const fresh = crossSigningKeys(u.mxid);
    expect((await call(ctx, u.auth, 'POST', '/matrix/reset-identity', { password: 'fel-losenord', keys: fresh })).statusCode).toBe(400);
    const someoneElse = crossSigningKeys('@nagon-annan:localhost');
    expect((await call(ctx, u.auth, 'POST', '/matrix/reset-identity', { password: PASSWORD, keys: someoneElse })).statusCode).toBe(400);
    const ok = await call(ctx, u.auth, 'POST', '/matrix/reset-identity', { password: PASSWORD, keys: fresh });
    expect(ok.statusCode, ok.body).toBe(200);

    const q = await mx(u.token, 'POST', '/keys/query', { device_keys: { [u.mxid]: [] } });
    const master = (q.json.master_keys as Record<string, { keys: Record<string, string> }>)[u.mxid]!;
    expect(Object.values(master.keys)).toEqual(Object.values(fresh.master_key.keys));
    const [log] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM security_log WHERE event = 'chatt.identitet_aterstalld'`;
    expect(log!.n).toBe(1);
  });

  it('namn i chatten kommer från Trestad', async () => {
    const u = await chatLogin(await makeUser(ctx, 'namnkoll'));
    const r = await call(ctx, u.auth, 'GET', '/matrix/members');
    const me = r.json().members.find((m: { matrixUserId: string }) => m.matrixUserId === u.mxid);
    expect(me.displayName).toBe('NAMNKOLL');
  });

  it('kanallistan visar rum-id bara för kanaler man får läsa', async () => {
    const u = await chatLogin(await makeUser(ctx, 'listkoll'));
    const r = await call(ctx, u.auth, 'GET', '/channels');
    const all = r.json().categories.flatMap((c: { channels: { name: string; matrixRoomId: string | null }[] }) => c.channels);
    expect(all.find((c: { name: string }) => c.name === 'Fordonsfrågor').matrixRoomId).toBe(rooms.get('Fordonsfrågor'));
    expect(all.find((c: { name: string }) => c.name === 'Förarchatt')).toBeUndefined();
  });
});

describe('Chatten utan Synapse', () => {
  it('svarar 503 i stället för att låtsas fungera', async () => {
    const ctx = await createCtx();
    try {
      const auth = await sessionFor(ctx, ctx.superadminId);
      expect((await call(ctx, auth, 'POST', '/matrix/login')).statusCode).toBe(503);
      expect((await call(ctx, null, 'POST', '/matrix/login')).statusCode).toBe(401);
    } finally {
      await ctx.close();
    }
  });
});
