/**
 * Race hub, roller som går ut och wipe av kanaler.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { Secret, TOTP } from 'otpauth';
import { createHash } from 'node:crypto';
import { guardHashInput, messageCandidates, type RoleKey } from '@tm/shared';
import { activeRoles, call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';
import { TEST_ENV } from './env';

let ctx: Ctx;
let admin: Auth;
let superadmin: Auth;
let recovery: string[] = [];
let n = 0;

beforeAll(async () => {
  ctx = await createCtx();
  admin = await sessionFor(ctx, await makeUser(ctx, 'raceadmin', { roles: ['administrator'] }));
  superadmin = await sessionFor(ctx, ctx.superadminId);
  // Superadmin har tvåstegsverifiering, som wipe kräver.
  const setup = await call(ctx, superadmin, 'POST', '/me/mfa/setup', {});
  const totp = new TOTP({ secret: Secret.fromBase32(setup.json().secret), digits: 6, period: 30 });
  recovery = (await call(ctx, superadmin, 'POST', '/me/mfa/enable', { code: totp.generate() })).json().recoveryCodes;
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
type View = { current: Release | null; upcoming: { publicAt: string } | null };
const view = async (a: Auth, list: string) => {
  const r = await call(ctx, a, 'GET', `/race/releases?list=${list}`);
  return r.statusCode === 200 ? (r.json() as View) : r.statusCode;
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

    const forDriver = await view(driver.auth, 'forare') as View;
    expect(forDriver.current).toMatchObject({ ...GKN, isPublic: false });
    // Publiken ser bara att en plats är på väg och när – inte var.
    const pending = await view(evening.auth, 'kvall') as View;
    expect(pending.current).toBeNull();
    expect(Object.keys(pending.upcoming!)).toEqual(['publicAt']);
    expect(Math.round((new Date(pending.upcoming!.publicAt).getTime() - Date.now()) / 60000)).toBe(10);
    expect(JSON.stringify(pending)).not.toContain(GKN.address);
    expect((await view(season.auth, 'sasong') as View).upcoming).not.toBeNull();
    // Ingen läser en lista hen inte har tillgång till.
    expect(await view(evening.auth, 'forare')).toBe(403);
    expect(await view(evening.auth, 'sasong')).toBe(403);
    expect(await view(outsider.auth, 'kvall')).toBe(403);

    // Släpp till publiken nu.
    expect((await call(ctx, driver.auth, 'POST', `/race/releases/${rel.json().id}/release-now`, {})).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', `/race/releases/${rel.json().id}/release-now`, {})).statusCode).toBe(200);
    expect(await view(evening.auth, 'kvall')).toEqual({ current: { id: expect.any(String), ...GKN, releasedAt: expect.any(String) }, upcoming: null });
    expect((await view(season.auth, 'sasong') as View).current).toMatchObject(GKN);

    // En ny plats ersätter den förra. Medan publiken väntar ser de inte den gamla platsen, som inte gäller längre.
    const loc2 = (await call(ctx, admin, 'POST', '/race/locations', { ...GKN, name: 'Hamnen', address: 'Hamngatan 4' })).json().id as string;
    await call(ctx, admin, 'POST', '/race/releases', { locationId: loc2, delayMinutes: 5 });
    expect((await view(driver.auth, 'forare') as View).current).toMatchObject({ name: 'Hamnen' });
    const waiting = await view(evening.auth, 'kvall') as View;
    expect(waiting.current).toBeNull();
    expect(waiting.upcoming).not.toBeNull();
    // Samtidigt som förarna.
    const loc3 = (await call(ctx, admin, 'POST', '/race/locations', { ...GKN, name: 'Industriområdet', address: 'Verkstadsgatan 9' })).json().id as string;
    await call(ctx, admin, 'POST', '/race/releases', { locationId: loc3, delayMinutes: 0 });
    expect(await view(evening.auth, 'kvall')).toMatchObject({ current: { name: 'Industriområdet' }, upcoming: null });
    const hist = (await call(ctx, admin, 'GET', '/race/history')).json().releases as { name: string; superseded: boolean }[];
    expect(hist.slice(0, 3).map((h) => [h.name, h.superseded])).toEqual([['Industriområdet', false], ['Hamnen', true], ['GKN', true]]);

    // Ändras platsen efteråt påverkas inte det som redan gått ut.
    expect((await call(ctx, admin, 'PATCH', `/race/locations/${loc3}`, { ...GKN, name: 'Ändrad', address: 'Ny adress 2' })).statusCode).toBe(200);
    expect((await view(evening.auth, 'kvall') as View).current).toMatchObject({ name: 'Industriområdet', address: 'Verkstadsgatan 9' });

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

describe('Plats för enbart förare', () => {
  it('förarna får den, publiken ser den aldrig (inte ens att den finns), och valet kan inte ändras', async () => {
    const driver = await person(['forare']);
    const evening = await person(['kvallslista']);
    const mk = async (name: string) => (await call(ctx, admin, 'POST', '/race/locations', { name, mapsUrl: `https://maps.app.goo.gl/${name}`, address: `${name}vägen 2, Göteborg` })).json().id as string;
    const pub = await mk('Hamnplanen');
    const secret = await mk('Lagret');
    expect((await call(ctx, admin, 'POST', '/race/releases', { locationId: pub, delayMinutes: 0 })).statusCode).toBe(201);
    expect(await view(evening.auth, 'kvall')).toMatchObject({ current: { name: 'Hamnplanen' } });

    // Förare kan inte släppa, och en tävlings plats kan inte vara för bara förare.
    expect((await call(ctx, driver.auth, 'POST', '/race/releases', { locationId: secret, delayMinutes: 0, driversOnly: true })).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', '/race/releases', { locationId: secret, delayMinutes: 0, driversOnly: true, competitionId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(400);
    const r = await call(ctx, admin, 'POST', '/race/releases', { locationId: secret, delayMinutes: 10, driversOnly: true });
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id as string;

    expect(await view(driver.auth, 'forare')).toMatchObject({ current: { name: 'Lagret' } });
    // Publiken ser fortfarande den förra platsen och ingen nedräkning.
    const ev = await view(evening.auth, 'kvall') as View;
    expect(ev.current?.name).toBe('Hamnplanen');
    expect(ev.upcoming).toBeNull();
    expect(JSON.stringify(ev)).not.toContain('Lagret');
    expect((await view(admin, 'forare') as View & { current: { driversOnly?: boolean } }).current).toMatchObject({ name: 'Lagret', driversOnly: true, isPublic: false });
    // Kan inte släppas till publiken i efterhand, varken via API:t eller i databasen.
    expect((await call(ctx, admin, 'POST', `/race/releases/${id}/release-now`, {})).statusCode).toBe(409);
    await expect(ctx.sql`UPDATE race_releases SET drivers_only = false WHERE id = ${id}`).rejects.toThrow();
    const [log] = await ctx.sql<{ after: Record<string, unknown> }[]>`SELECT after FROM audit_log WHERE action = 'race.slappt' AND after->>'utskick' = ${id}`;
    expect(log!.after).toMatchObject({ baraForare: true });
  });
});

describe('Infokanalerna', () => {
  it('administratörer kan skriva i alla tre, moderatorer ser dem inte men modererar de allmänna kanalerna', async () => {
    const info = async (a: Auth) => (await readable(a)).filter((c) => c.infoList);
    const cats = async (a: Auth) => ((await call(ctx, a, 'GET', '/channels')).json().categories as { channels: { name: string; infoList: string | null; canWrite: boolean; canModerate: boolean }[] }[]).flatMap((c) => c.channels);
    expect((await cats(admin)).filter((c) => c.infoList).map((c) => [c.infoList, c.canWrite])).toEqual(
      expect.arrayContaining([['forare', true], ['kvall', true], ['sasong', true]]));
    const mod = await person(['moderator']);
    expect(await info(mod.auth)).toEqual([]);
    const modChannels = await cats(mod.auth);
    expect(modChannels.map((c) => c.name)).not.toEqual(expect.arrayContaining(['Intern information']));
    expect(modChannels.find((c) => c.name === 'Bilbyggen')).toMatchObject({ canModerate: true });
    // Publiken och förarna läser men skriver inte.
    const driver = await person(['forare', 'kvallslista', 'sasongslista']);
    expect((await cats(driver.auth)).filter((c) => c.infoList).every((c) => !c.canWrite)).toBe(true);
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

  it('bara superadmin kan wipea – inte administratörer eller moderatorer', async () => {
    const mod = await person(['moderator']);
    const id = await channelId('Kvällslista');
    for (const a of [mod.auth, admin]) {
      expect((await call(ctx, a, 'GET', '/admin/channels')).statusCode).toBe(403);
      expect((await call(ctx, a, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Kvällslista', code: '123456' })).statusCode).toBe(403);
      expect((await call(ctx, a, 'POST', `/admin/channels/${id}/reopen`, {})).statusCode).toBe(403);
    }
    // Inte heller som individuellt undantag.
    const other = await person(['administrator']);
    expect((await call(ctx, superadmin, 'POST', `/admin/users/${other.id}/overrides`, { permission: 'channel.wipe', effect: 'allow' })).statusCode).toBe(201);
    expect((await call(ctx, other.auth, 'GET', '/admin/channels')).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', `/admin/users/${mod.id}/overrides`, { permission: 'channel.wipe', effect: 'allow' })).statusCode).toBe(403);
  });

  it('visar vad en wipe gör', async () => {
    const list = (await call(ctx, superadmin, 'GET', '/admin/channels')).json().channels as { name: string; wipe: { kind: string; roles: { key: string }[] } }[];
    expect(list.find((c) => c.name === 'Förarlista')!.wipe).toMatchObject({ kind: 'roller', roles: [{ key: 'forare' }] });
    expect(list.find((c) => c.name === 'Moderatorchatt')!.wipe.roles.map((r) => r.key)).toEqual(['moderator']);
    expect(list.find((c) => c.name === 'Bilbyggen')!.wipe).toEqual({ kind: 'stang', roles: [] });
  });

  it('kräver kanalens namn, en giltig kod och att administratören har tvåstegsverifiering', async () => {
    const id = await channelId('Kvällslista');
    expect((await call(ctx, superadmin, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'kvällslista', code: code() })).json().error).toBe('fel_bekraftelse');
    expect((await call(ctx, superadmin, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Kvällslista', code: '000000' })).json().error).toBe('fel_kod');
    const noMfa = await sessionFor(ctx, await makeUser(ctx, 'utanmfa', { roles: ['superadmin'] }));
    expect((await call(ctx, noMfa, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Kvällslista', code: '123456' })).json().error).toBe('mfa_kravs');
  });

  it('tar bort rollen från alla utom administratörer (även vanliga administratörer behåller sina roller), och loggar varje borttagning', async () => {
    const buyers = [await person(['kvallslista']), await person(['kvallslista', 'forare'])];
    const otherAdmin = await person(['administrator', 'kvallslista']);
    const id = await channelId('Kvällslista');
    const r = await call(ctx, superadmin, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Kvällslista', code: code() });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ closed: false, roles: ['kvallslista'] });
    expect(await activeRoles(ctx, buyers[0]!.id)).toEqual(['bas']);
    expect(await activeRoles(ctx, buyers[1]!.id)).toEqual(['bas', 'forare']); // andra roller rörs inte
    expect(await activeRoles(ctx, otherAdmin.id)).toEqual(['administrator', 'bas', 'kvallslista']);
    expect(await infoLists(buyers[0]!.auth)).toEqual([]);
    const logs = await ctx.sql`SELECT 1 FROM audit_log WHERE action = 'roll.aterkallad' AND actor_id = ${superadmin.userId} AND target_user_id IN ${ctx.sql(buyers.map((b) => b.id))}`;
    expect(logs.length).toBe(2);
    const [wipe] = await ctx.sql<{ after: Record<string, unknown> }[]>`SELECT after FROM audit_log WHERE action = 'kanal.wipe' ORDER BY id DESC LIMIT 1`;
    expect(wipe!.after).toMatchObject({ kanal: 'Kvällslista', stangd: false });
  });

  it('en kanal för alla verifierade stängs i stället, och kan öppnas igen', async () => {
    const member = await person([]);
    const id = await channelId('Bilbyggen');
    expect((await readable(member.auth)).map((c) => c.name)).toContain('Bilbyggen');
    const r = await call(ctx, superadmin, 'POST', `/admin/channels/${id}/wipe`, { confirm: 'Bilbyggen', code: code() });
    expect(r.json()).toMatchObject({ closed: true, roles: [] });
    expect(await activeRoles(ctx, member.id)).toEqual(['bas']);
    expect((await readable(member.auth)).map((c) => c.name)).not.toContain('Bilbyggen');
    expect((await readable(superadmin)).map((c) => c.name)).toContain('Bilbyggen');
    expect((await readable(member.auth)).map((c) => c.name)).toContain('Fordonsfrågor'); // bara den kanalen stängs

    expect((await call(ctx, superadmin, 'POST', `/admin/channels/${id}/reopen`, {})).statusCode).toBe(200);
    expect((await readable(member.auth)).map((c) => c.name)).toContain('Bilbyggen');
  });
});

describe('Platsutskick från en tävling', () => {
  const PLACE = { name: 'Bryggan', mapsUrl: 'https://maps.app.goo.gl/tavling999', address: 'Hamngatan 7, Uddevalla' };
  type V = View | number;
  const compView = async (a: Auth, id: string): Promise<V> => {
    const r = await call(ctx, a, 'GET', `/race/releases?competition=${id}`);
    return r.statusCode === 200 ? (r.json() as View) : r.statusCode;
  };

  it('visas i tävlingens kanal för betalda direkt, och för publiken (även i Kvällslista och Säsongslista) bara om eventet har kryssat i den', async () => {
    const loc = (await call(ctx, admin, 'POST', '/race/locations', PLACE)).json().id as string;
    const comp = (await call(ctx, admin, 'POST', '/competitions', { name: 'Platstävling', buyIn: 100, serviceFeePercent: 0 })).json().id as string;
    const paid = await person(['forare']);
    const entry = (await call(ctx, paid.auth, 'POST', `/competitions/${comp}/entries`, { carMake: 'Volvo', carModel: '740', regPlate: 'AAA111' })).json().entry.id;
    expect((await call(ctx, admin, 'POST', `/competitions/entries/${entry}/decision`, { decision: 'godkann' })).statusCode).toBe(200);
    const otherDriver = await person(['forare']);
    const publik = await person(['kvallslista']);

    // Förare kan inte släppa platser.
    expect((await call(ctx, paid.auth, 'POST', '/race/releases', { locationId: loc, delayMinutes: 0, competitionId: comp })).statusCode).toBe(403);
    const r = await call(ctx, admin, 'POST', '/race/releases', { locationId: loc, delayMinutes: 10, competitionId: comp });
    expect(r.statusCode, r.body).toBe(201);

    expect(await compView(paid.auth, comp)).toMatchObject({ current: { name: 'Bryggan', address: PLACE.address } });
    expect(await compView(admin, comp)).toMatchObject({ current: { name: 'Bryggan' } });
    // De som inte ser kanalen får inget.
    expect(await compView(otherDriver.auth, comp)).toBe(403);
    expect(await compView(publik.auth, comp)).toBe(403);
    // Inte heller i Förarlista, Kvällslista eller Säsongslista.
    for (const list of ['forare', 'kvall', 'sasong']) {
      const v = await view(admin, list) as View;
      expect(v.current?.name, list).not.toBe('Bryggan');
    }
    const hub = (await call(ctx, admin, 'GET', '/race/history')).json().releases as Release[];
    expect(hub.some((x) => x.name === 'Bryggan')).toBe(false);
    const hist = (await call(ctx, admin, 'GET', `/race/history?competition=${comp}`)).json().releases as Release[];
    expect(hist.map((x) => x.name)).toEqual(['Bryggan']);

    // Eventet kryssar i publiken: publiken får platsen efter fördröjningen, i tävlingskanalen och i
    // Kvällslista och Säsongslista. Förarna får den aldrig, inte heller i Förarlista.
    expect((await call(ctx, admin, 'PATCH', `/competitions/${comp}`, { infoToPublic: true })).statusCode).toBe(200);
    expect(await compView(otherDriver.auth, comp)).toBe(403);
    const waiting = await compView(publik.auth, comp) as View;
    expect(waiting.current).toBeNull();
    expect(waiting.upcoming).not.toBeNull();
    expect(JSON.stringify(waiting)).not.toContain('Bryggan');
    const waitingList = await view(publik.auth, 'kvall') as View;
    expect(JSON.stringify(waitingList)).not.toContain('Bryggan');
    expect(waitingList.upcoming).not.toBeNull();
    const id = r.json().id as string;
    expect((await call(ctx, admin, 'POST', `/race/releases/${id}/release-now`, {})).statusCode).toBe(200);
    expect(await compView(publik.auth, comp)).toMatchObject({ current: { name: 'Bryggan' } });
    expect(await view(publik.auth, 'kvall')).toMatchObject({ current: { name: 'Bryggan' } });
    const season = await person(['sasongslista']);
    expect(await view(season.auth, 'sasong')).toMatchObject({ current: { name: 'Bryggan' } });
    expect((await view(admin, 'forare') as View).current?.name).not.toBe('Bryggan');
    expect((await view(otherDriver.auth, 'forare') as View).current?.name).not.toBe('Bryggan');

    // Ett utskick kan inte flyttas mellan tävlingar eller till race hubben.
    await expect(ctx.sql`UPDATE race_releases SET competition_id = NULL WHERE id = ${id}`).rejects.toThrow(/tävling/);
  });

  it('läckskyddet skyddar alla platser för alla utom administratörerna, utan att skicka namnen, och ett stoppat försök loggas utan texten', async () => {
    type Guard = { exempt: boolean; salt: string; hashes: string[] };
    const guard = async (a: Auth) => (await call(ctx, a, 'GET', '/race/guard')).json() as Guard;
    const stops = (g: Guard, text: string) => {
      const set = new Set(g.hashes);
      return messageCandidates(text).some((c) => set.has(createHash('sha256').update(guardHashInput(g.salt, c)).digest('hex')));
    };
    // Även den som inte ser någon plats skyddas, och mot alla platser i registret: annars skulle
    // ett stoppat meddelande avslöja vilken plats som gäller.
    const outsider = await person([]);
    const g = await guard(outsider.auth);
    expect(g.exempt).toBe(false);
    expect(JSON.stringify(g)).not.toMatch(/Bryggan|GKN|Flygfält/i);
    for (const text of ['Vi kör på GKN ikväll', 'gkn?', 'G K N', 'g.k.n!', 'Ses vid bryggan', 'Flygfältsvägen 1 kl 22', 'flygfältsvägen1', 'https://maps.app.goo.gl/abc123XYZ']) {
      expect(stops(g, text), text).toBe(true);
    }
    for (const text of ['Hej, vem kör ikväll?', 'Min bil är en GT', 'vägen hem var lång']) expect(stops(g, text), text).toBe(false);
    // Saltet är nytt varje gång, så hasharna kan inte jämföras mellan gånger.
    const g2 = await guard(outsider.auth);
    expect(g2.salt).not.toBe(g.salt);
    expect(g2.hashes.filter((h) => g.hashes.includes(h))).toEqual([]);
    // En arkiverad plats som inte släppts på länge skyddas inte längre.
    const locId = (await call(ctx, admin, 'POST', '/race/locations', { name: 'Gamla Kajen', mapsUrl: 'https://maps.app.goo.gl/kajen', address: 'Kajgatan 3, Göteborg' })).json().id as string;
    expect(stops(await guard(outsider.auth), 'gamla kajen')).toBe(true);
    expect((await call(ctx, admin, 'POST', `/race/locations/${locId}/archive`, {})).statusCode).toBe(200);
    expect(stops(await guard(outsider.auth), 'gamla kajen')).toBe(false);
    // Administratörer är undantagna: de måste kunna dela platser för hand.
    expect(await guard(admin)).toEqual({ exempt: true, salt: '', hashes: [] });

    const cid = await channelId('Fordonsfrågor');
    const r = await call(ctx, outsider.auth, 'POST', '/race/leak-attempt', { kind: 'kartlank', where: 'kanal', channelId: cid });
    expect(r.statusCode).toBe(200);
    // Ingen text kan skickas med.
    expect((await call(ctx, outsider.auth, 'POST', '/race/leak-attempt', { kind: 'plats', where: 'dm', text: 'Hamngatan 7' })).statusCode).toBe(400);
    const [log] = await ctx.sql<{ after: { typ: string; var: string }; targetId: string }[]>`
      SELECT after, target_id FROM audit_log WHERE action = 'plats.lackforsok' AND actor_id = ${outsider.id}`;
    expect(log).toMatchObject({ after: { typ: 'kartlank', var: 'kanal' }, targetId: cid });
    // Overifierade kan inte anropa det.
    const unverified = await sessionFor(ctx, await makeUser(ctx, `ov${++n}`));
    expect((await call(ctx, unverified, 'POST', '/race/leak-attempt', { kind: 'plats', where: 'dm' })).statusCode).toBe(403);
  });
});

describe('POLIS-larm', () => {
  type Target = { id: string; name: string; matrixRoomId: string; kind: string };
  const targets = async (a: Auth) => {
    const r = await call(ctx, a, 'GET', '/alerts/police');
    return r.statusCode === 200 ? (r.json().channels as Target[]) : r.statusCode;
  };

  it('går till listorna och de tävlingskanaler som finns, skapar inga kanaler och loggas', async () => {
    const live = (await call(ctx, admin, 'POST', '/competitions', { name: 'Larmtävling', buyIn: 100, serviceFeePercent: 0 })).json().id as string;
    const done = (await call(ctx, admin, 'POST', '/competitions', { name: 'Gammal tävling', buyIn: 100, serviceFeePercent: 0 })).json().id as string;
    await asSuperuser((tx) => tx`UPDATE competitions SET status = 'avslutad' WHERE id = ${done}`);
    await ctx.sql`UPDATE channels SET matrix_room_id = '!rum' || id::text || ':test' WHERE matrix_room_id IS NULL`;

    const before = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM channels`)[0]!.n;
    const list = await targets(admin) as Target[];
    const names = list.map((c) => c.name);
    const openLists = await ctx.sql<{ name: string }[]>`SELECT name FROM channels WHERE info_list IS NOT NULL AND closed_at IS NULL`;
    for (const l of openLists) expect(names).toContain(l.name);
    expect(names).toContain('Larmtävling');
    expect(names).not.toContain('Gammal tävling');
    expect(names).not.toContain('Fordonsfrågor');
    // En stängd kanal (efter wipe) får inget larm.
    const closed = await ctx.sql<{ name: string }[]>`SELECT name FROM channels WHERE closed_at IS NOT NULL`;
    for (const c of closed) expect(names).not.toContain(c.name);

    const r = await call(ctx, admin, 'POST', '/alerts/police', {});
    expect(r.statusCode).toBe(200);
    expect((r.json().channels as Target[]).map((c) => c.name)).toEqual(names);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM channels`)[0]!.n).toBe(before);
    const [log] = await ctx.sql<{ after: { kanaler: string[] } }[]>`
      SELECT after FROM audit_log WHERE action = 'larm.polis' AND actor_id = ${admin.userId} ORDER BY id DESC LIMIT 1`;
    expect(log!.after.kanaler).toEqual(names);
    expect(live).toBeTruthy();
  });

  it('bara administratörer och superadmin kan larma', async () => {
    for (const roles of [['forare'], ['moderator'], ['kvallslista'], []] as RoleKey[][]) {
      const p = await person(roles);
      expect(await targets(p.auth), roles.join()).toBe(403);
      expect((await call(ctx, p.auth, 'POST', '/alerts/police', {})).statusCode, roles.join()).toBe(403);
    }
    expect(Array.isArray(await targets(superadmin))).toBe(true);
  });
});

describe('IP-adresser', () => {
  it('sparas bara krypterade, och bara superadmin ser nätet i revisionsloggen', async () => {
    const p = await person([]);
    expect((await call(ctx, admin, 'POST', `/admin/users/${p.id}/roles`, { role: 'kvallslista' })).statusCode).toBe(201);
    const rows = await ctx.sql<{ ipPrefix: string | null; ipEnc: Buffer | null }[]>`
      SELECT ip_prefix::text, ip_enc FROM audit_log WHERE target_user_id = ${p.id} AND actor_id = ${admin.userId}`;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.ipPrefix).toBeNull();
      expect(r.ipEnc).not.toBeNull();
      expect(r.ipEnc!.toString('latin1')).not.toContain('127.0.0');
      expect(ctx.deps.cipher.decrypt(r.ipEnc!)).toBe('127.0.0.0/24');
    }
    // Sessioner, inloggningsförsök och säkerhetsloggen har ingen klartext.
    for (const t of ['sessions', 'login_attempts', 'audit_log', 'security_log']) {
      const [c] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM ${ctx.sql(t)} WHERE ip_prefix IS NOT NULL`;
      expect(c!.n, t).toBe(0);
    }

    const audit = async (a: Auth) => ((await call(ctx, a, 'GET', `/admin/audit?targetUserId=${p.id}`)).json().entries as { ipPrefix: string | null; actorId: string }[]);
    const mine = (await audit(superadmin)).filter((e) => e.actorId === admin.userId);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((e) => e.ipPrefix === '127.0.0.0/24')).toBe(true);
    expect((await audit(admin)).every((e) => e.ipPrefix === null)).toBe(true);
    expect(JSON.stringify(await audit(admin))).not.toContain('ipEnc');
  });

  it('äldre klartext krypteras en gång, annars kan loggen fortfarande inte ändras', async () => {
    const { sealLegacyIps } = await import('../src/services/ip');
    let id = '';
    // En post som den såg ut före krypteringen. Hashkedjan räknas som vanligt.
    const url = new URL(TEST_ENV.adminUrl);
    url.pathname = new URL(ctx.deps.config.DATABASE_URL).pathname;
    const su = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await su.begin(async (tx) => {
      await tx`ALTER TABLE audit_log DISABLE TRIGGER audit_log_ip`;
      const [r] = await tx<{ id: string }[]>`
        INSERT INTO audit_log (actor_id, action, ip_prefix) VALUES (NULL, 'test.gammal', '10.1.2.0/24') RETURNING id::text`;
      id = r!.id;
      await tx`ALTER TABLE audit_log ENABLE TRIGGER audit_log_ip`;
    });
    await su.end();
    expect(await sealLegacyIps(ctx.sql, ctx.deps.cipher)).toBeGreaterThanOrEqual(1);
    const [row] = await ctx.sql<{ ipPrefix: string | null; ipEnc: Buffer; action: string }[]>`
      SELECT ip_prefix::text, ip_enc, action FROM audit_log WHERE id = ${id}::bigint`;
    expect(row!.ipPrefix).toBeNull();
    expect(ctx.deps.cipher.decrypt(row!.ipEnc)).toBe('10.1.2.0/24');
    expect(row!.action).toBe('test.gammal');
    // Inte en gång till, och inget annat får ändras.
    await expect(ctx.sql`SELECT log_seal_ip('audit_log', ${id}::bigint, '\\x01'::bytea)`).resolves.toBeDefined();
    expect(ctx.deps.cipher.decrypt((await ctx.sql<{ ipEnc: Buffer }[]>`SELECT ip_enc FROM audit_log WHERE id = ${id}::bigint`)[0]!.ipEnc)).toBe('10.1.2.0/24');
    await expect(ctx.sql`UPDATE audit_log SET action = 'x' WHERE id = ${id}::bigint`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM audit_log WHERE id = ${id}::bigint`).rejects.toThrow();
    // Hashkedjan är hel.
    expect((await ctx.sql<{ b: string | null }[]>`SELECT audit_verify_chain()::text AS b`)[0]!.b).toBeNull();
  });
});
