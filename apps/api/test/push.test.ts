/**
 * Pushnotiser: rätt personer får rätt notiser, och aldrig någon plats eller meddelandetext.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import webpush from 'web-push';
import type { RoleKey } from '@tm/shared';
import { call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';
import { TEST_ENV } from './env';

const HS_TOKEN = 'hs-token-'.padEnd(48, 'x');
let ctx: Ctx;
let admin: Auth;
let n = 0;
/** Notiserna som skickats, per prenumeration (en per person i testerna). */
let sent: { endpoint: string; msg: { kind: string; title: string; body: string; url: string } }[] = [];

beforeAll(async () => {
  const keys = webpush.generateVAPIDKeys();
  ctx = await createCtx({ env: { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, MATRIX_HS_TOKEN: HS_TOKEN } });
  ctx.deps.push.transport = async (sub, payload) => {
    if (sub.endpoint.endsWith('/borta')) { const e = new Error('Gone') as Error & { statusCode: number }; e.statusCode = 410; throw e; }
    sent.push({ endpoint: sub.endpoint, msg: JSON.parse(payload) });
    return { statusCode: 201 };
  };
  const id = await makeUser(ctx, 'pushadmin', { roles: ['administrator'] });
  admin = await sessionFor(ctx, id);
  await subscribe(admin, 'pushadmin');
});
afterAll(async () => { await ctx?.close(); });

const KEYS = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };
const endpoint = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`;
async function subscribe(a: Auth, name: string) {
  const r = await call(ctx, a, 'POST', '/push/subscribe', { endpoint: endpoint(name), keys: KEYS, device: 'Android' });
  expect(r.statusCode, r.body).toBe(200);
}
async function person(roles: RoleKey[], opts: { subscribe?: boolean; verified?: boolean } = {}) {
  const name = `pu${++n}`;
  const id = await makeUser(ctx, name, { roles, verified: opts.verified ?? true });
  const auth = await sessionFor(ctx, id);
  if (opts.subscribe !== false) await subscribe(auth, name);
  return { id, name, auth };
}
/** Väntar in notiser som skickas i bakgrunden, och tömmer listan. */
async function received(wait = 150) {
  await new Promise((r) => setTimeout(r, wait));
  const out = sent;
  sent = [];
  return out;
}
const who = (list: typeof sent) => list.map((s) => s.endpoint.split('/').pop()).sort();
async function asSuperuser(fn: (tx: postgres.TransactionSql) => Promise<unknown>) {
  const url = new URL(TEST_ENV.adminUrl);
  url.pathname = new URL(ctx.deps.config.DATABASE_URL).pathname;
  const su = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await su.begin(async (tx) => { await tx`SET LOCAL session_replication_role = replica`; await fn(tx); });
  await su.end();
}
const GKN = { name: 'GKN', mapsUrl: 'https://maps.app.goo.gl/abc123XYZ', address: 'Flygfältsvägen 1, Trollhättan' };
let locationId: string;
async function location() {
  if (locationId) return locationId;
  const r = await call(ctx, admin, 'POST', '/race/locations', GKN);
  expect(r.statusCode, r.body).toBe(201);
  locationId = r.json().id;
  return locationId;
}
const noPlace = (list: typeof sent) => {
  for (const s of list) {
    const text = JSON.stringify(s.msg);
    for (const v of Object.values(GKN)) expect(text).not.toContain(v);
  }
};

describe('Pushnotiser', () => {
  it('bara riktiga pushtjänster godtas, och bara för verifierade konton', async () => {
    const p = await person(['forare'], { subscribe: false });
    for (const bad of ['https://evil.example.com/push', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://user:pw@fcm.googleapis.com/x', 'https://127.0.0.1/x']) {
      expect((await call(ctx, p.auth, 'POST', '/push/subscribe', { endpoint: bad, keys: KEYS })).statusCode, bad).toBe(400);
    }
    const unverified = await person([], { subscribe: false, verified: false });
    expect((await call(ctx, unverified.auth, 'POST', '/push/subscribe', { endpoint: endpoint('x'), keys: KEYS })).statusCode).toBe(403);
    expect((await call(ctx, null, 'POST', '/push/subscribe', { endpoint: endpoint('x'), keys: KEYS })).statusCode).toBe(401);
    expect((await call(ctx, p.auth, 'GET', '/push/config')).json()).toMatchObject({ enabled: true, publicKey: expect.any(String) });
  });

  it('en plats i race hubben: förarna direkt, publiken när den släpps, och aldrig var', async () => {
    const driver = await person(['forare']);
    const evening = await person(['kvallslista']);
    const season = await person(['sasongslista']);
    const both = await person(['forare', 'kvallslista']);
    const outsider = await person([]);
    await received(0);

    const r = await call(ctx, admin, 'POST', '/race/releases', { locationId: await location(), delayMinutes: 30 });
    expect(r.statusCode, r.body).toBe(201);
    const first = await received();
    expect(who(first)).toEqual([driver.name, both.name, 'pushadmin'].sort());
    expect(first[0]!.msg).toMatchObject({ kind: 'plats', title: 'Ny plats släppt' });
    noPlace(first);

    expect((await call(ctx, admin, 'POST', `/race/releases/${r.json().id}/release-now`, {})).statusCode).toBe(200);
    const pub = await received();
    // Publiken – men inte de som redan fått den, och inte den utan roll.
    expect(who(pub)).toEqual([evening.name, season.name].sort());
    expect(who(pub)).not.toContain(outsider.name);
    noPlace(pub);
  });

  it('en tävlings plats går aldrig till förarna, och till publiken bara om den är ikryssad', async () => {
    const driver = await person(['forare']);
    const evening = await person(['kvallslista']);
    const entrant = await person(['forare']);
    const c = await call(ctx, admin, 'POST', '/competitions', { name: 'Pushrace', buyIn: 100, serviceFeePercent: 0 });
    const cid = c.json().id as string;
    const code = (await call(ctx, entrant.auth, 'POST', `/competitions/${cid}/entries`, { carMake: 'Volvo', carModel: '240', regPlate: 'PSH 001' })).json().entry.paymentCode;
    const entry = (await call(ctx, admin, 'POST', '/competitions/scan', { code })).json().entry;
    await received(0);
    expect((await call(ctx, admin, 'POST', `/competitions/entries/${entry.id}/decision`, { decision: 'godkann' })).statusCode).toBe(200);
    const paid = await received();
    expect(who(paid)).toEqual([entrant.name]);
    expect(paid[0]!.msg).toMatchObject({ kind: 'tavling', url: `/tavlingar/${cid}` });

    // Utan publik: bara den som betalat (och administratören), inte ens efter att platsen släppts.
    const r1 = await call(ctx, admin, 'POST', '/race/releases', { locationId: await location(), delayMinutes: 0, competitionId: cid });
    expect(r1.statusCode, r1.body).toBe(201);
    expect(who(await received())).toEqual([entrant.name, 'pushadmin'].sort());

    // Med publiken ikryssad: Kvällslista och Säsongslista när den släpps. Förarna aldrig.
    expect((await call(ctx, admin, 'PATCH', `/competitions/${cid}`, { infoToPublic: true })).statusCode).toBe(200);
    await received(0);
    const r2 = await call(ctx, admin, 'POST', '/race/releases', { locationId: await location(), delayMinutes: 10, competitionId: cid });
    expect(who(await received())).toEqual([entrant.name, 'pushadmin'].sort());
    await call(ctx, admin, 'POST', `/race/releases/${r2.json().id}/release-now`, {});
    const pub = await received();
    expect(who(pub)).toContain(evening.name);
    expect(who(pub)).not.toContain(driver.name);
    expect(who(pub)).not.toContain(entrant.name);
    noPlace(pub);

    // Avslutad: deltagarna får veta det, och sedan inga fler notiser om tävlingen.
    expect((await call(ctx, admin, 'PATCH', `/competitions/${cid}`, { status: 'avslutad' })).statusCode).toBe(200);
    const end = await received();
    expect(who(end)).toEqual([entrant.name]);
    expect(end[0]!.msg.body).toBe('Tävlingen är avslutad.');
  });

  it('inställningarna styr, och en utloggad enhet får inget', async () => {
    const driver = await person(['forare']);
    const s = await call(ctx, driver.auth, 'GET', '/push/settings');
    expect(s.json()).toMatchObject({ settings: { platser: true, kanaler: false }, devices: 1 });
    expect((await call(ctx, driver.auth, 'PUT', '/push/settings', { platser: false })).statusCode).toBe(200);
    expect((await call(ctx, driver.auth, 'PUT', '/push/settings', { okand: true })).statusCode).toBe(400);
    await received(0);
    await call(ctx, admin, 'POST', '/race/releases', { locationId: await location(), delayMinutes: 30 });
    expect(who(await received())).not.toContain(driver.name);

    expect((await call(ctx, driver.auth, 'POST', '/push/test', {})).json()).toEqual({ sent: 1 });
    await received(0);
    await call(ctx, driver.auth, 'POST', '/auth/logout', {});
    expect(await ctx.sql`SELECT 1 FROM push_subscriptions WHERE user_id = ${driver.id}`).toHaveLength(0);
  });

  it('en prenumeration som pushtjänsten säger är borta tas bort', async () => {
    const p = await person(['forare'], { subscribe: false });
    await call(ctx, p.auth, 'POST', '/push/subscribe', { endpoint: endpoint('borta'), keys: KEYS });
    expect((await call(ctx, p.auth, 'POST', '/push/test', {})).json()).toEqual({ sent: 0 });
    expect(await ctx.sql`SELECT 1 FROM push_subscriptions WHERE user_id = ${p.id}`).toHaveLength(0);
  });

  it('POLIS: alla som läser infokanalerna, utom den som larmade', async () => {
    await asSuperuser(async (tx) => {
      await tx`UPDATE channels SET matrix_room_id = '!' || info_list || ':test' WHERE info_list IS NOT NULL`;
    });
    const driver = await person(['forare']);
    const season = await person(['sasongslista']);
    const outsider = await person([]);
    await received(0);
    const r = await call(ctx, admin, 'POST', '/alerts/police', {});
    expect(r.statusCode, r.body).toBe(200);
    const got = await received();
    expect(who(got)).toEqual(expect.arrayContaining([driver.name, season.name]));
    expect(who(got)).not.toContain(outsider.name);
    expect(who(got)).not.toContain('pushadmin');
    expect(got.every((s) => s.msg.kind === 'polis')).toBe(true);
  });

  it('chatten: Synapse måste ha rätt token, och notisen säger bara vem som skrev', async () => {
    const a = await person(['forare']);
    const b = await person(['forare']);
    const evening = await person(['kvallslista']);
    await asSuperuser(async (tx) => {
      await tx`UPDATE users SET matrix_user_id = '@' || username || ':test' WHERE id IN ${tx([a.id, b.id])}`;
    });
    const txn = (events: unknown[], token = HS_TOKEN) => ctx.app.inject({
      method: 'PUT', url: `/matrix-as/_matrix/app/v1/transactions/t${++n}`, payload: { events },
      headers: { authorization: `Bearer ${token}` },
    });
    const ev = { type: 'm.room.encrypted', room_id: '!forare:test', sender: `@${a.name}:test`, event_id: '$1', content: { ciphertext: 'hemligt' } };
    expect((await txn([ev], 'fel'.padEnd(48, 'y'))).statusCode).toBe(403);
    await received(0);
    expect((await txn([ev])).statusCode).toBe(200);
    const got = await received(300);
    expect(who(got)).toContain(b.name);
    expect(who(got)).not.toContain(a.name);
    expect(who(got)).not.toContain(evening.name);
    expect(JSON.stringify(got)).not.toContain('hemligt');
    expect(got[0]!.msg).toMatchObject({ kind: 'meddelande', body: expect.stringMatching(/^Nytt meddelande från /), title: '#Förarlista' });
  });
});
