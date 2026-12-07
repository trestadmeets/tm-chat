/**
 * Fas 4: Kvällslistan, säsongslistan och förarregistret.
 * Varje roll × varje listoperation, att ingen kan lägga till, ändra eller ta bort sig själv,
 * och att känsliga fält är krypterade i databasen och bara visas för den som har behörighet.
 */
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_ENV } from './env';
import type { RoleKey } from '@tm/shared';
import { call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';

let ctx: Ctx;
let admin: Auth;
let eveningId: string;
let seasonId: string;
let driverId: string;
let n = 0;

beforeAll(async () => {
  ctx = await createCtx();
  admin = await sessionFor(ctx, await makeUser(ctx, 'listadmin', { roles: ['administrator'] }));
  driverId = await makeUser(ctx, 'listforare', { roles: ['forare'] });
  eveningId = (await call(ctx, admin, 'POST', '/lists/evenings', { date: '2027-03-12', title: 'Torsdagskväll', internalNote: 'Hemlig samlingsplats' })).json().id;
  seasonId = (await call(ctx, admin, 'POST', '/lists/seasons', { name: 'Säsong 2027', startsOn: '2027-04-01', endsOn: '2027-09-30' })).json().id;
  const r = await call(ctx, admin, 'POST', '/lists/drivers', { userId: driverId, vehicle: 'Volvo', vehicleModel: '242', regNumber: 'abc 123', contact: '070-123 45 67' });
  expect(r.statusCode, r.body).toBe(201);
});
afterAll(() => ctx?.close());

async function person(roles: RoleKey[], verified = true) {
  const id = await makeUser(ctx, `lp${++n}`, roles.length ? { roles } : { verified });
  return { id, auth: await sessionFor(ctx, id) };
}
const target = () => makeUser(ctx, `mal${++n}`, { roles: ['forare'] });

/** Specifikationen: vilken roll som får göra vad. */
const CASES: { label: string; roles: RoleKey[]; verified?: boolean; evening: boolean; season: boolean; drivers: boolean; manage: boolean; sensitive: boolean }[] = [
  { label: 'overifierad', roles: [], verified: false, evening: false, season: false, drivers: false, manage: false, sensitive: false },
  { label: 'BAS', roles: [], evening: false, season: false, drivers: false, manage: false, sensitive: false },
  { label: 'FÖRARE', roles: ['forare'], evening: false, season: false, drivers: true, manage: false, sensitive: false },
  { label: 'KVÄLLSLISTA', roles: ['kvallslista'], evening: true, season: false, drivers: false, manage: false, sensitive: false },
  { label: 'SÄSONGSLISTA', roles: ['sasongslista'], evening: false, season: true, drivers: false, manage: false, sensitive: false },
  { label: 'MODERATOR', roles: ['moderator'], evening: false, season: false, drivers: false, manage: false, sensitive: false },
  { label: 'ADMINISTRATÖR', roles: ['administrator'], evening: true, season: true, drivers: true, manage: true, sensitive: true },
  { label: 'SUPERADMIN', roles: ['superadmin'], evening: true, season: true, drivers: true, manage: true, sensitive: true },
];
const ok = (allowed: boolean, created = false) => (allowed ? (created ? 201 : 200) : 403);

describe('Listor: roll × operation', () => {
  for (const c of CASES) {
    it(`${c.label}`, async () => {
      const p = await person(c.roles, c.verified ?? true);
      const a = p.auth;
      // Läsa
      expect((await call(ctx, a, 'GET', '/lists/evenings')).statusCode).toBe(ok(c.evening));
      expect((await call(ctx, a, 'GET', `/lists/evenings/${eveningId}`)).statusCode).toBe(ok(c.evening));
      expect((await call(ctx, a, 'GET', '/lists/seasons')).statusCode).toBe(ok(c.season));
      expect((await call(ctx, a, 'GET', `/lists/seasons/${seasonId}`)).statusCode).toBe(ok(c.season));
      expect((await call(ctx, a, 'GET', '/lists/drivers')).statusCode).toBe(ok(c.drivers));
      expect((await call(ctx, a, 'GET', `/lists/drivers/${driverId}`)).statusCode).toBe(ok(c.drivers));
      expect((await call(ctx, a, 'GET', `/lists/seasons/${seasonId}/history`)).statusCode).toBe(ok(c.manage));
      expect((await call(ctx, a, 'GET', '/lists/people')).statusCode).toBe(ok(c.manage));

      // Skriva
      expect((await call(ctx, a, 'POST', '/lists/evenings', { date: '2027-05-01', title: `Kväll ${n}` })).statusCode).toBe(ok(c.manage, true));
      expect((await call(ctx, a, 'PATCH', `/lists/evenings/${eveningId}`, { description: `Ändrad av ${c.label}` })).statusCode).toBe(ok(c.manage));
      expect((await call(ctx, a, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: await target(), part: 'forare' })).statusCode).toBe(ok(c.manage, true));
      expect((await call(ctx, a, 'POST', '/lists/seasons', { name: `Säsong ${n}`, startsOn: '2028-01-01', endsOn: '2028-02-01' })).statusCode).toBe(ok(c.manage, true));
      expect((await call(ctx, a, 'PATCH', `/lists/seasons/${seasonId}`, { description: `Ändrad av ${c.label}` })).statusCode).toBe(ok(c.manage));
      expect((await call(ctx, a, 'POST', `/lists/seasons/${seasonId}/participants`, { userId: await target() })).statusCode).toBe(ok(c.manage, true));
      expect((await call(ctx, a, 'POST', '/lists/drivers', { userId: await target(), vehicle: 'Saab', vehicleModel: '900' })).statusCode).toBe(ok(c.manage, true));
      expect((await call(ctx, a, 'PATCH', `/lists/drivers/${driverId}`, { vehicleModel: '244' })).statusCode).toBe(ok(c.manage));
      expect((await call(ctx, a, 'POST', `/lists/drivers/${driverId}/notes`, { body: 'Anteckning' })).statusCode).toBe(ok(c.manage, true));

      // Ingen kan lägga till sig själv: utan behörighet 403, med behörighet stoppar databasen (409).
      const self = c.manage ? 409 : 403;
      const e = await call(ctx, a, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: p.id, part: 'publik' });
      expect(e.statusCode).toBe(self);
      const s = await call(ctx, a, 'POST', `/lists/seasons/${seasonId}/participants`, { userId: p.id });
      expect(s.statusCode).toBe(self);
      if (c.manage) expect(e.json().message).toMatch(/dig själv/);

      // Känsliga fält
      if (c.drivers) {
        const d = (await call(ctx, a, 'GET', `/lists/drivers/${driverId}`)).json();
        expect('regNumber' in d.driver).toBe(c.sensitive);
        expect(d.notes !== undefined).toBe(c.sensitive);
        if (c.sensitive) expect(d.driver.regNumber).toBe('ABC123');
      }
      if (c.evening) {
        const ev = (await call(ctx, a, 'GET', `/lists/evenings/${eveningId}`)).json().evening;
        expect('internalNote' in ev).toBe(c.manage);
      }
    });
  }
});

describe('Ingen kan lägga till, ändra eller ta bort sig själv', () => {
  it('en administratör med förarroll kan inte skapa eller ändra sin egen förarprofil', async () => {
    const a = await person(['administrator', 'forare']);
    const r = await call(ctx, a.auth, 'POST', '/lists/drivers', { userId: a.id, vehicle: 'BMW', vehicleModel: 'E30' });
    expect(r.statusCode).toBe(409);
    // En annan administratör kan skapa den, men ägaren kan sedan inte ändra den.
    expect((await call(ctx, admin, 'POST', '/lists/drivers', { userId: a.id, vehicle: 'BMW', vehicleModel: 'E30' })).statusCode).toBe(201);
    expect((await call(ctx, a.auth, 'PATCH', `/lists/drivers/${a.id}`, { status: 'aktiv', vehicleModel: 'M3' })).statusCode).toBe(409);
    expect((await call(ctx, a.auth, 'POST', `/lists/drivers/${a.id}/notes`, { body: 'Om mig själv' })).statusCode).toBe(409);
  });

  it('en administratör kan inte ändra eller ta bort sin egen plats på en lista', async () => {
    const a = await person(['administrator']);
    expect((await call(ctx, admin, 'POST', `/lists/seasons/${seasonId}/participants`, { userId: a.id })).statusCode).toBe(201);
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: a.id, part: 'publik' })).statusCode).toBe(201);
    expect((await call(ctx, a.auth, 'PATCH', `/lists/seasons/${seasonId}/participants/${a.id}`, { status: 'inaktiv' })).statusCode).toBe(409);
    expect((await call(ctx, a.auth, 'DELETE', `/lists/seasons/${seasonId}/participants/${a.id}`)).statusCode).toBe(409);
    expect((await call(ctx, a.auth, 'PATCH', `/lists/evenings/${eveningId}/participants/${a.id}`, { part: 'forare' })).statusCode).toBe(409);
    expect((await call(ctx, a.auth, 'DELETE', `/lists/evenings/${eveningId}/participants/${a.id}`)).statusCode).toBe(409);
    // Den andra administratören kan.
    expect((await call(ctx, admin, 'DELETE', `/lists/seasons/${seasonId}/participants/${a.id}`)).statusCode).toBe(200);
  });

  it('det finns inga routes för att anmäla sig själv', async () => {
    const urls = ctx.app.registeredRoutes.filter((r) => r.url.startsWith('/lists')).map((r) => `${r.method} ${r.url}`);
    expect(urls.some((u) => /anmal|join|apply|request|self/i.test(u))).toBe(false);
    const writes = ctx.app.registeredRoutes.filter((r) => r.url.startsWith('/lists') && r.method !== 'GET');
    for (const r of writes) expect(r.access).toMatchObject({ permission: expect.stringMatching(/\.manage$/) });
  });
});

describe('Databasens regler', () => {
  it('ändringar utan avsändare stoppas, och avsändaren måste ha behörighet', async () => {
    const u = await target();
    await expect(ctx.sql`INSERT INTO season_participants (season_id, user_id, added_by, updated_by) VALUES (${seasonId}, ${u}, ${ctx.superadminId}, ${ctx.superadminId})`)
      .rejects.toThrow(/saknar avsändare/);
    const forare = await person(['forare']);
    await expect(ctx.sql.begin(async (tx) => {
      await tx`SELECT set_config('tm.actor', ${forare.id}, true)`;
      await tx`INSERT INTO season_participants (season_id, user_id, added_by, updated_by) VALUES (${seasonId}, ${u}, ${forare.id}, ${forare.id})`;
    })).rejects.toThrow(/Bara administratörer/);
    // Avsändaren kan inte låtsas vara någon annan.
    await expect(ctx.sql.begin(async (tx) => {
      await tx`SELECT set_config('tm.actor', ${admin.userId}, true)`;
      await tx`INSERT INTO season_participants (season_id, user_id, added_by, updated_by) VALUES (${seasonId}, ${u}, ${ctx.superadminId}, ${ctx.superadminId})`;
    })).rejects.toThrow(/Fel avsändare/);
  });

  it('bara verifierade kan stå på en lista, och förare på en kväll måste ha rollen FÖRARE', async () => {
    const unverified = await makeUser(ctx, `ov${++n}`);
    expect((await call(ctx, admin, 'POST', `/lists/seasons/${seasonId}/participants`, { userId: unverified })).statusCode).toBe(409);
    const bas = await makeUser(ctx, `bas${++n}`, { verified: true });
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: bas, part: 'forare' })).statusCode).toBe(409);
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: bas, part: 'publik' })).statusCode).toBe(201);
    expect((await call(ctx, admin, 'POST', '/lists/drivers', { userId: bas, vehicle: 'Saab', vehicleModel: '96' })).statusCode).toBe(409);
  });

  it('känsliga fält är krypterade i databasen och loggas aldrig i klartext', async () => {
    const dump = JSON.stringify(await ctx.sql`SELECT reg_number_enc::text, contact_enc::text FROM driver_profiles WHERE user_id = ${driverId}`)
      + JSON.stringify(await ctx.sql`SELECT internal_note_enc::text FROM evenings WHERE id = ${eveningId}`)
      + JSON.stringify(await ctx.sql`SELECT body_enc::text FROM driver_notes`)
      + JSON.stringify(await ctx.sql`SELECT after FROM audit_log WHERE action LIKE 'forare.%' OR action LIKE 'kvall.%'`);
    for (const plain of ['ABC123', 'abc 123', '070-123', 'Hemlig samlingsplats', 'Anteckning']) {
      expect(dump).not.toContain(plain);
      expect(dump).not.toContain(Buffer.from(plain).toString('hex'));
    }
  });

  it('anteckningar och listor tas inte bort', async () => {
    await expect(ctx.sql`DELETE FROM driver_notes`).rejects.toThrow();
    // Appens databasroll saknar rätten att radera listor, och triggern stoppar även andra.
    await expect(ctx.sql.begin(async (tx) => {
      await tx`SELECT set_config('tm.actor', ${ctx.superadminId}, true)`;
      await tx`DELETE FROM evenings WHERE id = ${eveningId}`;
    })).rejects.toThrow(/tas inte bort|permission denied/);
  });

  it('föraren ser sin egen profil, med sina egna uppgifter, men kan inte ändra den', async () => {
    const me = await sessionFor(ctx, driverId);
    const d = (await call(ctx, me, 'GET', '/lists/drivers/me')).json().driver;
    expect(d).toMatchObject({ regNumber: 'ABC123', contact: '070-123 45 67' });
    expect((await call(ctx, me, 'PATCH', `/lists/drivers/${driverId}`, { vehicleModel: '740' })).statusCode).toBe(403);
  });
});

describe('Sök och filter', () => {
  it('kvällar filtreras på datum och status, säsonger och förare går att söka i', async () => {
    const e1 = (await call(ctx, admin, 'POST', '/lists/evenings', { date: '2030-01-10', title: 'Januarikväll' })).json().id;
    await call(ctx, admin, 'POST', '/lists/evenings', { date: '2030-02-10', title: 'Februarikväll' });
    await call(ctx, admin, 'PATCH', `/lists/evenings/${e1}`, { status: 'installd' });
    const jan = (await call(ctx, admin, 'GET', '/lists/evenings?from=2030-01-01&to=2030-01-31')).json().evenings;
    expect(jan.map((e: { title: string }) => e.title)).toEqual(['Januarikväll']);
    const cancelled = (await call(ctx, admin, 'GET', '/lists/evenings?from=2030-01-01&status=installd')).json().evenings;
    expect(cancelled).toHaveLength(1);
    expect((await call(ctx, admin, 'GET', '/lists/evenings?from=2030-13-01')).statusCode).toBe(400);

    expect((await call(ctx, admin, 'GET', `/lists/seasons?q=${encodeURIComponent('2027')}`)).json().seasons.some((s: { name: string }) => s.name === 'Säsong 2027')).toBe(true);
    // Förarsök: på bil för alla som ser registret, på registreringsnummer bara med behörigheten.
    expect((await call(ctx, admin, 'GET', '/lists/drivers?q=volvo')).json().drivers).toHaveLength(1);
    expect((await call(ctx, admin, 'GET', '/lists/drivers?q=abc 123')).json().drivers).toHaveLength(1);
    const forare = await person(['forare']);
    expect((await call(ctx, forare.auth, 'GET', '/lists/drivers?q=abc123')).json().drivers).toHaveLength(0);
    expect((await call(ctx, forare.auth, 'GET', '/lists/drivers?q=volvo')).json().drivers).toHaveLength(1);
  });

  it('säsongens historik visar vem som gjorde vad', async () => {
    const h = (await call(ctx, admin, 'GET', `/lists/seasons/${seasonId}/history`)).json().history as { action: string; actor: string }[];
    expect(h.some((x) => x.action === 'sasong.deltagare_tillagd')).toBe(true);
    expect(h.some((x) => x.action === 'sasong.skapad' && x.actor === 'LISTADMIN')).toBe(true);
  });
});

describe('Platsinfo och publik', () => {
  /** Flyttar en kväll bakåt i tiden utan att gå via reglerna (bara i test, som superanvändare). */
  async function moveEvening(id: string, date: string) {
    const url = new URL(TEST_ENV.adminUrl);
    url.pathname = new URL(ctx.deps.config.DATABASE_URL).pathname;
    const su = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await su.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE evenings SET date = ${date} WHERE id = ${id}`;
    });
    await su.end();
  }
  const readable = async (a: Auth) => {
    const cats = (await call(ctx, a, 'GET', '/channels')).json().categories as { channels: { infoList: string | null; canRead: boolean }[] }[];
    return cats.flatMap((c) => c.channels).filter((c) => c.infoList && c.canRead).map((c) => c.infoList).sort();
  };
  const announcements = async (a: Auth, list: string) => {
    const r = await call(ctx, a, 'GET', `/lists/announcements?list=${list}`);
    return r.statusCode === 200 ? (r.json().announcements as { body: string; publicAt?: string; isPublic?: boolean }[]) : r.statusCode;
  };

  it('förarna får platsinfon direkt, publiken efter fördröjningen, och bara för sin kväll eller säsong', async () => {
    const date = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
    const ev = (await call(ctx, admin, 'POST', '/lists/evenings', { date, startsAt: '21:00', title: 'Racekväll' })).json().id;
    const other = (await call(ctx, admin, 'POST', '/lists/evenings', { date, title: 'Annan kväll' })).json().id;
    const year = date.slice(0, 4);
    const season = (await call(ctx, admin, 'POST', '/lists/seasons', { name: `Publiksäsong ${n}`, startsOn: `${year}-01-01`, endsOn: `${year}-12-31` })).json().id;
    await call(ctx, admin, 'PATCH', `/lists/seasons/${season}`, { status: 'aktiv' });

    const driver = await sessionFor(ctx, driverId);
    const buyer = await person([]);
    const otherBuyer = await person([]);
    const seasonBuyer = await person([]);
    const outsider = await person([]);
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${ev}/participants`, { userId: buyer.id, part: 'publik' })).statusCode).toBe(201);
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${other}/participants`, { userId: otherBuyer.id, part: 'publik' })).statusCode).toBe(201);
    expect((await call(ctx, admin, 'POST', `/lists/seasons/${season}/participants`, { userId: seasonBuyer.id })).statusCode).toBe(201);

    // Kanalerna: publiken läser sin lista, ingen annan.
    expect(await readable(buyer.auth)).toEqual(['kvall']);
    expect(await readable(seasonBuyer.auth)).toEqual(['sasong']);
    expect(await readable(outsider.auth)).toEqual([]);
    expect(await readable(driver)).toContain('forare');

    const secret = `Hamnplan 3, grind B ${n}`;
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${ev}/announcements`, { body: secret, delayMinutes: 60 })).statusCode).toBe(201);
    // Bara administratörer skickar platsinfo.
    expect((await call(ctx, driver, 'POST', `/lists/evenings/${ev}/announcements`, { body: 'x', delayMinutes: 0 })).statusCode).toBe(403);

    const forDriver = await announcements(driver, 'forare');
    expect(Array.isArray(forDriver) && forDriver.find((a) => a.body === secret)).toMatchObject({ isPublic: false });
    expect(await announcements(buyer.auth, 'kvall')).toEqual([]);
    expect(await announcements(seasonBuyer.auth, 'sasong')).toEqual([]);
    expect(await announcements(outsider.auth, 'kvall')).toBe(403);
    expect(await announcements(buyer.auth, 'forare')).toBe(403);

    // Admin släpper till publiken tidigare.
    const annId = (await call(ctx, admin, 'GET', `/lists/evenings/${ev}/announcements`)).json().announcements[0].id;
    expect((await call(ctx, driver, 'POST', `/lists/announcements/${annId}/release`)).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', `/lists/announcements/${annId}/release`)).statusCode).toBe(200);
    const forBuyer = await announcements(buyer.auth, 'kvall');
    expect(forBuyer).toEqual([expect.objectContaining({ body: secret })]);
    // Publiken ser inte när förarna fick den eller vem som skrev.
    expect(Array.isArray(forBuyer) && 'publicAt' in forBuyer[0]!).toBe(false);
    expect(await announcements(otherBuyer.auth, 'kvall')).toEqual([]);
    expect(await announcements(seasonBuyer.auth, 'sasong')).toEqual([expect.objectContaining({ body: secret })]);

    // Platsinfon kan inte ändras eller skjutas upp, och finns inte i klartext.
    await expect(ctx.sql.begin(async (tx) => {
      await tx`SELECT set_config('tm.actor', ${admin.userId}, true)`;
      await tx`UPDATE evening_announcements SET public_at = now() + interval '1 day' WHERE id = ${annId}`;
    })).rejects.toThrow(/skjutas upp/);
    const dump = JSON.stringify(await ctx.sql`SELECT body_enc::text FROM evening_announcements`) + JSON.stringify(await ctx.sql`SELECT after FROM audit_log WHERE action LIKE 'kvall.%'`);
    expect(dump).not.toContain('Hamnplan');
    expect(dump).not.toContain(Buffer.from('Hamnplan').toString('hex'));

    // ── 24 timmar efter kvällen rensas publiken ──
    await moveEvening(ev, new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10));
    await call(ctx, admin, 'POST', `/lists/evenings/${ev}/participants`, { userId: (await target()), part: 'forare' });
    await ctx.app.listJobs.clearAudiences();
    const left = await ctx.sql<{ part: string }[]>`SELECT part FROM evening_participants WHERE evening_id = ${ev}`;
    expect(left.map((l) => l.part)).toEqual(['forare']);
    expect(await readable(buyer.auth)).toEqual([]);
    expect(await announcements(buyer.auth, 'kvall')).toBe(403);
    // Den andra kvällens publik är kvar.
    expect(await readable(otherBuyer.auth)).toEqual(['kvall']);
    const [logged] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action = 'kvall.publik_rensad' AND target_id = ${ev}`;
    expect(logged!.n).toBe(1);
    // Efter kvällen går det inte att lägga till publik igen.
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${ev}/participants`, { userId: buyer.id, part: 'publik' })).statusCode).toBe(409);
    // Rensningen tar bara bort publik efter kvällen, inget annat.
    await expect(ctx.sql.begin(async (tx) => {
      await tx`SELECT set_config('tm.system', 'rensning', true)`;
      await tx`DELETE FROM evening_participants WHERE evening_id = ${other}`;
    })).rejects.toThrow(/bara publik efter kvällen/);
  });
});
