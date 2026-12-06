/**
 * Tävlingar: anmälan med fem minuters reservation, betalning via QR-kod som crew godkänner eller nekar,
 * och prispotten. Körs mot riktigt API och riktig PostgreSQL.
 */
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';
import { TEST_ENV } from './env';

let ctx: Ctx;
let admin: Auth;
let adminId: string;
const car = { carMake: 'Volvo', carModel: '240', regPlate: 'abc 123' };

beforeAll(async () => {
  ctx = await createCtx();
  adminId = await makeUser(ctx, 'crew', { roles: ['administrator'] });
  admin = await sessionFor(ctx, adminId);
});
afterAll(() => ctx?.close());

/** Låter tiden gå: flyttar reservationer bakåt utan att gå via reglerna (bara i test, som superanvändare). */
async function expire(entryId: string) {
  const url = new URL(TEST_ENV.adminUrl);
  url.pathname = new URL(ctx.deps.config.DATABASE_URL).pathname;
  const su = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await su.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await tx`UPDATE competition_entries SET reserved_until = now() - interval '1 second' WHERE id = ${entryId}`;
  });
  await su.end();
}
async function create(body: Record<string, unknown> = {}) {
  const r = await call(ctx, admin, 'POST', '/competitions', { name: 'Kvällsrace', description: 'Test', buyIn: 200, serviceFeePercent: 10, ...body });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as string;
}
async function driver(name: string) {
  const id = await makeUser(ctx, name, { roles: ['forare'] });
  return { id, auth: await sessionFor(ctx, id) };
}

describe('Tävlingar', () => {
  it('bara crew kan skapa och ändra event, och serviceavgiften valideras', async () => {
    const d = await driver('ingen-crew');
    expect((await call(ctx, d.auth, 'POST', '/competitions', { name: 'X', buyIn: 100, serviceFeePercent: 0 })).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', '/competitions', { name: 'X', buyIn: 100, serviceFeePercent: 60 })).statusCode).toBe(400);
    expect((await call(ctx, admin, 'POST', '/competitions', { name: 'X', buyIn: 100, serviceFeePercent: 10.555 })).statusCode).toBe(400);
    expect((await call(ctx, admin, 'POST', '/competitions', { name: 'X', buyIn: 0, serviceFeePercent: 5 })).statusCode).toBe(400);
    const id = await create();
    expect((await call(ctx, d.auth, 'PATCH', `/competitions/${id}`, { serviceFeePercent: 0 })).statusCode).toBe(403);
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { serviceFeePercent: 12.5 })).statusCode).toBe(200);
    const c = (await call(ctx, admin, 'GET', `/competitions/${id}`)).json().competition;
    expect(c.serviceFeePercent).toBe(12.5);
    const [log] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE target_id = ${id} AND action LIKE 'tavling.%'`;
    expect(log!.n).toBe(2);
  });

  it('bara verifierade förare kan anmäla sig – inte BAS, inte overifierade, inte via manipulerade fält', async () => {
    const id = await create();
    const bas = await sessionFor(ctx, await makeUser(ctx, 'bara-bas', { verified: true }));
    const unverified = await sessionFor(ctx, await makeUser(ctx, 'overifierad-tav'));
    expect((await call(ctx, bas, 'POST', `/competitions/${id}/entries`, car)).statusCode).toBe(403);
    expect((await call(ctx, unverified, 'POST', `/competitions/${id}/entries`, car)).statusCode).toBe(403);
    expect((await call(ctx, bas, 'GET', `/competitions`)).statusCode).toBe(403);
    const d = await driver('forare-a');
    for (const extra of [{ status: 'betald' }, { reservedUntil: '2099-01-01' }, { buyIn: 1 }, { userId: adminId }]) {
      expect((await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, { ...car, ...extra })).statusCode).toBe(400);
    }
    // Inte heller direkt i databasen kan en anmälan börja som betald.
    await expect(ctx.sql`INSERT INTO competition_entries (competition_id, user_id, car_make, car_model, reg_plate_enc, buy_in_ore, status, decided_by)
      VALUES (${id}, ${d.id}, 'A', 'B', '\\x00', 0, 'betald', ${adminId})`).rejects.toThrow(/reservation/);
  });

  it('anmälan reserverar en plats i exakt fem minuter och ger en betalningskod', async () => {
    const id = await create();
    const d = await driver('forare-b');
    const r = await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, car);
    expect(r.statusCode, r.body).toBe(201);
    const e = r.json().entry;
    expect(e.status).toBe('reserverad');
    expect(e.regPlate).toBe('ABC123');
    expect(e.buyInOre).toBe(20000);
    const left = new Date(e.reservedUntil).getTime() - Date.now();
    expect(left).toBeGreaterThan(4.9 * 60_000);
    expect(left).toBeLessThanOrEqual(5 * 60_000 + 1000);
    expect(e.paymentCode).toMatch(/^TMB1\./);
    // Registreringsnumret är krypterat i databasen.
    const [raw] = await ctx.sql<{ enc: Buffer }[]>`SELECT reg_plate_enc AS enc FROM competition_entries WHERE id = ${e.id}`;
    expect(raw!.enc.toString('latin1')).not.toContain('ABC123');
    // En plats per person.
    expect((await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, car)).statusCode).toBe(409);
  });

  it('crew godkänner eller nekar via QR-koden; ingen kan godkänna sig själv', async () => {
    const id = await create({ buyIn: 300, serviceFeePercent: 10 });
    const a = await driver('forare-c');
    const b = await driver('forare-d');
    const codeA = (await call(ctx, a.auth, 'POST', `/competitions/${id}/entries`, car)).json().entry.paymentCode;
    const codeB = (await call(ctx, b.auth, 'POST', `/competitions/${id}/entries`, { ...car, regPlate: 'XYZ 999' })).json().entry.paymentCode;

    // Föraren kan inte skanna eller godkänna.
    expect((await call(ctx, a.auth, 'POST', '/competitions/scan', { code: codeA })).statusCode).toBe(403);
    const scan = await call(ctx, admin, 'POST', '/competitions/scan', { code: codeA });
    expect(scan.statusCode, scan.body).toBe(200);
    const entry = scan.json().entry;
    expect(entry).toMatchObject({ displayName: 'FORARE-C', carMake: 'Volvo', regPlate: 'ABC123', status: 'reserverad' });
    expect((await call(ctx, a.auth, 'POST', `/competitions/entries/${entry.id}/decision`, { decision: 'godkann' })).statusCode).toBe(403);
    // Förfalskad kod
    const [p, eid, exp, sig] = codeA.split('.');
    expect((await call(ctx, admin, 'POST', '/competitions/scan', { code: `${p}.${eid}.${Number(exp) + 600}.${sig}` })).statusCode).toBe(400);

    expect((await call(ctx, admin, 'POST', `/competitions/entries/${entry.id}/decision`, { decision: 'godkann' })).statusCode).toBe(200);
    expect((await call(ctx, admin, 'POST', `/competitions/entries/${entry.id}/decision`, { decision: 'neka' })).statusCode).toBe(409);
    const idB = (await call(ctx, admin, 'POST', '/competitions/scan', { code: codeB })).json().entry.id;
    expect((await call(ctx, admin, 'POST', `/competitions/entries/${idB}/decision`, { decision: 'neka' })).statusCode).toBe(200);

    // Potten: en betald à 300 kr, 10 % avgift → 270 kr i potten, 30 kr avgift.
    const c = (await call(ctx, admin, 'GET', `/competitions/${id}`)).json().competition;
    expect(c.stats).toMatchObject({ paid: 1, reserved: 0, denied: 1, grossOre: 30000, feeOre: 3000, potOre: 27000 });
    // Föraren ser potten men inte avgiften eller nekade.
    const seen = (await call(ctx, a.auth, 'GET', `/competitions/${id}`)).json();
    expect(seen.competition.stats).toEqual({ paid: 1, potOre: 27000 });
    expect(seen.myEntry.status).toBe('betald');
    expect(seen.myEntry.paymentCode).toBeNull();
    // Buy-in kan inte ändras när någon har betalat.
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { buyIn: 1 })).statusCode).toBe(409);

    // En administratör som själv är förare kan inte godkänna sin egen betalning – inte ens direkt i databasen.
    const crewDriver = await makeUser(ctx, 'crew-forare', { roles: ['administrator', 'forare'] });
    const cd = await sessionFor(ctx, crewDriver);
    const own = (await call(ctx, cd, 'POST', `/competitions/${id}/entries`, car)).json().entry;
    expect((await call(ctx, cd, 'POST', `/competitions/entries/${own.id}/decision`, { decision: 'godkann' })).statusCode).toBe(403);
    await expect(ctx.sql`UPDATE competition_entries SET status = 'betald', decided_by = ${crewDriver} WHERE id = ${own.id}`).rejects.toThrow();
    const [log] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('tavling.betalning_godkand', 'tavling.betalning_nekad')`;
    expect(log!.n).toBe(2);
  });

  it('efter fem minuter utan betalning är platsen släppt och kan inte godkännas', async () => {
    const id = await create({ maxEntries: 1 });
    const a = await driver('forare-e');
    const b = await driver('forare-f');
    const ea = (await call(ctx, a.auth, 'POST', `/competitions/${id}/entries`, car)).json().entry;
    // Fullt
    const full = await call(ctx, b.auth, 'POST', `/competitions/${id}/entries`, car);
    expect(full.statusCode).toBe(409);
    expect(full.json().message).toMatch(/platser/);
    expect((await call(ctx, b.auth, 'GET', `/competitions/${id}`)).json().competition.spotsLeft).toBe(0);

    await expire(ea.id);
    // Platsen räknas inte längre, ens innan städjobbet har körts.
    expect((await call(ctx, b.auth, 'GET', `/competitions/${id}`)).json().competition.spotsLeft).toBe(1);
    const late = await call(ctx, admin, 'POST', `/competitions/entries/${ea.id}/decision`, { decision: 'godkann' });
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('reservation_utgangen');
    expect((await call(ctx, a.auth, 'GET', `/competitions/${id}`)).json().myEntry.status).toBe('utgangen');

    // Nu får nästa förare platsen.
    expect((await call(ctx, b.auth, 'POST', `/competitions/${id}/entries`, car)).statusCode).toBe(201);
    // Städjobbet markerar den gamla reservationen.
    const { expireReservations } = await import('../src/routes/competitions');
    expect(await expireReservations(ctx.app)).toBeGreaterThanOrEqual(1);
    const [st] = await ctx.sql<{ status: string }[]>`SELECT status FROM competition_entries WHERE id = ${ea.id}`;
    expect(st!.status).toBe('utgangen');
  });

  it('två förare som tar sista platsen samtidigt: bara en får den', async () => {
    const id = await create({ maxEntries: 1 });
    const ds = await Promise.all(['samtidig-1', 'samtidig-2', 'samtidig-3'].map(driver));
    const res = await Promise.all(ds.map((d) => call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, car)));
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(res.filter((r) => r.statusCode === 409)).toHaveLength(2);
  });

  it('stängd anmälan tar inte emot nya, och avslutade event syns bara för crew', async () => {
    const id = await create();
    const d = await driver('forare-g');
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'stangd' })).statusCode).toBe(200);
    expect((await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, car)).statusCode).toBe(409);
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'avslutad' })).statusCode).toBe(200);
    expect((await call(ctx, d.auth, 'GET', `/competitions/${id}`)).statusCode).toBe(404);
    expect((await call(ctx, admin, 'GET', `/competitions/${id}`)).statusCode).toBe(200);
  });

  it('föraren kan släppa sin reservation', async () => {
    const id = await create({ maxEntries: 1 });
    const d = await driver('forare-h');
    await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, car);
    expect((await call(ctx, d.auth, 'DELETE', `/competitions/${id}/entries/mine`)).statusCode).toBe(200);
    expect((await call(ctx, d.auth, 'GET', `/competitions/${id}`)).json().competition.spotsLeft).toBe(1);
  });
});
