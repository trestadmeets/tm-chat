/**
 * Fas 4: Kvällslistan och säsongslistan.
 * Varje roll × varje listoperation, att ingen kan lägga till, ändra eller ta bort sig själv,
 * och att känsliga fält är krypterade i databasen och bara visas för den som har behörighet.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoleKey } from '@tm/shared';
import { call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';

let ctx: Ctx;
let admin: Auth;
let eveningId: string;
let seasonId: string;
let n = 0;

beforeAll(async () => {
  ctx = await createCtx();
  admin = await sessionFor(ctx, await makeUser(ctx, 'listadmin', { roles: ['administrator'] }));
  eveningId = (await call(ctx, admin, 'POST', '/lists/evenings', { date: '2027-03-12', title: 'Torsdagskväll', internalNote: 'Hemlig samlingsplats' })).json().id;
  seasonId = (await call(ctx, admin, 'POST', '/lists/seasons', { name: 'Säsong 2027', startsOn: '2027-04-01', endsOn: '2027-09-30' })).json().id;
});
afterAll(() => ctx?.close());

async function person(roles: RoleKey[], verified = true) {
  const id = await makeUser(ctx, `lp${++n}`, roles.length ? { roles } : { verified });
  return { id, auth: await sessionFor(ctx, id) };
}
const target = () => makeUser(ctx, `mal${++n}`, { roles: ['forare'] });

/** Specifikationen: vilken roll som får göra vad. */
const CASES: { label: string; roles: RoleKey[]; verified?: boolean; evening: boolean; season: boolean; manage: boolean }[] = [
  { label: 'overifierad', roles: [], verified: false, evening: false, season: false, manage: false },
  { label: 'BAS', roles: [], evening: false, season: false, manage: false },
  { label: 'FÖRARE', roles: ['forare'], evening: false, season: false, manage: false },
  { label: 'KVÄLLSLISTA', roles: ['kvallslista'], evening: false, season: false, manage: false },
  { label: 'SÄSONGSLISTA', roles: ['sasongslista'], evening: false, season: false, manage: false },
  { label: 'MODERATOR', roles: ['moderator'], evening: false, season: false, manage: false },
  { label: 'ADMINISTRATÖR', roles: ['administrator'], evening: true, season: true, manage: true },
  { label: 'SUPERADMIN', roles: ['superadmin'], evening: true, season: true, manage: true },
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
      expect((await call(ctx, a, 'GET', `/lists/seasons/${seasonId}/history`)).statusCode).toBe(ok(c.manage));
      expect((await call(ctx, a, 'GET', '/lists/people')).statusCode).toBe(ok(c.manage));

      // Skriva
      expect((await call(ctx, a, 'POST', '/lists/evenings', { date: '2027-05-01', title: `Kväll ${n}` })).statusCode).toBe(ok(c.manage, true));
      expect((await call(ctx, a, 'PATCH', `/lists/evenings/${eveningId}`, { description: `Ändrad av ${c.label}` })).statusCode).toBe(ok(c.manage));
      expect((await call(ctx, a, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: await target(), part: 'forare' })).statusCode).toBe(ok(c.manage, true));
      expect((await call(ctx, a, 'POST', '/lists/seasons', { name: `Säsong ${n}`, startsOn: '2028-01-01', endsOn: '2028-02-01' })).statusCode).toBe(ok(c.manage, true));
      expect((await call(ctx, a, 'PATCH', `/lists/seasons/${seasonId}`, { description: `Ändrad av ${c.label}` })).statusCode).toBe(ok(c.manage));
      expect((await call(ctx, a, 'POST', `/lists/seasons/${seasonId}/participants`, { userId: await target() })).statusCode).toBe(ok(c.manage, true));

      // Ingen kan lägga till sig själv: utan behörighet 403, med behörighet stoppar databasen (409).
      const self = c.manage ? 409 : 403;
      const e = await call(ctx, a, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: p.id, part: 'deltagare' });
      expect(e.statusCode).toBe(self);
      const s = await call(ctx, a, 'POST', `/lists/seasons/${seasonId}/participants`, { userId: p.id });
      expect(s.statusCode).toBe(self);
      if (c.manage) expect(e.json().message).toMatch(/dig själv/);

      // Känsliga fält
      if (c.evening) {
        const ev = (await call(ctx, a, 'GET', `/lists/evenings/${eveningId}`)).json().evening;
        expect('internalNote' in ev).toBe(c.manage);
      }
    });
  }
});

describe('Ingen kan lägga till, ändra eller ta bort sig själv', () => {
  it('en administratör kan inte ändra eller ta bort sin egen plats på en lista', async () => {
    const a = await person(['administrator']);
    expect((await call(ctx, admin, 'POST', `/lists/seasons/${seasonId}/participants`, { userId: a.id })).statusCode).toBe(201);
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: a.id, part: 'deltagare' })).statusCode).toBe(201);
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
    expect((await call(ctx, admin, 'POST', `/lists/evenings/${eveningId}/participants`, { userId: bas, part: 'deltagare' })).statusCode).toBe(201);
  });

  it('känsliga fält är krypterade i databasen och loggas aldrig i klartext', async () => {
    const dump = JSON.stringify(await ctx.sql`SELECT internal_note_enc::text FROM evenings WHERE id = ${eveningId}`)
      + JSON.stringify(await ctx.sql`SELECT after FROM audit_log WHERE action LIKE 'kvall.%'`);
    for (const plain of ['Hemlig samlingsplats']) {
      expect(dump).not.toContain(plain);
      expect(dump).not.toContain(Buffer.from(plain).toString('hex'));
    }
  });

  it('listor tas inte bort', async () => {
    // Appens databasroll saknar rätten att radera listor, och triggern stoppar även andra.
    await expect(ctx.sql.begin(async (tx) => {
      await tx`SELECT set_config('tm.actor', ${ctx.superadminId}, true)`;
      await tx`DELETE FROM evenings WHERE id = ${eveningId}`;
    })).rejects.toThrow(/tas inte bort|permission denied/);
  });
});

describe('Sök och filter', () => {
  it('kvällar filtreras på datum och status, och säsonger går att söka i', async () => {
    const e1 = (await call(ctx, admin, 'POST', '/lists/evenings', { date: '2030-01-10', title: 'Januarikväll' })).json().id;
    await call(ctx, admin, 'POST', '/lists/evenings', { date: '2030-02-10', title: 'Februarikväll' });
    await call(ctx, admin, 'PATCH', `/lists/evenings/${e1}`, { status: 'installd' });
    const jan = (await call(ctx, admin, 'GET', '/lists/evenings?from=2030-01-01&to=2030-01-31')).json().evenings;
    expect(jan.map((e: { title: string }) => e.title)).toEqual(['Januarikväll']);
    const cancelled = (await call(ctx, admin, 'GET', '/lists/evenings?from=2030-01-01&status=installd')).json().evenings;
    expect(cancelled).toHaveLength(1);
    expect((await call(ctx, admin, 'GET', '/lists/evenings?from=2030-13-01')).statusCode).toBe(400);

    expect((await call(ctx, admin, 'GET', `/lists/seasons?q=${encodeURIComponent('2027')}`)).json().seasons.some((s: { name: string }) => s.name === 'Säsong 2027')).toBe(true);
  });

  it('säsongens historik visar vem som gjorde vad', async () => {
    const h = (await call(ctx, admin, 'GET', `/lists/seasons/${seasonId}/history`)).json().history as { action: string; actor: string }[];
    expect(h.some((x) => x.action === 'sasong.deltagare_tillagd')).toBe(true);
    expect(h.some((x) => x.action === 'sasong.skapad' && x.actor === 'LISTADMIN')).toBe(true);
  });
});

describe('Förarregistret är borttaget', () => {
  it('inga routes, inga behörigheter och inga tabeller finns kvar', async () => {
    expect(ctx.app.registeredRoutes.some((r) => r.url.startsWith('/lists/drivers'))).toBe(false);
    expect(await ctx.sql`SELECT key FROM permissions WHERE key LIKE 'driver.%'`).toHaveLength(0);
    expect(await ctx.sql`SELECT 1 FROM pg_tables WHERE tablename IN ('driver_profiles', 'driver_notes')`).toHaveLength(0);
  });
});
