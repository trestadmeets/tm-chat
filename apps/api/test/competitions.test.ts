/**
 * Tävlingar: anmälan med fem minuters reservation, betalning via QR-kod som crew godkänner eller nekar,
 * och prispotten. Körs mot riktigt API och riktig PostgreSQL.
 */
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeRoles, call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';
import { TEST_ENV } from './env';

let ctx: Ctx;
let admin: Auth;
let adminId: string;
const car = { carMake: 'Volvo', carModel: '240', regPlate: 'abc 123' };
/** Anmälan: bara bilen. Aliaset kommer från kontot. */
const signup = () => ({ ...car });

beforeAll(async () => {
  ctx = await createCtx();
  adminId = await makeUser(ctx, 'crew', { roles: ['administrator'] });
  admin = await sessionFor(ctx, adminId);
});
afterAll(() => ctx?.close());

/** Låter tiden gå: flyttar reservationer bakåt utan att gå via reglerna (bara i test, som superanvändare). */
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
async function expire(entryId: string) {
  await asSuperuser((tx) => tx`UPDATE competition_entries SET reserved_until = now() - interval '1 second' WHERE id = ${entryId}`);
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
    expect((await call(ctx, bas, 'POST', `/competitions/${id}/entries`, signup())).statusCode).toBe(403);
    expect((await call(ctx, unverified, 'POST', `/competitions/${id}/entries`, signup())).statusCode).toBe(403);
    expect((await call(ctx, bas, 'GET', `/competitions`)).statusCode).toBe(403);
    const d = await driver('forare-a');
    for (const extra of [{ status: 'betald' }, { reservedUntil: '2099-01-01' }, { buyIn: 1 }, { userId: adminId }]) {
      expect((await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, { ...signup(), ...extra })).statusCode).toBe(400);
    }
    // Inte heller direkt i databasen kan en anmälan börja som betald.
    await expect(ctx.sql`INSERT INTO competition_entries (competition_id, user_id, alias, car_make, car_model, reg_plate_enc, buy_in_ore, status, decided_by)
      VALUES (${id}, ${d.id}, 'Hemlig', 'A', 'B', '\\x00', 0, 'betald', ${adminId})`).rejects.toThrow(/reservation/);
  });

  it('anmälan reserverar en plats i exakt fem minuter och ger en betalningskod', async () => {
    const id = await create();
    const d = await driver('forare-b');
    const r = await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, signup());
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
    expect((await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, signup())).statusCode).toBe(409);
  });

  it('crew godkänner eller nekar via QR-koden; ingen kan godkänna sig själv', async () => {
    const id = await create({ buyIn: 300, serviceFeePercent: 10 });
    const a = await driver('forare-c');
    const b = await driver('forare-d');
    const codeA = (await call(ctx, a.auth, 'POST', `/competitions/${id}/entries`, signup())).json().entry.paymentCode;
    const codeB = (await call(ctx, b.auth, 'POST', `/competitions/${id}/entries`, { ...signup(), regPlate: 'XYZ 999' })).json().entry.paymentCode;

    // Föraren kan inte skanna eller godkänna.
    expect((await call(ctx, a.auth, 'POST', '/competitions/scan', { code: codeA })).statusCode).toBe(403);
    const scan = await call(ctx, admin, 'POST', '/competitions/scan', { code: codeA });
    expect(scan.statusCode, scan.body).toBe(200);
    const entry = scan.json().entry;
    expect(entry).toMatchObject({ carMake: 'Volvo', regPlate: 'ABC123', status: 'reserverad' });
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
    const own = (await call(ctx, cd, 'POST', `/competitions/${id}/entries`, signup())).json().entry;
    expect((await call(ctx, cd, 'POST', `/competitions/entries/${own.id}/decision`, { decision: 'godkann' })).statusCode).toBe(403);
    await expect(ctx.sql`UPDATE competition_entries SET status = 'betald', decided_by = ${crewDriver} WHERE id = ${own.id}`).rejects.toThrow();
    const [log] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('tavling.betalning_godkand', 'tavling.betalning_nekad')`;
    expect(log!.n).toBe(2);
  });

  it('efter fem minuter utan betalning är platsen släppt och kan inte godkännas', async () => {
    const id = await create({ maxEntries: 1 });
    const a = await driver('forare-e');
    const b = await driver('forare-f');
    const ea = (await call(ctx, a.auth, 'POST', `/competitions/${id}/entries`, signup())).json().entry;
    // Fullt
    const full = await call(ctx, b.auth, 'POST', `/competitions/${id}/entries`, signup());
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
    expect((await call(ctx, b.auth, 'POST', `/competitions/${id}/entries`, signup())).statusCode).toBe(201);
    // Städjobbet markerar den gamla reservationen.
    // (Nya anmälningar och städjobbet markerar den gamla reservationen.)
    const { expireReservations } = await import('../src/routes/competitions');
    await expireReservations(ctx.app);
    const [st] = await ctx.sql<{ status: string }[]>`SELECT status FROM competition_entries WHERE id = ${ea.id}`;
    expect(st!.status).toBe('utgangen');
  });

  it('två förare som tar sista platsen samtidigt: bara en får den', async () => {
    const id = await create({ maxEntries: 1 });
    const ds = await Promise.all(['samtidig-1', 'samtidig-2', 'samtidig-3'].map(driver));
    const res = await Promise.all(ds.map((d) => call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, signup())));
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(res.filter((r) => r.statusCode === 409)).toHaveLength(2);
  });

  it('stängd anmälan tar inte emot nya, och avslutade event syns kvar med slutresultatet', async () => {
    const id = await create();
    const d = await driver('forare-g');
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'stangd' })).statusCode).toBe(200);
    expect((await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, signup())).statusCode).toBe(409);
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'avslutad' })).statusCode).toBe(200);
    expect((await call(ctx, d.auth, 'GET', `/competitions/${id}`)).json().competition.status).toBe('avslutad');
    expect((await call(ctx, d.auth, 'GET', `/competitions/${id}/board`)).statusCode).toBe(200);
    // Avslutad tävling tar inte emot anmälningar.
    expect((await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, signup())).statusCode).toBe(409);
  });

  it('föraren kan släppa sin reservation', async () => {
    const id = await create({ maxEntries: 1 });
    const d = await driver('forare-h');
    await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, signup());
    expect((await call(ctx, d.auth, 'DELETE', `/competitions/${id}/entries/mine`)).statusCode).toBe(200);
    expect((await call(ctx, d.auth, 'GET', `/competitions/${id}`)).json().competition.spotsLeft).toBe(1);
  });
});

/** Anmäler och betalar: föraren reserverar, crew godkänner. */
async function paidDriver(compId: string, name: string, roles: ('forare' | 'administrator')[] = ['forare']) {
  const id = await makeUser(ctx, name, { roles });
  const auth = await sessionFor(ctx, id);
  const r = await call(ctx, auth, 'POST', `/competitions/${compId}/entries`, car);
  expect(r.statusCode, r.body).toBe(201);
  const entryId = r.json().entry.id as string;
  expect((await call(ctx, admin, 'POST', `/competitions/entries/${entryId}/decision`, { decision: 'godkann' })).statusCode).toBe(200);
  return { id, auth, entryId, alias: name.toUpperCase() };
}
interface Side { entryId: string; alias: string; car: string; mine: boolean }
interface BoardMatch { id: string; position: number; bye: boolean; winner: 'a' | 'b' | null; a: Side | null; b: Side | null }
interface Board {
  format: string; drawn: boolean; finished: boolean;
  rounds: { round: number; name: string; matches: BoardMatch[] }[];
  leaderboard: { place: number; alias: string; wins: number; losses: number; points: number; status: string | null; mine: boolean }[];
}
const board = async (id: string, who: Auth = admin) => (await call(ctx, who, 'GET', `/competitions/${id}/board`)).json() as Board;
const result = (matchId: string, body: Record<string, unknown>, who: Auth = admin) =>
  call(ctx, who, 'POST', `/competitions/matches/${matchId}/result`, body);

describe('Alias', () => {
  it('förare anmäler sig under kontots alias; ett alias som skickas med avvisas', async () => {
    const id = await create();
    const d = await driver('nattugglan');
    expect((await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, { ...car, alias: 'Annat namn' })).statusCode).toBe(400);
    const r = await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, car);
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().entry.alias).toBe('NATTUGGLAN');
    // Byter föraren alias syns det nya överallt.
    expect((await call(ctx, d.auth, 'PATCH', '/me/profile', { displayName: 'Gatlyktan' })).statusCode).toBe(200);
    expect((await call(ctx, d.auth, 'GET', `/competitions/${id}`)).json().myEntry.alias).toBe('Gatlyktan');
  });

  it('aliaset är unikt och får inte vara användarnamnet', async () => {
    const d = await driver('unik-alias');
    const other = await driver('annan-alias');
    expect((await call(ctx, other.auth, 'PATCH', '/me/profile', { displayName: 'Spökbilen' })).statusCode).toBe(200);
    const taken = await call(ctx, d.auth, 'PATCH', '/me/profile', { displayName: 'spökbilen' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().message).toMatch(/redan taget/);
    for (const a of ['unik-alias', 'Unik Alias', 'unik.alias']) {
      const r = await call(ctx, d.auth, 'PATCH', '/me/profile', { displayName: a });
      expect(r.statusCode, a).toBe(400);
    }
    expect((await call(ctx, d.auth, 'PATCH', '/me/profile', { displayName: '<b>x</b>' })).statusCode).toBe(400);
    expect((await call(ctx, d.auth, 'PATCH', '/me/profile', { displayName: 'x' })).statusCode).toBe(400);
  });

  it('crew och leaderboard ser bara alias – aldrig konto eller reg.nr för andra', async () => {
    const id = await create();
    const p = await paidDriver(id, 'hemlig-person');
    await asSuperuser((tx) => tx`UPDATE user_profiles SET display_name = 'Skuggan' WHERE user_id = ${p.id}`);
    const crewView = (await call(ctx, admin, 'GET', `/competitions/${id}/entries`)).body;
    expect(crewView).toContain('Skuggan');
    expect(crewView).not.toMatch(/hemlig-person|"username"|"userId"/);
    expect(crewView).not.toContain(p.id);
    const other = await driver('tittare');
    const seen = (await call(ctx, other.auth, 'GET', `/competitions/${id}/board`)).body;
    expect(seen).toContain('Skuggan');
    expect(seen).not.toMatch(/hemlig-person|ABC123|userId|username/);
    expect(seen).not.toContain(p.id);
    expect((await board(id, p.auth)).leaderboard[0]!.mine).toBe(true);
    expect((await board(id, other.auth)).leaderboard[0]!.mine).toBe(false);
  });
});

describe('Utslagsträd', () => {
  it('lottas med frironder, resultat förs vidare och leaderboarden visar vinnaren', async () => {
    const id = await create();
    const drivers = [];
    for (const n of ['ko-1', 'ko-2', 'ko-3', 'ko-4']) drivers.push(await paidDriver(id, n));
    drivers.push(await paidDriver(id, 'ko-5'));

    // Lottning kräver stängd anmälan och crew.
    expect((await call(ctx, admin, 'POST', `/competitions/${id}/draw`)).statusCode).toBe(409);
    await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'stangd' });
    expect((await call(ctx, drivers[0]!.auth, 'POST', `/competitions/${id}/draw`)).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', `/competitions/${id}/draw`)).statusCode).toBe(200);
    expect((await call(ctx, admin, 'POST', `/competitions/${id}/draw`)).statusCode).toBe(409);

    // 5 förare → träd för 8: 4 heat i första omgången varav 3 frironder, sedan semifinal och final.
    let b = await board(id);
    expect(b.rounds.map((r) => [r.name, r.matches.length])).toEqual([['Kvartsfinal', 4], ['Semifinal', 2], ['Final', 1]]);
    expect(b.rounds[0]!.matches.filter((m) => m.bye)).toHaveLength(3);
    // Frironderna har redan gått vidare: semifinalerna har tre förare, den fjärde väntar på heat 1.
    const semis = b.rounds[1]!.matches;
    expect(semis[0]!.a).toBeNull();
    expect([semis[0]!.b, semis[1]!.a, semis[1]!.b].every(Boolean)).toBe(true);

    // Gör om lottningen innan några resultat: tillåtet.
    expect((await call(ctx, admin, 'DELETE', `/competitions/${id}/draw`)).statusCode).toBe(200);
    expect((await call(ctx, admin, 'POST', `/competitions/${id}/draw`)).statusCode).toBe(200);
    b = await board(id);

    // Förare kan inte föra in resultat. Crew som själv kör i heatet kan inte heller – inte ens i databasen.
    const all = b.rounds.flatMap((r) => r.matches);
    const first = all.find((m) => !m.bye && m.a && m.b)!;
    expect((await result(first.id, { winner: 'a' }, drivers[0]!.auth)).statusCode).toBe(403);
    // Ett heat utan två förare kan inte avgöras.
    const waiting = b.rounds[2]!.matches[0]!;
    expect((await result(waiting.id, { winner: 'a' }, admin)).statusCode).toBe(409);

    // Kör hela trädet: A vinner varje heat, med poäng.
    const r1 = await result(first.id, { winner: 'a', scoreA: 8.5, scoreB: 7 });
    expect(r1.statusCode, r1.body).toBe(200);
    b = await board(id);
    for (const m of b.rounds[1]!.matches) expect((await result(m.id, { winner: 'a' })).statusCode).toBe(200);
    // Första omgångens resultat kan inte ändras när semifinalen är avgjord.
    expect((await result(first.id, { winner: 'b' })).statusCode).toBe(409);
    // Poängen kan rättas så länge vinnaren är densamma.
    expect((await result(first.id, { winner: 'a', scoreA: 9, scoreB: 7 })).statusCode).toBe(200);
    b = await board(id);
    const final = b.rounds[2]!.matches[0]!;
    expect(final.a && final.b).toBeTruthy();
    expect((await result(final.id, { winner: 'b' })).statusCode).toBe(200);

    b = await board(id);
    expect(b.finished).toBe(true);
    const lb = b.leaderboard;
    expect(lb[0]).toMatchObject({ place: 1, alias: final.b!.alias, status: 'Vinnare' });
    expect(lb[1]).toMatchObject({ place: 2, alias: final.a!.alias, status: 'Ute i final' });
    expect(lb.filter((r) => r.place === 3)).toHaveLength(2);
    expect(lb.filter((r) => r.status === 'Ute i semifinal')).toHaveLength(2);
    expect(lb.at(-1)).toMatchObject({ place: 5, status: 'Ute i kvartsfinal' });

    // Låst efter lottning och resultat.
    expect((await call(ctx, admin, 'DELETE', `/competitions/${id}/draw`)).statusCode).toBe(409);
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'oppen' })).statusCode).toBe(409);
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { format: 'lottning' })).statusCode).toBe(409);
    await expect(ctx.sql`DELETE FROM competition_matches WHERE id = ${final.id}`).rejects.toThrow(/resultat/);
    await expect(ctx.sql`UPDATE competition_matches SET winner = 'b', entry_b = NULL, recorded_by = ${adminId} WHERE id = ${first.id}`).rejects.toThrow();
    // Avslutad tävling är låst.
    await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'avslutad' });
    expect((await result(final.id, { winner: 'a' })).statusCode).toBe(409);
    const [log] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action = 'tavling.resultat'`;
    expect(log!.n).toBeGreaterThanOrEqual(5);
  });
});

describe('Jäv', () => {
  it('crew som själv kör kan inte föra in resultat i sitt eget heat – inte ens direkt i databasen', async () => {
    const id = await create();
    const crewDriver = await paidDriver(id, 'jav-crew', ['administrator', 'forare']);
    await paidDriver(id, 'jav-motstandare');
    await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'stangd' });
    await call(ctx, admin, 'POST', `/competitions/${id}/draw`);
    const m = (await board(id)).rounds[0]!.matches[0]!;
    expect(m.a && m.b).toBeTruthy();
    const r = await result(m.id, { winner: 'a' }, crewDriver.auth);
    expect(r.statusCode).toBe(403);
    await expect(ctx.sql`UPDATE competition_matches SET winner = 'a', recorded_by = ${crewDriver.id} WHERE id = ${m.id}`).rejects.toThrow(/själv kör/);
    await expect(ctx.sql`UPDATE competition_matches SET winner = 'a', recorded_by = NULL WHERE id = ${m.id}`).rejects.toThrow(/själv kör/);
    // En annan i crew kan.
    expect((await result(m.id, { winner: 'a' })).statusCode).toBe(200);
  });
});

describe('Lottade par', () => {
  it('lottar en omgång i taget, friplatsen roterar och leaderboarden räknar vinster', async () => {
    const id = await create({ format: 'lottning' });
    const ds = [];
    for (const n of ['par-1', 'par-2', 'par-3', 'par-4', 'par-5']) ds.push(await paidDriver(id, n));
    await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'stangd' });
    expect((await call(ctx, admin, 'POST', `/competitions/${id}/draw`)).json().round).toBe(1);
    let b = await board(id);
    expect(b.format).toBe('lottning');
    const round1 = b.rounds[0]!.matches;
    expect(round1).toHaveLength(3);
    const bye1 = round1.find((m) => m.bye)!.a!.entryId;
    // Alla fem är med exakt en gång.
    const ids = round1.flatMap((m) => [m.a?.entryId, m.b?.entryId]).filter(Boolean);
    expect(new Set(ids).size).toBe(5);

    // Nästa omgång först när alla resultat är inne.
    expect((await call(ctx, admin, 'POST', `/competitions/${id}/draw`)).statusCode).toBe(409);
    for (const m of round1.filter((x) => !x.bye)) expect((await result(m.id, { winner: 'a', scoreA: 10, scoreB: 5 })).statusCode).toBe(200);
    expect((await call(ctx, admin, 'POST', `/competitions/${id}/draw`)).json().round).toBe(2);
    b = await board(id);
    const round2 = b.rounds[1]!.matches;
    expect(round2.find((m) => m.bye)!.a!.entryId).not.toBe(bye1);
    // Ingen möter samma förare igen när det går att undvika.
    const pairs1 = new Set(round1.filter((m) => !m.bye).map((m) => [m.a!.entryId, m.b!.entryId].sort().join()));
    for (const m of round2.filter((x) => !x.bye)) expect(pairs1.has([m.a!.entryId, m.b!.entryId].sort().join())).toBe(false);

    // Omgång 2 kan göras om innan resultat; omgång 1 med resultat finns kvar.
    expect((await call(ctx, admin, 'DELETE', `/competitions/${id}/draw`)).statusCode).toBe(200);
    b = await board(id);
    expect(b.rounds).toHaveLength(1);
    expect((await call(ctx, admin, 'DELETE', `/competitions/${id}/draw`)).statusCode).toBe(409);

    // Leaderboard: vinnarna (2 vinster med frironden räknad som vinst för en av dem) överst.
    const lb = b.leaderboard;
    expect(lb.filter((r) => r.wins === 1)).toHaveLength(3);
    expect(lb.filter((r) => r.wins === 0)).toHaveLength(2);
    expect(lb[0]!.place).toBe(1);
    // 100 poäng per vinst.
    expect(lb.filter((r) => r.wins === 1).every((r) => r.points === 100)).toBe(true);
    expect(lb.find((r) => r.wins === 0)!.points).toBe(0);
    // Rätta ett resultat (ta bort det) i lottade par.
    const m0 = round1.find((m) => !m.bye)!;
    expect((await result(m0.id, { winner: null })).statusCode).toBe(200);
    expect((await board(id)).rounds[0]!.matches.find((m) => m.id === m0.id)!.winner).toBeNull();
  });
});

describe('Årets leaderboard', () => {
  it('summerar 100 poäng per vinst från årets tävlingar, per alias', async () => {
    const before = (await call(ctx, admin, 'GET', '/competitions/season')).json();
    const id1 = await create();
    const a = await paidDriver(id1, 'ars-a');
    const b = await paidDriver(id1, 'ars-b');
    await call(ctx, admin, 'PATCH', `/competitions/${id1}`, { status: 'stangd' });
    await call(ctx, admin, 'POST', `/competitions/${id1}/draw`);
    const m1 = (await board(id1)).rounds[0]!.matches[0]!;
    await result(m1.id, { winner: m1.a!.entryId === a.entryId ? 'a' : 'b' });

    const id2 = await create({ format: 'lottning' });
    const a2 = await call(ctx, a.auth, 'POST', `/competitions/${id2}/entries`, car);
    const b2 = await call(ctx, b.auth, 'POST', `/competitions/${id2}/entries`, car);
    for (const r of [a2, b2]) await call(ctx, admin, 'POST', `/competitions/entries/${r.json().entry.id}/decision`, { decision: 'godkann' });
    await call(ctx, admin, 'PATCH', `/competitions/${id2}`, { status: 'stangd' });
    await call(ctx, admin, 'POST', `/competitions/${id2}/draw`);
    const m2 = (await board(id2)).rounds[0]!.matches[0]!;
    await result(m2.id, { winner: m2.a!.entryId === a2.json().entry.id ? 'b' : 'a' }); // b vinner
    await call(ctx, admin, 'PATCH', `/competitions/${id2}`, { status: 'avslutad' });

    const s = (await call(ctx, a.auth, 'GET', '/competitions/season')).json();
    expect(s.competitions).toBe(before.competitions + 2);
    const rowA = s.leaderboard.find((r: { alias: string }) => r.alias === 'ARS-A');
    const rowB = s.leaderboard.find((r: { alias: string }) => r.alias === 'ARS-B');
    expect(rowA).toMatchObject({ points: 100, wins: 1, competitions: 2, titles: 1, mine: true });
    expect(rowB).toMatchObject({ points: 100, wins: 1, competitions: 2, titles: 1, mine: false });
    expect(rowA.place).toBe(rowB.place);
    expect(JSON.stringify(s)).not.toMatch(/userId|username|ABC123/);
    // Ett annat år är tomt; ogiltigt år avvisas; BAS ser ingenting.
    expect((await call(ctx, a.auth, 'GET', '/competitions/season?year=2001')).json().leaderboard).toEqual([]);
    expect((await call(ctx, a.auth, 'GET', '/competitions/season?year=abc')).statusCode).toBe(400);
    const bas = await sessionFor(ctx, await makeUser(ctx, 'ars-bas', { verified: true }));
    expect((await call(ctx, bas, 'GET', '/competitions/season')).statusCode).toBe(403);
  });
});

describe('Tävlingens infokanal', () => {
  type Ch = { id: string; name: string; canRead: boolean; canWrite: boolean };
  const channel = async (auth: Auth, compName: string) => {
    const cats = (await call(ctx, auth, 'GET', '/channels')).json().categories as { name: string; channels: Ch[] }[];
    return cats.find((c) => c.name === 'TÄVLINGAR')?.channels.find((c) => c.name === compName) ?? null;
  };

  it('betalda förare läser, admin skriver; förare och publik bara om admin kryssar i det', async () => {
    const id = await create({ name: 'Infotävling' });
    const paid = await paidDriver(id, 'info-betald');
    const reserved = await driver('info-reserverad');
    expect((await call(ctx, reserved.auth, 'POST', `/competitions/${id}/entries`, car)).statusCode).toBe(201);
    const other = await driver('info-annan-forare');
    const publik = await sessionFor(ctx, await makeUser(ctx, 'info-publik', { roles: ['kvallslista'] }));
    const sasong = await sessionFor(ctx, await makeUser(ctx, 'info-sasong', { roles: ['sasongslista'] }));
    const mod = await sessionFor(ctx, await makeUser(ctx, 'info-mod', { roles: ['moderator'] }));

    expect(await channel(admin, 'Infotävling')).toMatchObject({ canRead: true, canWrite: true });
    expect(await channel(paid.auth, 'Infotävling')).toMatchObject({ canRead: true, canWrite: false });
    expect((await call(ctx, paid.auth, 'GET', `/competitions/${id}`)).json().channelId).toBe((await channel(paid.auth, 'Infotävling'))!.id);
    // En reservation som inte är betald räcker inte.
    expect(await channel(reserved.auth, 'Infotävling')).toBeNull();
    expect((await call(ctx, reserved.auth, 'GET', `/competitions/${id}`)).json().channelId).toBeNull();
    for (const a of [other.auth, publik, sasong, mod]) expect(await channel(a, 'Infotävling')).toBeNull();

    // Förarna får aldrig tävlingens info. Valet finns inte.
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { infoToDrivers: true })).statusCode).toBe(400);

    // Även publiken. Förarna fortfarande inte.
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { infoToPublic: true })).statusCode).toBe(200);
    for (const a of [publik, sasong]) expect(await channel(a, 'Infotävling')).toMatchObject({ canRead: true, canWrite: false });
    for (const a of [mod, other.auth]) expect(await channel(a, 'Infotävling')).toBeNull();

    // Av igen: bara de betalda och admin är kvar.
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { infoToPublic: false })).statusCode).toBe(200);
    for (const a of [other.auth, publik, sasong]) expect(await channel(a, 'Infotävling')).toBeNull();
    expect(await channel(paid.auth, 'Infotävling')).toMatchObject({ canRead: true });

    // Kanalen följer tävlingens namn.
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { name: 'Infotävling 2' })).statusCode).toBe(200);
    expect(await channel(paid.auth, 'Infotävling 2')).not.toBeNull();
    // Och den kan inte flyttas till en annan tävling.
    const otherComp = await create({ name: 'Annan' });
    await expect(ctx.sql`UPDATE channels SET competition_id = ${otherComp} WHERE competition_id = ${id}`).rejects.toThrow(/tävling/);
  });

  it('kan väljas redan när tävlingen skapas', async () => {
    const id = await create({ name: 'Öppen info', infoToPublic: true });
    const c = (await call(ctx, admin, 'GET', `/competitions/${id}`)).json().competition;
    expect(c).toMatchObject({ infoToPublic: true });
    expect(c).not.toHaveProperty('infoToDrivers');
    const p = await sessionFor(ctx, await makeUser(ctx, 'info-publik-2', { roles: ['kvallslista'] }));
    expect(await channel(p, 'Öppen info')).toMatchObject({ canRead: true, canWrite: false });
    expect(await channel((await driver('info-forare-2')).auth, 'Öppen info')).toBeNull();
  });

  it('när tävlingen avslutas försvinner deltagarnas och publikens åtkomst, administratörerna har kvar kanalen', async () => {
    const id = await create({ name: 'Slutinfo', infoToPublic: true });
    const d = await driver('slut-forare');
    const e = await call(ctx, d.auth, 'POST', `/competitions/${id}/entries`, car);
    expect((await call(ctx, admin, 'POST', `/competitions/entries/${e.json().entry.id}/decision`, { decision: 'godkann' })).statusCode).toBe(200);
    const p = await sessionFor(ctx, await makeUser(ctx, 'slut-publik', { roles: ['sasongslista'] }));
    expect(await channel(d.auth, 'Slutinfo')).toMatchObject({ canRead: true });
    expect(await channel(p, 'Slutinfo')).toMatchObject({ canRead: true });

    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'stangd' })).statusCode).toBe(200);
    expect((await call(ctx, admin, 'PATCH', `/competitions/${id}`, { status: 'avslutad' })).statusCode).toBe(200);
    expect(await channel(d.auth, 'Slutinfo')).toBeNull();
    expect(await channel(p, 'Slutinfo')).toBeNull();
    expect(await channel(admin, 'Slutinfo')).toMatchObject({ canRead: true, canWrite: true });
    // Rollen FÖRARE finns kvar: den ges och tas bort av en administratör.
    expect((await activeRoles(ctx, d.id))).toContain('forare');
  });
});
