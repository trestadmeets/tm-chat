/**
 * Race hub, roller som går ut och wipe av kanaler.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { Secret, TOTP } from 'otpauth';
import type { RoleKey } from '@tm/shared';
import { activeRoles, call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';
import { TEST_ENV } from './env';

let ctx: Ctx;
let admin: Auth;
let recovery: string[] = [];
let n = 0;

beforeAll(async () => {
  ctx = await createCtx();
  admin = await sessionFor(ctx, await makeUser(ctx, 'raceadmin', { roles: ['administrator'] }));
  // Administratören har tvåstegsverifiering, som wipe kräver.
  const setup = await call(ctx, admin, 'POST', '/me/mfa/setup', {});
  const totp = new TOTP({ secret: Secret.fromBase32(setup.json().secret), digits: 6, period: 30 });
  recovery = (await call(ctx, admin, 'POST', '/me/mfa/enable', { code: totp.generate() })).json().recoveryCodes;
});
afterAll(async () => { await ctx?.close(); });

const person = async (roles: RoleKey[]) => {
  const id = await makeUser(ctx, `rp${++n}`, { roles, verified: true });
  return { id, auth: await sessionFor(ctx, id) };
};
/** Ändrar i databasen förbi reglerna, för att låtsas att tiden har gått. */
async function asSuperuser(fn: (tx: postgres.TransactionSql) => Promise<unknown>) {
  const url = new URL(TEST_ENV.adminUrl);
  url.pathname = new URL(ctx.deps.config.DATABASE_URL).pathname;
  const su = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await su.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await fn(tx);
  });
  await su.end();
}
const readable = async (a: Auth) => {
  const cats = (await call(ctx, a, 'GET', '/channels')).json().categories as { channels: { name: string; infoList: string | null; canRead: boolean }[] }[];
  return cats.flatMap((c) => c.channels).filter((c) => c.canRead);
};
const infoLists = async (a: Auth) => (await readable(a)).filter((c) => c.infoList).map((c) => c.infoList).sort();
type Release = { name: string; mapsUrl: string; address: string; publicAt?: string; isPublic?: boolean; author?: string };
const releases = async (a: Auth, list: string) => {
  const r = await call(ctx, a, 'GET', `/race/releases?list=${list}`);
  return r.statusCode === 200 ? (r.json().releases as Release[]) : r.statusCode;
};
const channelId = async (name: string) => (await ctx.sql<{ id: string }[]>`SELECT id FROM channels WHERE kind = 'kanal' AND name = ${name}`)[0]!.id;

describe('Race hub', () => {
  const GKN = { name: 'GKN', mapsUrl: 'https://maps.app.goo.gl/abc123XYZ', address: 'Flygfältsvägen 1, Trollhättan' };

  it('bara administratörer lägger in platser, och bara riktiga Google Maps-länkar godtas', async () => {
    const driver = await person(['forare']);
    expect((await call(ctx, driver.auth, 'POST', '/race/locations', GKN)).statusCode).toBe(403);
    expect((await call(ctx, driver.auth, 'GET', '/race/locations')).statusCode).toBe(403);
    for (const mapsUrl of ['javascript:alert(1)', 'http://maps.app.goo.gl/abc', 'https://evil.example/maps', 'https://www.google.com/search?q=x',
      'https://maps.google.com.evil.example/x', 'https://user:pw@maps.app.goo.gl/abc', 'data:text/html,hej']) {
      expect((await call(ctx, admin, 'POST', '/race/locations', { ...GKN, mapsUrl })).statusCode, mapsUrl).toBe(400);
    }
    for (const mapsUrl of ['https://www.google.com/maps/place/Trollh%C3%A4ttan', 'https://maps.google.se/?q=58.3,12.3', 'https://goo.gl/maps/abc']) {
      expect((await call(ctx, admin, 'POST', '/race/locations', { ...GKN, name: `Test ${mapsUrl.length}`, mapsUrl })).statusCode, mapsUrl).toBe(201);
    }
  });

  it('förarna får platsen direkt, publiken efter fördröjningen eller när admin släpper den', async () => {
    const driver = await person(['forare']);
    const evening = await person([]);
    const season = await person([]);
    const outsider = await person([]);
    expect((await call(ctx, admin, 'POST', `/admin/users/${evening.id}/roles`, { role: 'kvallslista' })).statusCode).toBe(201);
    expect((await call(ctx, admin, 'POST', `/admin/users/${season.id}/roles`, { role: 'sasongslista' })).statusCode).toBe(201);
    expect(await infoLists(evening.auth)).toEqual(['kvall']);
    expect(await infoLists(season.auth)).toEqual(['sasong']);
    expect(await infoLists(outsider.auth)).toEqual([]);
    // Rollerna ger bara infokanalen, inte sidorna för kvällar och säsonger.
    expect((await call(ctx, evening.auth, 'GET', '/lists/evenings')).statusCode).toBe(403);
    expect((await call(ctx, season.auth, 'GET', '/lists/seasons')).statusCode).toBe(403);

    const loc = (await call(ctx, admin, 'POST', '/race/locations', GKN)).json().id as string;
    expect((await call(ctx, driver.auth, 'POST', '/race/releases', { locationId: loc, delayMinutes: 0 })).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', '/race/releases', { locationId: loc, delayMinutes: 241 })).statusCode).toBe(400);
    const rel = await call(ctx, admin, 'POST', '/race/releases', { locationId: loc, delayMinutes: 10 });
    expect(rel.statusCode).toBe(201);

    const forDriver = await releases(driver.auth, 'forare');
    expect(Array.isArray(forDriver) && forDriver[0]).toMatchObject({ ...GKN, isPublic: false });
    expect(await releases(evening.auth, 'kvall')).toEqual([]);
    expect(await releases(season.auth, 'sasong')).toEqual([]);
    // Ingen läser en lista hen inte har tillgång till.
    expect(await releases(evening.auth, 'forare')).toBe(403);
    expect(await releases(evening.auth, 'sasong')).toBe(403);
    expect(await releases(outsider.auth, 'kvall')).toBe(403);

    // Släpp till publiken nu.
    expect((await call(ctx, driver.auth, 'POST', `/race/releases/${rel.json().id}/release-now`, {})).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', `/race/releases/${rel.json().id}/release-now`, {})).statusCode).toBe(200);
    const forEvening = await releases(evening.auth, 'kvall');
    expect(forEvening).toEqual([{ id: expect.any(String), ...GKN, releasedAt: expect.any(String) }]);
    expect(await releases(season.auth, 'sasong')).toHaveLength(1);

    // Samtidigt som förarna.
    const loc2 = (await call(ctx, admin, 'POST', '/race/locations', { ...GKN, name: 'Hamnen' })).json().id as string;
    await call(ctx, admin, 'POST', '/race/releases', { locationId: loc2, delayMinutes: 0 });
    expect((await releases(evening.auth, 'kvall') as Release[]).map((r) => r.name)).toEqual(['Hamnen', 'GKN']);

    // Ändras platsen efteråt påverkas inte det som redan gått ut.
    expect((await call(ctx, admin, 'PATCH', `/race/locations/${loc2}`, { ...GKN, name: 'Hamnen ny', address: 'Ny adress 2' })).statusCode).toBe(200);
    expect((await releases(evening.auth, 'kvall') as Release[])[0]).toMatchObject({ name: 'Hamnen', address: GKN.address });

    // En arkiverad plats kan inte släppas.
    await call(ctx, admin, 'POST', `/race/locations/${loc2}/archive`, {});
    expect((await call(ctx, admin, 'POST', '/race/releases', { locationId: loc2, delayMinutes: 0 })).statusCode).toBe(409);
  });

  it('platserna är krypterade i databasen och adressen hamnar aldrig i loggen', async () => {
    const secret = `Hemliga gatan ${Date.now()}`;
    const loc = (await call(ctx, admin, 'POST', '/race/locations', { ...GKN, address: secret })).json().id as string;
    await call(ctx, admin, 'POST', '/race/releases', { locationId: loc, delayMinutes: 5 });
    const dump = JSON.stringify(await ctx.sql`SELECT name_enc::text, maps_url_enc::text, address_enc::text FROM race_locations`)
      + JSON.stringify(await ctx.sql`SELECT name_enc::text, address_enc::text FROM race_releases`)
      + JSON.stringify(await ctx.sql`SELECT after::text FROM audit_log WHERE action LIKE 'race.%'`);
    for (const s of [secret, Buffer.from(secret).toString('hex'), 'abc123XYZ']) expect(dump).not.toContain(s);
    const [log] = await ctx.sql<{ after: Record<string, unknown> }[]>`SELECT after FROM audit_log WHERE action = 'race.slappt' ORDER BY id DESC LIMIT 1`;
    expect(log!.after).toMatchObject({ fordrojningMinuter: 5 });
  });

  it('ett utskick kan inte ändras, skjutas upp eller raderas', async () => {
    const loc = (await call(ctx, admin, 'POST', '/race/locations', { ...GKN, name: 'Låst' })).json().id as string;
    const id = (await call(ctx, admin, 'POST', '/race/releases', { locationId: loc, delayMinutes: 30 })).json().id as string;
    const attempt = (q: (tx: postgres.TransactionSql) => Promise<unknown>) => ctx.sql.begin(async (tx) => {
      await tx`SELECT set_config('tm.actor', ${admin.userId}, true)`;
      await q(tx);
    });
    await expect(attempt((tx) => tx`UPDATE race_releases SET public_at = public_at + interval '1 hour' WHERE id = ${id}`)).rejects.toThrow(/skjutas upp/);
    await expect(attempt((tx) => tx`UPDATE race_releases SET address_enc = name_enc WHERE id = ${id}`)).rejects.toThrow(/kan inte ändras/);
    await expect(attempt((tx) => tx`DELETE FROM race_releases WHERE id = ${id}`)).rejects.toThrow();
    // Utan avsändare går ingenting.
    await expect(ctx.sql`UPDATE race_releases SET public_at = now() WHERE id = ${id}`).rejects.toThrow(/avsändare/);
  });
});

describe('KVÄLLSLISTA går ut efter 24 timmar', () => {
  it('databasen sätter slutet, rollen slutar gälla direkt när tiden gått och tas bort med en loggpost', async () => {
    const buyer = await person([]);
    await call(ctx, admin, 'POST', `/admin/users/${buyer.id}/roles`, { role: 'kvallslista' });
    const [row] = await ctx.sql<{ id: number; hours: number }[]>`
      SELECT ur.id, extract(epoch FROM ur.expires_at - ur.granted_at) / 3600 AS hours
      FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ${buyer.id} AND r.key = 'kvallslista'`;
    expect(Number(row!.hours)).toBe(24);
    // Andra roller har inget slutdatum.
    const driver = await person(['forare', 'sasongslista']);
    expect((await ctx.sql`SELECT 1 FROM user_roles WHERE user_id = ${driver.id} AND expires_at IS NOT NULL`).length).toBe(0);

    // Ingen kan förlänga biljetten eller låtsas att den gått ut.
    await expect(ctx.sql`UPDATE user_roles SET expires_at = now() + interval '1 year' WHERE id = ${row!.id}`).rejects.toThrow(/kan inte ändras/);
    await expect(ctx.sql`UPDATE user_roles SET revoked_at = now(), revoke_reason = 'utgangen' WHERE id = ${row!.id}`).rejects.toThrow(/inte gått ut/);
    expect(await infoLists(buyer.auth)).toEqual(['kvall']);

    // Tiden går.
    await asSuperuser((tx) => tx`UPDATE user_roles SET granted_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE id = ${row!.id}`);
    expect(await infoLists(buyer.auth)).toEqual([]); // gäller direkt, före jobbet
    await ctx.app.jobs.expireRoles();
    expect(await activeRoles(ctx, buyer.id)).toEqual(['bas']);
    const [log] = await ctx.sql<{ actorId: string | null; after: Record<string, unknown> }[]>`
      SELECT actor_id, after FROM audit_log WHERE action = 'roll.aterkallad' AND target_user_id = ${buyer.id}`;
    expect(log).toMatchObject({ actorId: null, after: { aktiv: false, orsak: 'utgangen' } });

    // Ny kvällsbiljett nästa gång.
    expect((await call(ctx, admin, 'POST', `/admin/users/${buyer.id}/roles`, { role: 'kvallslista' })).statusCode).toBe(201);
    expect(await infoLists(buyer.auth)).toEqual(['kvall']);
  });

  it('en utgången roll som jobbet inte hunnit ta bort står inte i vägen för en ny', async () => {
    const buyer = await person(['kvallslista']);
    await asSuperuser((tx) => tx`UPDATE user_roles SET granted_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'
                                 WHERE user_id = ${buyer.id} AND expires_at IS NOT NULL`);
    expect((await call(ctx, admin, 'POST', `/admin/users/${buyer.id}/roles`, { role: 'kvallslista' })).statusCode).toBe(201);
    expect(await activeRoles(ctx, buyer.id)).toEqual(['bas', 'kvallslista']);
  });
});

describe('Wipe', () => {
  const code = () => recovery.shift()!;

  it('visar vad en wipe gör, och bara administratörer kommer åt den', async () => {
    const mod = await person(['moderator']);
    expect((await call(ctx, mod.auth, 'GET', '/admin/channels')).statusCode).toBe(403);
    expect((await call(ctx, mod.auth, 'POST', `/admin/channels/${await channelId('Kvällslista')}/wipe`, { confirm: 'Kvällslista', code: '123456' })).statusCode).toBe(403);
    const list = (await call(ctx, admin, 'GET', '/admin/channels')).json().channels as { name: string; wipe: { kind: string; roles: { key: string }[] } }[];
    expect(list.find((c) => c.name === 'Förarlista')!.wipe).toMatchObject({ kind: 'roller', roles: [{ key: 'forare' }] });
    expect(list.find((c) => c.name === 'Moderatorchatt')!.wipe.roles.map((r) => r.key)).toEqual(['moderator']);
    expect(list.find((c) => c.name === 'Bilbyggen')!.wipe).toEqual({ kind: 'stang', roles: [] });
  });

  it('kräver kanalens namn, en giltig kod och att administratören har tvåstegsverifiering', async () => {
    const id = await channelId('Kvällslista');
    expect((await call(ctx, admin, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'kvällslista', code: code() })).json().error).toBe('fel_bekraftelse');
    expect((await call(ctx, admin, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Kvällslista', code: '000000' })).json().error).toBe('fel_kod');
    const noMfa = await sessionFor(ctx, await makeUser(ctx, 'utanmfa', { roles: ['administrator'] }));
    expect((await call(ctx, noMfa, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Kvällslista', code: '123456' })).json().error).toBe('mfa_kravs');
  });

  it('tar bort rollen från alla utom administratörer, och loggar varje borttagning', async () => {
    const buyers = [await person(['kvallslista']), await person(['kvallslista', 'forare'])];
    const otherAdmin = await person(['administrator', 'kvallslista']);
    const id = await channelId('Kvällslista');
    const r = await call(ctx, admin, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Kvällslista', code: code() });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ closed: false, roles: ['kvallslista'] });
    expect(await activeRoles(ctx, buyers[0]!.id)).toEqual(['bas']);
    expect(await activeRoles(ctx, buyers[1]!.id)).toEqual(['bas', 'forare']); // andra roller rörs inte
    expect(await activeRoles(ctx, otherAdmin.id)).toEqual(['administrator', 'bas', 'kvallslista']);
    expect(await infoLists(buyers[0]!.auth)).toEqual([]);
    const logs = await ctx.sql`SELECT 1 FROM audit_log WHERE action = 'roll.aterkallad' AND actor_id = ${admin.userId} AND target_user_id IN ${ctx.sql(buyers.map((b) => b.id))}`;
    expect(logs.length).toBe(2);
    const [wipe] = await ctx.sql<{ after: Record<string, unknown> }[]>`SELECT after FROM audit_log WHERE action = 'kanal.wipe' ORDER BY id DESC LIMIT 1`;
    expect(wipe!.after).toMatchObject({ kanal: 'Kvällslista', stangd: false });
  });

  it('en kanal för alla verifierade stängs i stället, och kan öppnas igen', async () => {
    const member = await person([]);
    const id = await channelId('Bilbyggen');
    expect((await readable(member.auth)).map((c) => c.name)).toContain('Bilbyggen');
    const r = await call(ctx, admin, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Bilbyggen', code: code() });
    expect(r.json()).toMatchObject({ closed: true, roles: [] });
    expect(await activeRoles(ctx, member.id)).toEqual(['bas']);
    expect((await readable(member.auth)).map((c) => c.name)).not.toContain('Bilbyggen');
    expect((await readable(admin)).map((c) => c.name)).toContain('Bilbyggen');
    expect((await readable(member.auth)).map((c) => c.name)).toContain('Fordonsfrågor'); // bara den kanalen stängs

    expect((await call(ctx, admin, 'POST', `/admin/channels/${id}/reopen`, {})).statusCode).toBe(200);
    expect((await readable(member.auth)).map((c) => c.name)).toContain('Bilbyggen');
  });
});
