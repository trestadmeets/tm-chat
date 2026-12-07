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
    const bas = await chatLogin(await makeUser(ctx, 'rumkoll', { verified: true }));
    const room = rooms.get('Fordonsfrågor')!;
    const state = (await mx(bas.token, 'GET', `/rooms/${encodeURIComponent(room)}/state`)).json as unknown as { type: string; content: Record<string, unknown> }[];
    expect(state.find((e) => e.type === 'm.room.encryption')?.content.algorithm).toBe('m.megolm.v1.aes-sha2');
    expect(state.find((e) => e.type === 'm.room.history_visibility')?.content.history_visibility).toBe('joined');
    expect(state.find((e) => e.type === 'm.room.join_rules')?.content.join_rule).toBe('invite');
  });

  it('inte verifierad på plats: ingen chatt, inga kanaler, inga samtal – oavsett vad klienten skickar', async () => {
    const id = await makeUser(ctx, 'overifierad');
    const auth = await sessionFor(ctx, id);
    const other = await makeUser(ctx, 'verifierad-granne', { verified: true });
    for (const [method, url, body] of [
      ['POST', '/matrix/login', undefined], ['GET', '/matrix/members', undefined], ['GET', '/channels', undefined],
      ['GET', '/conversations', undefined], ['GET', '/conversations/people', undefined],
      ['POST', '/conversations/dm', { userId: other }], ['POST', '/conversations/groups', { name: 'X', memberIds: [other] }],
    ] as const) {
      expect((await call(ctx, auth, method, url, body)).statusCode, `${method} ${url}`).toBe(403);
    }
    const session = (await call(ctx, auth, 'GET', '/auth/session')).json();
    expect(session.permissions).toEqual([]);
    expect(session.verification).toBe('ej_verifierad');
    // Inte ens databasen ger något: inga kanaler, och ingen kan lägga till personen i ett samtal.
    expect(await ctx.sql`SELECT * FROM user_channel_access(${id})`).toHaveLength(0);
    const dm = (await call(ctx, await sessionFor(ctx, other), 'POST', '/conversations/dm', { userId: id }));
    expect(dm.statusCode).toBe(400);
    // Inte heller ett individuellt undantag från en administratör öppnar en kanal.
    const ch = (await ctx.sql<{ id: string }[]>`SELECT id FROM channels WHERE name = 'Fordonsfrågor'`)[0]!.id;
    await ctx.sql`INSERT INTO channel_user_access (channel_id, user_id, effect, can_read, can_write, granted_by) VALUES (${ch}, ${id}, 'allow', true, true, ${ctx.superadminId})`;
    expect(await ctx.sql`SELECT * FROM user_channel_access(${id})`).toHaveLength(0);
    // Personen syns inte heller som någon man kan skriva till.
    const people = (await call(ctx, await sessionFor(ctx, other), 'GET', '/conversations/people?q=overifierad')).json().people;
    expect(people).toHaveLength(0);
  });

  it('QR-koden: bara för den som väntar på verifiering, signerad, tidsbegränsad, och den verifierar ingen', async () => {
    const id = await makeUser(ctx, 'qrperson');
    const auth = await sessionFor(ctx, id);
    const r = await call(ctx, auth, 'GET', '/me/id-code');
    expect(r.statusCode, r.body).toBe(200);
    const { code } = r.json();
    const admin = await sessionFor(ctx, ctx.superadminId);
    // Bara den som får hantera verifieringar kan slå upp koden.
    const someone = await sessionFor(ctx, await makeUser(ctx, 'nyfiken', { roles: ['forare'] }));
    expect((await call(ctx, someone, 'POST', '/admin/verifications/scan', { code })).statusCode).toBe(403);
    expect((await call(ctx, auth, 'POST', '/admin/verifications/scan', { code })).statusCode).toBe(403);
    const scan = await call(ctx, admin, 'POST', '/admin/verifications/scan', { code });
    expect(scan.statusCode, scan.body).toBe(200);
    expect(scan.json().user.id).toBe(id);
    // Skanningen ändrar ingenting.
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM user_verifications WHERE user_id = ${id}`)[0]!.status).toBe('ej_verifierad');
    // Förfalskad kod: annat användar-id med samma signatur, eller förlängd giltighet.
    const [pre, , exp, sig] = code.split('.');
    expect((await call(ctx, admin, 'POST', '/admin/verifications/scan', { code: `${pre}.${ctx.superadminId}.${exp}.${sig}` })).statusCode).toBe(400);
    expect((await call(ctx, admin, 'POST', '/admin/verifications/scan', { code: `${pre}.${id}.${Number(exp) + 3600}.${sig}` })).statusCode).toBe(400);
    // Utgången kod
    const { issueIdCode } = await import('../src/services/idcode');
    const old = issueIdCode(ctx.deps.config.APP_ENCRYPTION_KEY, id, Date.now() - 10 * 60_000).code;
    expect((await call(ctx, admin, 'POST', '/admin/verifications/scan', { code: old })).statusCode).toBe(400);
    // Verifierade får ingen kod.
    expect((await call(ctx, await sessionFor(ctx, ctx.superadminId), 'GET', '/me/id-code')).statusCode).toBe(409);
    const [log] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action = 'verifiering.qr_skannad' AND target_user_id = ${id}`;
    expect(log!.n).toBe(1);
    // Efter verifiering på plats: tillgång direkt.
    expect((await call(ctx, admin, 'POST', `/admin/users/${id}/verification`, { action: 'verifiera', note: 'Träffades på plats' })).statusCode).toBe(200);
    expect((await call(ctx, auth, 'GET', '/channels')).statusCode).toBe(200);
  });

  it('verifierad utan roller kommer bara in i ALLMÄNT-kanalerna', async () => {
    const bas = await chatLogin(await makeUser(ctx, 'basperson', { verified: true }));
    const j = await joined(bas.token);
    expect(j.has(rooms.get('Fordonsfrågor')!)).toBe(true);
    expect(j.has(rooms.get('Köp och sälj')!)).toBe(true);
    for (const n of ['Förarlista', 'Intern information', 'Kvällslista', 'Säsongslista', 'Administratörschatt', 'Moderatorchatt']) {
      expect(j.has(rooms.get(n)!), n).toBe(false);
    }
    expect(await level(bas.token, rooms.get('Fordonsfrågor')!, bas.mxid)).toBe(LEVEL.write);
  });

  it('verifierad FÖRARE får Förarlista, och återkallad verifiering tar bort den direkt', async () => {
    const id = await makeUser(ctx, 'forare1', { roles: ['forare'] });
    const driver = await chatLogin(id);
    expect((await joined(driver.token)).has(rooms.get('Förarlista')!)).toBe(true);
    const admin = await sessionFor(ctx, ctx.superadminId);
    const r = await call(ctx, admin, 'POST', `/admin/users/${id}/verification`, { action: 'aterkalla', note: 'Test' });
    expect(r.statusCode, r.body).toBe(200);
    await ctx.deps.matrix!.reconcileUser(id);
    // Utan verifiering finns ingen chatt alls: enheterna loggas ut och personen lämnar alla rum.
    expect((await mx(driver.token, 'GET', '/account/whoami')).status).toBe(401);
    expect((await call(ctx, driver.auth, 'POST', '/matrix/login')).statusCode).toBe(403);
    const watcher = await chatLogin(await makeUser(ctx, 'forarvakt', { roles: ['forare'] }));
    for (const n of ['Förarlista', 'Fordonsfrågor']) {
      const members = (await mx(watcher.token, 'GET', `/rooms/${encodeURIComponent(rooms.get(n)!)}/joined_members`)).json.joined as Record<string, unknown>;
      expect(Object.keys(members), n).not.toContain(driver.mxid);
    }
  });

  it('tävlingens infokanal: betald förare kommer in i det krypterade rummet och kan bara läsa', async () => {
    await ctx.deps.redis.flushdb();
    const adminId = await makeUser(ctx, 'tavlingsadmin', { roles: ['administrator'] });
    const crew = await sessionFor(ctx, adminId);
    const c = await call(ctx, crew, 'POST', '/competitions', { name: 'Chattävling', buyIn: 100, serviceFeePercent: 0 });
    expect(c.statusCode, c.body).toBe(201);
    const [ch] = await ctx.sql<{ matrixRoomId: string | null }[]>`SELECT matrix_room_id FROM channels WHERE competition_id = ${c.json().id}`;
    expect(ch!.matrixRoomId).toBeTruthy();
    const room = ch!.matrixRoomId!;

    const id = await makeUser(ctx, 'tavlingsforare', { roles: ['forare'] });
    const driver = await chatLogin(id);
    expect((await joined(driver.token)).has(room)).toBe(false);
    const e = await call(ctx, driver.auth, 'POST', `/competitions/${c.json().id}/entries`, { carMake: 'Saab', carModel: '900', regPlate: 'ABC123' });
    expect((await call(ctx, crew, 'POST', `/competitions/entries/${e.json().entry.id}/decision`, { decision: 'godkann' })).statusCode).toBe(200);
    await ctx.deps.matrix!.reconcileUser(id);
    expect((await joined(driver.token)).has(room)).toBe(true);
    expect(await level(driver.token, room, driver.mxid)).toBe(LEVEL.read);
    const send = await mx(driver.token, 'PUT', `/rooms/${encodeURIComponent(room)}/send/m.room.message/t1`, { msgtype: 'm.text', body: 'hej' });
    expect(send.status).toBe(403);

    // Andra förare kommer aldrig in, inte ens när publiken får kanalen.
    const otherId = await makeUser(ctx, 'tavlingsforare2', { roles: ['forare'] });
    const other = await chatLogin(otherId);
    expect((await call(ctx, crew, 'PATCH', `/competitions/${c.json().id}`, { infoToPublic: true })).statusCode).toBe(200);
    await ctx.deps.matrix!.reconcileUser(otherId);
    expect((await joined(other.token)).has(room)).toBe(false);
    expect((await joined(driver.token)).has(room)).toBe(true);

    // När tävlingen avslutas åker deltagaren ut ur rummet.
    expect((await call(ctx, crew, 'PATCH', `/competitions/${c.json().id}`, { status: 'stangd' })).statusCode).toBe(200);
    expect((await call(ctx, crew, 'PATCH', `/competitions/${c.json().id}`, { status: 'avslutad' })).statusCode).toBe(200);
    await ctx.deps.matrix!.reconcileUser(id);
    expect((await joined(driver.token)).has(room)).toBe(false);
  });

  it('läsrättighet utan skrivrätt: förare kan läsa men inte skriva i Intern information', async () => {
    const driver = await chatLogin(await makeUser(ctx, 'forare2', { roles: ['forare'] }));
    const room = rooms.get('Intern information')!;
    expect((await joined(driver.token)).has(room)).toBe(true);
    expect(await level(driver.token, room, driver.mxid)).toBe(LEVEL.read);
    const send = await mx(driver.token, 'PUT', `/rooms/${encodeURIComponent(room)}/send/m.room.message/t1`, { msgtype: 'm.text', body: 'hej' });
    expect(send.status).toBe(403);
  });

  it('Förarlista, Kvällslista och Säsongslista: rollerna läser, bara administratörer skriver', async () => {
    await ctx.deps.redis.flushdb(); // gränsen för chattinloggningar per minut gäller hela testfilen
    const reader = await chatLogin(await makeUser(ctx, 'listlasare', { roles: ['forare', 'kvallslista', 'sasongslista'] }));
    const adminId = await makeUser(ctx, 'listadmin', { roles: ['administrator'] });
    const admin = await chatLogin(adminId);
    for (const n of ['Förarlista', 'Kvällslista', 'Säsongslista']) {
      const room = rooms.get(n)!;
      expect((await joined(reader.token)).has(room), n).toBe(true);
      expect(await level(reader.token, room, reader.mxid), n).toBe(LEVEL.read);
      // Krypterade händelser, precis som klienten skickar (inget i klartext hamnar på servern).
      const cipher = { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'AwgA', device_id: 'TEST', sender_key: 'x', session_id: 'y' };
      const no = await mx(reader.token, 'PUT', `/rooms/${encodeURIComponent(room)}/send/m.room.encrypted/l-${n.length}`, cipher);
      expect(no.status, n).toBe(403);
      const yes = await mx(admin.token, 'PUT', `/rooms/${encodeURIComponent(room)}/send/m.room.encrypted/a-${n.length}`, cipher);
      expect(yes.status, n).toBe(200);
    }
    // Kanalerna har kvar sina namn
    const names = (await ctx.sql<{ name: string }[]>`SELECT name FROM channels WHERE kind = 'kanal'`).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['Förarlista', 'Kvällslista', 'Säsongslista']));
  });

  it('pingar: servern intygar att bara administratörer får pinga roller och @alla', async () => {
    await ctx.deps.redis.flushdb(); // gränsen för chattinloggningar per minut gäller hela testfilen
    const adminId = await makeUser(ctx, 'pingadmin', { roles: ['administrator'] });
    const admin = await chatLogin(adminId);
    const modId = await makeUser(ctx, 'pingmod', { roles: ['moderator'] });
    const mod = await chatLogin(modId);
    const basId = await makeUser(ctx, 'pingbas', { verified: true });
    const bas = await chatLogin(basId);
    const list = (await call(ctx, bas.auth, 'GET', '/matrix/members')).json().members as { matrixUserId: string; canPingAll: boolean }[];
    const by = (mxid: string) => list.find((m) => m.matrixUserId === mxid)!.canPingAll;
    expect(by(admin.mxid)).toBe(true);
    expect(by(mod.mxid)).toBe(false);
    expect(by(bas.mxid)).toBe(false);
    // Behörigheten kan inte ges till sig själv eller av en moderator
    expect((await call(ctx, mod.auth, 'POST', `/admin/users/${modId}/overrides`, { permission: 'mention.everyone', effect: 'allow' })).statusCode).toBe(403);
    expect((await call(ctx, bas.auth, 'PATCH', '/me/profile', { displayName: 'Alla' })).statusCode).toBe(400);
  });

  it('när admin tar bort FÖRARE åker personen ut ur Förarlista direkt, och övriga rum finns kvar', async () => {
    const id = await makeUser(ctx, 'forare3', { roles: ['forare', 'kvallslista'] });
    const u = await chatLogin(id);
    expect((await joined(u.token)).has(rooms.get('Förarlista')!)).toBe(true);
    const admin = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, admin, 'DELETE', `/admin/users/${id}/roles/forare`, { reason: 'Test' })).statusCode).toBe(200);
    await ctx.deps.matrix!.reconcileUser(id); // väntar in kön; själva synken startades av rolländringen
    const j = await joined(u.token);
    expect(j.has(rooms.get('Förarlista')!)).toBe(false);
    expect(j.has(rooms.get('Kvällslista')!)).toBe(true);
    expect(j.has(rooms.get('Fordonsfrågor')!)).toBe(true);
  });

  it('ingen kan gå förbi Trestad genom att prata direkt med Matrix', async () => {
    const bas = await chatLogin(await makeUser(ctx, 'fuskare', { verified: true }));
    const pub = encodeURIComponent(rooms.get('Fordonsfrågor')!);
    const internal = encodeURIComponent(rooms.get('Förarlista')!);
    // Gå med i en kanal man inte har behörighet till
    expect((await mx(bas.token, 'POST', `/join/${internal}`, {})).status).toBe(403);
    // Skapa egna rum
    expect((await mx(bas.token, 'POST', '/createRoom', { name: 'eget' })).status).toBe(403);
    // Bjuda in någon
    const other = await chatLogin(await makeUser(ctx, 'annan', { verified: true }));
    expect((await mx(bas.token, 'POST', `/rooms/${pub}/invite`, { user_id: other.mxid })).status).toBe(403);
    // Höja sin egen nivå, öppna rummet eller stänga av historikskyddet
    const pl = (await mx(bas.token, 'GET', `/rooms/${pub}/state/m.room.power_levels/`)).json as { users: Record<string, number> };
    expect((await mx(bas.token, 'PUT', `/rooms/${pub}/state/m.room.power_levels/`, { ...pl, users: { ...pl.users, [bas.mxid]: 100 } })).status).toBe(403);
    expect((await mx(bas.token, 'PUT', `/rooms/${pub}/state/m.room.join_rules/`, { join_rule: 'public' })).status).toBe(403);
    expect((await mx(bas.token, 'PUT', `/rooms/${pub}/state/m.room.history_visibility/`, { history_visibility: 'shared' })).status).toBe(403);
    // Fästa meddelanden i en kanal man inte modererar
    expect((await mx(bas.token, 'PUT', `/rooms/${pub}/state/m.room.pinned_events/`, { pinned: ['$x'] })).status).toBe(403);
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
    const watcher = await chatLogin(await makeUser(ctx, 'observator', { verified: true }));
    const members = (await mx(watcher.token, 'GET', `/rooms/${encodeURIComponent(rooms.get('Fordonsfrågor')!)}/joined_members`)).json.joined as Record<string, unknown>;
    expect(Object.keys(members)).not.toContain(u.mxid);
  });

  it('återkallade sessioner loggar också ut chatten', async () => {
    const id = await makeUser(ctx, 'aterkallas', { verified: true });
    const u = await chatLogin(id);
    const admin = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, admin, 'POST', `/admin/users/${id}/sessions/revoke`)).statusCode).toBe(200);
    await ctx.deps.matrix!.logoutDevices(id); // väntar in kön
    expect((await mx(u.token, 'GET', '/account/whoami')).status).toBe(401);
  });

  it('logga ut andra chattenheter kräver lösenord och gäller bara egna enheter', async () => {
    const id = await makeUser(ctx, 'flerenheter', { verified: true });
    const a = await chatLogin(id);
    const b = await chatLogin(id);
    const other = await chatLogin(await makeUser(ctx, 'grannen', { verified: true }));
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
    const u = await chatLogin(await makeUser(ctx, 'borjaom', { verified: true }));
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

  // ─────────── Direktmeddelanden och grupper ───────────
  it('direktmeddelande: bara de två kommer in, och samma DM återanvänds', async () => {
    const a = await chatLogin(await makeUser(ctx, 'dm-a', { verified: true }));
    const bId = await makeUser(ctx, 'dm-b', { verified: true });
    const b = await chatLogin(bId);
    const outsider = await chatLogin(await makeUser(ctx, 'dm-c', { verified: true }));
    const r = await call(ctx, a.auth, 'POST', '/conversations/dm', { userId: bId });
    expect(r.statusCode, r.body).toBe(200);
    const id = r.json().id;
    expect((await call(ctx, a.auth, 'POST', '/conversations/dm', { userId: bId })).json().id).toBe(id);
    const [ch] = await ctx.sql<{ matrixRoomId: string }[]>`SELECT matrix_room_id FROM channels WHERE id = ${id}`;
    const room = ch!.matrixRoomId;
    expect((await joined(a.token)).has(room)).toBe(true);
    expect((await joined(b.token)).has(room)).toBe(true);
    expect((await mx(outsider.token, 'POST', `/join/${encodeURIComponent(room)}`, {})).status).toBe(403);
    const state = (await mx(a.token, 'GET', `/rooms/${encodeURIComponent(room)}/state`)).json as unknown as { type: string; content: Record<string, unknown> }[];
    expect(state.find((e) => e.type === 'm.room.encryption')?.content.algorithm).toBe('m.megolm.v1.aes-sha2');
    // B ser DM:et med A:s namn
    const list = (await call(ctx, b.auth, 'GET', '/conversations')).json().conversations;
    expect(list.find((c: { id: string }) => c.id === id).title).toBe('DM-A');
    // Inget DM med sig själv, och ingen tredje deltagare – inte ens direkt i databasen
    expect((await call(ctx, a.auth, 'POST', '/conversations/dm', { userId: a.auth.userId })).statusCode).toBe(400);
    const outsiderId = (await ctx.sql<{ id: string }[]>`SELECT id FROM users WHERE username = 'dm-c'`)[0]!.id;
    await expect(ctx.sql`INSERT INTO conversation_members (channel_id, user_id) VALUES (${id}, ${outsiderId})`).rejects.toThrow(/två deltagare/);
    // DM kan inte lämnas eller ändras som en grupp
    expect((await call(ctx, a.auth, 'DELETE', `/conversations/${id}/members/${a.auth.userId}`)).statusCode).toBe(403);
    expect((await call(ctx, a.auth, 'POST', `/conversations/${id}/members`, { userIds: [outsiderId] })).statusCode).toBe(403);
  });

  it('meddelandeförfrågan: mottagaren godkänner eller avböjer, och avböjt samtal försvinner för båda', async () => {
    const a = await chatLogin(await makeUser(ctx, 'fr-a', { verified: true }));
    const bId = await makeUser(ctx, 'fr-b', { verified: true });
    const b = await chatLogin(bId);
    const id = (await call(ctx, a.auth, 'POST', '/conversations/dm', { userId: bId })).json().id;
    const room = (await ctx.sql<{ matrixRoomId: string }[]>`SELECT matrix_room_id FROM channels WHERE id = ${id}`)[0]!.matrixRoomId;
    const view = async (auth: typeof a.auth) => (await call(ctx, auth, 'GET', '/conversations')).json().conversations.find((c: { id: string }) => c.id === id);
    // B har en förfrågan och kan redan läsa (rummet), A väntar på svar.
    expect(await view(b.auth)).toMatchObject({ request: true, awaitingReply: false });
    expect(await view(a.auth)).toMatchObject({ request: false, awaitingReply: true });
    expect((await joined(b.token)).has(room)).toBe(true);
    // Avsändaren kan inte svara på sin egen förfrågan, och inga andra heller.
    expect((await call(ctx, a.auth, 'POST', `/conversations/${id}/accept`)).statusCode).toBe(404);
    expect((await call(ctx, a.auth, 'POST', `/conversations/${id}/decline`)).statusCode).toBe(404);
    const c = await chatLogin(await makeUser(ctx, 'fr-c', { verified: true }));
    expect((await call(ctx, c.auth, 'POST', `/conversations/${id}/accept`)).statusCode).toBe(404);
    // Ett godkännande kan inte tas tillbaka, inte ens direkt i databasen.
    expect((await call(ctx, b.auth, 'POST', `/conversations/${id}/accept`)).statusCode).toBe(200);
    expect(await view(b.auth)).toMatchObject({ request: false });
    expect(await view(a.auth)).toMatchObject({ awaitingReply: false });
    await expect(ctx.sql`UPDATE conversation_members SET accepted_at = NULL WHERE channel_id = ${id} AND user_id = ${bId}`).rejects.toThrow(/redan godkänd/);
    expect((await call(ctx, b.auth, 'POST', `/conversations/${id}/decline`)).statusCode).toBe(404);

    // Ny förfrågan från C till B, som avböjs: samtalet försvinner för båda, även i Matrix.
    const id2 = (await call(ctx, c.auth, 'POST', '/conversations/dm', { userId: bId })).json().id;
    const room2 = (await ctx.sql<{ matrixRoomId: string }[]>`SELECT matrix_room_id FROM channels WHERE id = ${id2}`)[0]!.matrixRoomId;
    expect((await call(ctx, b.auth, 'POST', `/conversations/${id2}/decline`)).statusCode).toBe(200);
    expect(await view(b.auth)).toBeDefined(); // det första samtalet finns kvar
    for (const who of [b, c]) {
      const list = (await call(ctx, who.auth, 'GET', '/conversations')).json().conversations;
      expect(list.some((x: { id: string }) => x.id === id2)).toBe(false);
      expect((await joined(who.token)).has(room2)).toBe(false);
    }
    // C kan skicka en ny förfrågan senare, och den är ett nytt samtal.
    const id3 = (await call(ctx, c.auth, 'POST', '/conversations/dm', { userId: bId })).json().id;
    expect(id3).not.toBe(id2);
    // Skriver B själv till C godkänns förfrågan.
    expect((await call(ctx, b.auth, 'POST', '/conversations/dm', { userId: c.auth.userId })).json().id).toBe(id3);
    const list = (await call(ctx, b.auth, 'GET', '/conversations')).json().conversations;
    expect(list.find((x: { id: string }) => x.id === id3).request).toBe(false);
    // Bara mottagaren av ett DM kan vara obekräftad.
    const [g] = await ctx.sql<{ id: string }[]>`INSERT INTO channels (kind, name, created_by) VALUES ('privat_grupp', 'Test', ${ctx.superadminId}) RETURNING id`;
    await expect(ctx.sql`INSERT INTO conversation_members (channel_id, user_id, added_by, accepted_at) VALUES (${g!.id}, ${bId}, ${ctx.superadminId}, NULL)`).rejects.toThrow(/obesvarad förfrågan/);
  });

  it('grupper: bara administratörer skapar, alla verifierade kan gå med i offentliga själva men blir aldrig ägare', async () => {
    const basId = await makeUser(ctx, 'off-bas', { verified: true });
    const bas = await sessionFor(ctx, basId);
    const realMod = await sessionFor(ctx, await makeUser(ctx, 'off-mod', { roles: ['moderator'] }));
    const modId = await makeUser(ctx, 'off-admin', { roles: ['administrator'] });
    const mod = await chatLogin(modId);
    const joinerId = await makeUser(ctx, 'off-ny', { verified: true });
    const joiner = await chatLogin(joinerId);
    const waitingId = await makeUser(ctx, 'off-vantar');
    const waiting = await sessionFor(ctx, waitingId);

    // Varken BAS eller moderatorer kan skapa grupper, privata eller offentliga
    for (const a of [bas, realMod]) {
      expect((await call(ctx, a, 'POST', '/conversations/groups', { name: 'Allas', visibility: 'offentlig', memberIds: [] })).statusCode).toBe(403);
      expect((await call(ctx, a, 'POST', '/conversations/groups', { name: 'Min', memberIds: [joinerId] })).statusCode).toBe(403);
    }
    const priv = await call(ctx, mod.auth, 'POST', '/conversations/groups', { name: 'Min', memberIds: [joinerId] });
    expect(priv.statusCode, priv.body).toBe(201);
    // En privat grupp syns inte i listan och går inte att gå med i
    const extra = await sessionFor(ctx, await makeUser(ctx, 'off-extra', { verified: true }));
    expect((await call(ctx, extra, 'POST', `/conversations/${priv.json().id}/join`)).statusCode).toBe(404);

    const r = await call(ctx, mod.auth, 'POST', '/conversations/groups', { name: 'Kvällsrundan', visibility: 'offentlig', memberIds: [] });
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id as string;
    const room = (await ctx.sql<{ matrixRoomId: string }[]>`SELECT matrix_room_id FROM channels WHERE id = ${id}`)[0]!.matrixRoomId;

    // Den som inte är verifierad ser inga grupper och kan inte gå med
    expect((await call(ctx, waiting, 'GET', '/conversations/public')).statusCode).toBe(403);
    expect((await call(ctx, waiting, 'POST', `/conversations/${id}/join`)).statusCode).toBe(403);

    const list = (await call(ctx, joiner.auth, 'GET', '/conversations/public')).json().groups as { id: string; joined: boolean; memberCount: number }[];
    expect(list.find((g) => g.id === id)).toMatchObject({ joined: false, memberCount: 1 });
    expect((await joined(joiner.token)).has(room)).toBe(false);
    // Går inte att gå med direkt i Matrix
    expect((await mx(joiner.token, 'POST', `/join/${encodeURIComponent(room)}`, {})).status).toBe(403);
    expect((await call(ctx, joiner.auth, 'POST', `/conversations/${id}/join`)).statusCode).toBe(200);
    expect((await joined(joiner.token)).has(room)).toBe(true);
    const [m] = await ctx.sql`SELECT is_owner FROM conversation_members WHERE channel_id = ${id} AND user_id = ${joinerId}`;
    expect(m!.isOwner).toBe(false);
    // En medlem kan inte ändra gruppen, fästa eller göra den privat
    expect((await call(ctx, joiner.auth, 'PATCH', `/conversations/${id}`, { visibility: 'privat' })).statusCode).toBe(403);
    expect((await mx(joiner.token, 'PUT', `/rooms/${encodeURIComponent(room)}/state/m.room.pinned_events/`, { pinned: [] })).status).toBe(403);
    const [log] = await ctx.sql`SELECT 1 FROM audit_log WHERE action = 'grupp.gick_med' AND actor_id = ${joinerId}`;
    expect(log).toBeTruthy();

    // Gruppbild: bara symboler och färger från listan
    expect((await call(ctx, mod.auth, 'PATCH', `/conversations/${id}`, { avatarEmoji: '🏁', avatarColor: 'bla' })).statusCode).toBe(200);
    expect((await call(ctx, mod.auth, 'PATCH', `/conversations/${id}`, { avatarEmoji: '<img>' })).statusCode).toBe(400);
    const mine = (await call(ctx, joiner.auth, 'GET', '/conversations')).json().conversations.find((c: { id: string }) => c.id === id);
    expect(mine).toMatchObject({ kind: 'offentlig_grupp', avatarEmoji: '🏁', avatarColor: 'bla', isOwner: false });

    // Lämna och gå med igen
    expect((await call(ctx, joiner.auth, 'DELETE', `/conversations/${id}/members/${joinerId}`)).statusCode).toBe(200);
    expect((await joined(joiner.token)).has(room)).toBe(false);
    expect((await call(ctx, joiner.auth, 'POST', `/conversations/${id}/join`)).statusCode).toBe(200);

    // Ägaren gör gruppen privat: den försvinner ur listan, och nya kan inte gå med
    expect((await call(ctx, mod.auth, 'PATCH', `/conversations/${id}`, { visibility: 'privat' })).statusCode).toBe(200);
    expect(((await call(ctx, extra, 'GET', '/conversations/public')).json().groups as { id: string }[]).some((g) => g.id === id)).toBe(false);
    expect((await call(ctx, extra, 'POST', `/conversations/${id}/join`)).statusCode).toBe(404);

    // En kanal kan aldrig bli en grupp, inte ens direkt i databasen
    await expect(ctx.sql`UPDATE channels SET kind = 'offentlig_grupp', category_id = NULL WHERE name = 'Fordonsfrågor'`).rejects.toThrow(/Bara en grupp/);
  });

  it('gruppchatt: ägaren styr namn och medlemmar, andra kan bara lämna', async () => {
    const ownerId = await makeUser(ctx, 'grupp-agare', { roles: ['administrator'] });
    const owner = await chatLogin(ownerId);
    const memberId = await makeUser(ctx, 'grupp-medlem', { verified: true });
    const member = await chatLogin(memberId);
    const extraId = await makeUser(ctx, 'grupp-extra', { verified: true });
    const extra = await chatLogin(extraId);

    const r = await call(ctx, owner.auth, 'POST', '/conversations/groups', { name: 'Bilresa', memberIds: [memberId] });
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id;
    const room = (await ctx.sql<{ matrixRoomId: string }[]>`SELECT matrix_room_id FROM channels WHERE id = ${id}`)[0]!.matrixRoomId;
    expect((await joined(member.token)).has(room)).toBe(true);
    expect((await joined(extra.token)).has(room)).toBe(false);

    // En vanlig medlem kan inte ändra eller bjuda in
    expect((await call(ctx, member.auth, 'PATCH', `/conversations/${id}`, { name: 'Kapad' })).statusCode).toBe(403);
    expect((await call(ctx, member.auth, 'POST', `/conversations/${id}/members`, { userIds: [extraId] })).statusCode).toBe(403);
    expect((await call(ctx, member.auth, 'DELETE', `/conversations/${id}/members/${ownerId}`)).statusCode).toBe(403);
    // Och kan inte ändra namnet direkt i Matrix heller
    expect((await mx(member.token, 'PUT', `/rooms/${encodeURIComponent(room)}/state/m.room.name/`, { name: 'Kapad' })).status).toBe(403);
    // Bara ägaren kan fästa meddelanden
    expect((await mx(member.token, 'PUT', `/rooms/${encodeURIComponent(room)}/state/m.room.pinned_events/`, { pinned: ['$x'] })).status).toBe(403);
    expect((await mx(owner.token, 'PUT', `/rooms/${encodeURIComponent(room)}/state/m.room.pinned_events/`, { pinned: [] })).status).toBe(200);

    // Ägaren byter namn och lägger till
    expect((await call(ctx, owner.auth, 'PATCH', `/conversations/${id}`, { name: 'Bilresa till Göteborg' })).statusCode).toBe(200);
    const name = (await mx(member.token, 'GET', `/rooms/${encodeURIComponent(room)}/state/m.room.name/`)).json.name;
    expect(name).toBe('Bilresa till Göteborg');
    expect((await call(ctx, owner.auth, 'POST', `/conversations/${id}/members`, { userIds: [extraId] })).statusCode).toBe(200);
    expect((await joined(extra.token)).has(room)).toBe(true);

    // Ägaren tar bort en medlem → personen åker ut direkt
    expect((await call(ctx, owner.auth, 'DELETE', `/conversations/${id}/members/${extraId}`)).statusCode).toBe(200);
    expect((await joined(extra.token)).has(room)).toBe(false);

    // Ägaren lämnar → den som varit med längst blir ägare
    expect((await call(ctx, owner.auth, 'DELETE', `/conversations/${id}/members/${ownerId}`)).statusCode).toBe(200);
    expect((await joined(owner.token)).has(room)).toBe(false);
    const [m] = await ctx.sql<{ isOwner: boolean }[]>`SELECT is_owner FROM conversation_members WHERE channel_id = ${id} AND user_id = ${memberId}`;
    expect(m!.isOwner).toBe(true);
    const [logRow] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE target_id = ${id}`;
    expect(logRow!.n).toBeGreaterThanOrEqual(5);
  });

  it('den som saknar behörigheten kan inte skapa grupper eller DM, inte heller med manipulerade anrop', async () => {
    const id = await makeUser(ctx, 'utan-grupp', { verified: true });
    const admin = await sessionFor(ctx, ctx.superadminId);
    for (const permission of ['group.create_private', 'dm.send']) {
      const o = await call(ctx, admin, 'POST', `/admin/users/${id}/overrides`, { permission, effect: 'deny' });
      expect(o.statusCode, o.body).toBeLessThan(300);
    }
    const u = await chatLogin(id);
    const other = await makeUser(ctx, 'nagon', { verified: true });
    expect((await call(ctx, u.auth, 'POST', '/conversations/groups', { name: 'X', memberIds: [other] })).statusCode).toBe(403);
    expect((await call(ctx, u.auth, 'POST', '/conversations/dm', { userId: other })).statusCode).toBe(403);
    expect((await call(ctx, u.auth, 'GET', '/conversations/people')).statusCode).toBe(403);
  });

  it('inaktiverat konto lämnar även sina DM', async () => {
    const aId = await makeUser(ctx, 'dm-inaktiv', { verified: true });
    const a = await chatLogin(aId);
    const b = await chatLogin(await makeUser(ctx, 'dm-kvar', { verified: true }));
    const r = await call(ctx, b.auth, 'POST', '/conversations/dm', { userId: aId });
    const room = (await ctx.sql<{ matrixRoomId: string }[]>`SELECT matrix_room_id FROM channels WHERE id = ${r.json().id}`)[0]!.matrixRoomId;
    const admin = await sessionFor(ctx, ctx.superadminId);
    await call(ctx, admin, 'POST', `/admin/users/${aId}/deactivate`, { reason: 'Test' });
    await ctx.deps.matrix!.reconcileUser(aId);
    const members = (await mx(b.token, 'GET', `/rooms/${encodeURIComponent(room)}/joined_members`)).json.joined as Record<string, unknown>;
    expect(Object.keys(members)).not.toContain(a.mxid);
    // Och kan inte få nya DM
    expect((await call(ctx, b.auth, 'POST', '/conversations/dm', { userId: aId })).statusCode).toBe(400);
  });

  it('namn i chatten kommer från Trestad', async () => {
    const u = await chatLogin(await makeUser(ctx, 'namnkoll', { verified: true }));
    const r = await call(ctx, u.auth, 'GET', '/matrix/members');
    const me = r.json().members.find((m: { matrixUserId: string }) => m.matrixUserId === u.mxid);
    expect(me.displayName).toBe('NAMNKOLL');
  });

  it('kanallistan visar rum-id bara för kanaler man får läsa', async () => {
    const u = await chatLogin(await makeUser(ctx, 'listkoll', { verified: true }));
    const r = await call(ctx, u.auth, 'GET', '/channels');
    const all = r.json().categories.flatMap((c: { channels: { name: string; matrixRoomId: string | null }[] }) => c.channels);
    expect(all.find((c: { name: string }) => c.name === 'Fordonsfrågor').matrixRoomId).toBe(rooms.get('Fordonsfrågor'));
    expect(all.find((c: { name: string }) => c.name === 'Förarlista')).toBeUndefined();
  });
});

describe('Chatten utan Synapse', () => {
  it('svarar 503 i stället för att låtsas fungera', async () => {
    const ctx = await createCtx();
    try {
      const auth = await sessionFor(ctx, ctx.superadminId);
      expect((await call(ctx, auth, 'POST', '/matrix/login')).statusCode).toBe(503);
      // Inga samtal skapas i databasen när de inte kan skapas i chatten
      const other = await makeUser(ctx, 'ingenchatt', { verified: true });
      expect((await call(ctx, auth, 'POST', '/conversations/dm', { userId: other })).statusCode).toBe(503);
      expect((await call(ctx, auth, 'POST', '/conversations/groups', { name: 'X', memberIds: [other] })).statusCode).toBe(503);
      const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM channels WHERE kind <> 'kanal'`;
      expect(n!.n).toBe(0);
      expect((await call(ctx, null, 'POST', '/matrix/login')).statusCode).toBe(401);
    } finally {
      await ctx.close();
    }
  });
});
