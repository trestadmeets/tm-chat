import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secret, TOTP } from 'otpauth';
import { call, createCtx, createInvite, makeUser, sessionFor, PASSWORD, type Auth, type Ctx } from './helpers';

let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => ctx?.close());

const cookieFrom = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const c = (Array.isArray(raw) ? raw : [raw]).find((x) => String(x).startsWith(ctx.deps.config.cookieName));
  return String(c);
};
async function login(username: string, password = PASSWORD, totp?: string) {
  const res = await call(ctx, null, 'POST', '/auth/login', { username, password, ...(totp ? { totp } : {}) });
  return res;
}
async function authFromLogin(res: { headers: Record<string, unknown> }): Promise<Auth> {
  const cookie = cookieFrom(res).split(';')[0]!;
  const s = await ctx.app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } });
  return { cookie, csrf: s.json().csrfToken, userId: s.json().user.id };
}

describe('Registrering via inbjudan', () => {
  it('skapar ett BAS-konto, loggar in och förbrukar inbjudan', async () => {
    const code = await createInvite(ctx);
    expect((await call(ctx, null, 'GET', `/auth/invite/${code}`)).statusCode).toBe(200);
    // Aliaset får inte vara användarnamnet (det syns också för andra).
    const { registerBody } = await import('@tm/shared');
    const same = registerBody.safeParse({ invite: code, username: 'nykomling', displayName: 'Ny Komling', password: 'mitt-langa-losenord' });
    expect(same.success).toBe(false);
    expect(same.error?.issues[0]?.message).toMatch(/användarnamnet/);
    const res = await call(ctx, null, 'POST', '/auth/register', { invite: code, username: 'nykomling', displayName: 'Gatlyktan', password: 'mitt-langa-losenord' });
    expect(res.statusCode).toBe(201);
    const cookie = cookieFrom(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const me = await authFromLogin(res);
    const s = (await call(ctx, me, 'GET', '/auth/session')).json();
    expect(s.roles).toEqual(['bas']);
    expect(s.verification).toBe('ej_verifierad');
    // Samma inbjudan kan inte användas igen
    const again = await call(ctx, null, 'POST', '/auth/register', { invite: code, username: 'nykomling2', displayName: 'X', password: 'mitt-langa-losenord' });
    expect(again.statusCode).toBe(400);
    expect((await call(ctx, null, 'GET', `/auth/invite/${code}`)).statusCode).toBe(404);
  });

  it('avvisar för korta lösenord och ogiltiga användarnamn', async () => {
    const code = await createInvite(ctx);
    expect((await call(ctx, null, 'POST', '/auth/register', { invite: code, username: 'ok_namn', displayName: 'X', password: 'kort' })).statusCode).toBe(400);
    expect((await call(ctx, null, 'POST', '/auth/register', { invite: code, username: 'Ö<script>', displayName: 'X', password: 'mitt-langa-losenord' })).statusCode).toBe(400);
  });

  it('återkallad inbjudan fungerar inte', async () => {
    const admin = await sessionFor(ctx, ctx.superadminId);
    const r = await call(ctx, admin, 'POST', '/admin/invitations', {});
    const code = new URL(r.json().link).searchParams.get('kod')!;
    expect((await call(ctx, admin, 'DELETE', `/admin/invitations/${r.json().id}`, {})).statusCode).toBe(200);
    expect((await call(ctx, null, 'POST', '/auth/register', { invite: code, username: 'sen', displayName: 'X', password: 'mitt-langa-losenord' })).statusCode).toBe(400);
  });
});

describe('Inloggning', () => {
  it('lyckas med rätt lösenord och misslyckas generiskt annars', async () => {
    await makeUser(ctx, 'loggain');
    expect((await login('loggain')).statusCode).toBe(200);
    const wrong = await login('loggain', 'fel-losenord-fel');
    expect(wrong.statusCode).toBe(401);
    const missing = await login('finnsinte', 'fel-losenord-fel');
    expect(missing.statusCode).toBe(401);
    expect(missing.json().message).toBe(wrong.json().message);
  });

  it('låser kontot efter 5 misslyckade försök', async () => {
    await makeUser(ctx, 'lasbar');
    await ctx.deps.redis.flushdb();
    for (let i = 0; i < 5; i++) expect((await login('lasbar', 'fel-losenord-' + i)).statusCode).toBe(401);
    const locked = await login('lasbar');
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toBe('konto_last');
    await ctx.deps.redis.flushdb();
  });

  it('IP-baserad hastighetsbegränsning slår till', async () => {
    await ctx.deps.redis.flushdb();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await login(`x${i}`, 'fel-losenord-xx')).statusCode);
    expect(codes).toContain(429);
    await ctx.deps.redis.flushdb();
  });

  it('utloggning återkallar sessionen', async () => {
    await makeUser(ctx, 'utlogg');
    const a = await authFromLogin(await login('utlogg'));
    expect((await call(ctx, a, 'POST', '/auth/logout', {})).statusCode).toBe(200);
    expect((await call(ctx, a, 'GET', '/auth/session')).statusCode).toBe(401);
  });
});

describe('Tvåstegsverifiering', () => {
  it('aktivering, inloggning med kod, skydd mot återanvänd kod och återställningskod', async () => {
    const id = await makeUser(ctx, 'tvasteg');
    const a = await sessionFor(ctx, id, false);
    const setup = await call(ctx, a, 'POST', '/me/mfa/setup', {});
    expect(setup.statusCode).toBe(200);
    const totp = new TOTP({ secret: Secret.fromBase32(setup.json().secret), digits: 6, period: 30 });
    expect((await call(ctx, a, 'POST', '/me/mfa/enable', { code: '000000' })).statusCode).toBe(400);
    const en = await call(ctx, a, 'POST', '/me/mfa/enable', { code: totp.generate() });
    expect(en.statusCode).toBe(200);
    const recovery: string[] = en.json().recoveryCodes;
    expect(recovery).toHaveLength(10);

    await ctx.deps.redis.flushdb();
    const step1 = await login('tvasteg');
    expect(step1.json()).toEqual({ mfaRequired: true });
    expect(step1.headers['set-cookie']).toBeUndefined();

    // Samma kod som användes vid aktivering kan inte återanvändas
    const reused = await login('tvasteg', PASSWORD, totp.generate());
    expect(reused.statusCode).toBe(401);

    const viaRecovery = await login('tvasteg', PASSWORD, recovery[0]);
    expect(viaRecovery.statusCode).toBe(200);
    expect((await login('tvasteg', PASSWORD, recovery[0])).statusCode).toBe(401); // engångskod
    await ctx.deps.redis.flushdb();
  });

  it('moderator utan MFA måste aktivera den, och kan sedan använda adminpanelen', async () => {
    const id = await makeUser(ctx, 'ny_moderator', { roles: ['moderator'] });
    const a = await authFromLogin(await login('ny_moderator'));
    expect((await call(ctx, a, 'GET', '/admin/overview')).json().error).toBe('mfa_kravs');
    const s = (await call(ctx, a, 'GET', '/auth/session')).json();
    expect(s.mfa).toEqual({ enabled: false, requiredForRole: true, verifiedThisSession: false });
    const setup = await call(ctx, a, 'POST', '/me/mfa/setup', {});
    const totp = new TOTP({ secret: Secret.fromBase32(setup.json().secret), digits: 6, period: 30 });
    expect((await call(ctx, a, 'POST', '/me/mfa/enable', { code: totp.generate() })).statusCode).toBe(200);
    expect((await call(ctx, a, 'GET', '/admin/overview')).statusCode).toBe(200);
    // Kan inte stänga av MFA så länge rollen kräver det
    expect((await call(ctx, a, 'POST', '/me/mfa/disable', { password: PASSWORD, code: '123456' })).json().error).toBe('mfa_kravs');
    void id;
  });
});

describe('Konto skapat av administratör', () => {
  it('får BAS, engångslösenord och måste byta lösenord först', async () => {
    const admin = await sessionFor(ctx, ctx.superadminId);
    const r = await call(ctx, admin, 'POST', '/admin/users', { username: 'skapad', displayName: 'Skapad Person' });
    expect(r.statusCode).toBe(201);
    const temp = r.json().temporaryPassword;
    const a = await authFromLogin(await login('skapad', temp));
    expect((await call(ctx, a, 'GET', '/channels')).json().error).toBe('byt_losenord');
    expect((await call(ctx, a, 'POST', '/me/password', { currentPassword: temp, newPassword: 'ett-nytt-langt-losenord' })).statusCode).toBe(200);
    // Lösenordet är bytt, men ingenting syns förrän personen verifierats på plats.
    expect((await call(ctx, a, 'GET', '/auth/session')).statusCode).toBe(200);
    expect((await call(ctx, a, 'GET', '/channels')).json().error).toBe('ej_verifierad');
  });
});

describe('Verifieringsflödet i adminpanelen', () => {
  it('följer tillåtna övergångar och registrerar vem, när och anteckning', async () => {
    const admin = await sessionFor(ctx, ctx.superadminId);
    const id = await makeUser(ctx, 'verif_flode');
    const v = (action: string, note?: string) => call(ctx, admin, 'POST', `/admin/users/${id}/verification`, { action, ...(note ? { note } : {}) });
    expect((await v('aterkalla')).statusCode).toBe(409); // kan inte återkalla något som inte finns
    expect((await v('markera_vantande', 'Möte bokat lördag')).statusCode).toBe(200);
    expect((await v('verifiera', 'Träffades på parkeringen')).statusCode).toBe(200);
    expect((await v('verifiera')).statusCode).toBe(409);
    const detail = (await call(ctx, admin, 'GET', `/admin/users/${id}`)).json();
    expect(detail.verification.status).toBe('verifierad');
    expect(detail.verification.verifiedByName).toBe('Super Admin');
    expect(detail.verificationEvents.map((e: { action: string }) => e.action)).toEqual(['verifiera', 'markera_vantande']);
    expect(detail.verificationEvents[0].note).toBe('Träffades på parkeringen');

    const tab = (t: string) => call(ctx, admin, 'GET', `/admin/verifications?tab=${t}`);
    expect((await tab('verifierade')).json().rows.map((r: { username: string }) => r.username)).toContain('verif_flode');
    await call(ctx, admin, 'POST', `/admin/users/${id}/roles`, { role: 'kvallslista', note: 'Ansvarig för fredagar' });
    const kv = (await tab('kvallslista')).json().rows.find((r: { username: string }) => r.username === 'verif_flode');
    expect(kv).toMatchObject({ note: 'Ansvarig för fredagar', grantedByName: 'Super Admin' });
    expect((await v('aterkalla', 'Lämnat föreningen')).statusCode).toBe(200);
    expect((await tab('aterkallade')).json().revokedRoles.map((r: { role: string }) => r.role)).toContain('kvallslista');
  });

  it('revisionsloggen kan läsas av admin och kedjan är intakt', async () => {
    const admin = await sessionFor(ctx, ctx.superadminId);
    const r = (await call(ctx, admin, 'GET', '/admin/audit')).json();
    expect(r.chainIntact).toBe(true);
    expect(r.entries.length).toBeGreaterThan(5);
    expect(r.entries[0]).toHaveProperty('actorName');
  });

  it('översikten returnerar riktiga siffror', async () => {
    const admin = await sessionFor(ctx, ctx.superadminId);
    const r = (await call(ctx, admin, 'GET', '/admin/overview')).json();
    expect(r.stats.channels).toBe(12);
    expect(r.stats.totalUsers).toBeGreaterThan(5);
  });
});

describe('Registrering utan inbjudan', () => {
  it('vem som helst kan skapa ett konto, men det ser ingenting förrän det är verifierat', async () => {
    expect((await call(ctx, null, 'GET', '/auth/registration')).json()).toEqual({ open: true });
    const res = await call(ctx, null, 'POST', '/auth/register', { username: 'oppen_ny', displayName: 'Nattfjärilen', password: 'mitt-langa-losenord' });
    expect(res.statusCode, res.body).toBe(201);
    const me = await authFromLogin(res);
    const s = (await call(ctx, me, 'GET', '/auth/session')).json();
    expect(s.roles).toEqual(['bas']);
    expect(s.permissions).toEqual([]);
    expect(s.verification).toBe('ej_verifierad');
    expect((await call(ctx, me, 'GET', '/channels')).statusCode).toBe(403);
    expect((await call(ctx, me, 'GET', '/competitions')).statusCode).toBe(403);
    const [log] = await ctx.sql<{ action: string }[]>`SELECT action FROM audit_log WHERE target_user_id = ${me.userId}`;
    expect(log!.action).toBe('konto.registrerat_oppet');
    // Upptaget användarnamn.
    expect((await call(ctx, null, 'POST', '/auth/register', { username: 'oppen_ny', displayName: 'Nattfjärilen2', password: 'mitt-langa-losenord' })).statusCode).toBe(409);
  });

  it('går att stänga av: då krävs en inbjudan', async () => {
    const cfg = ctx.deps.config as { OPPEN_REGISTRERING: string };
    cfg.OPPEN_REGISTRERING = 'av';
    try {
      expect((await call(ctx, null, 'GET', '/auth/registration')).json()).toEqual({ open: false });
      const r = await call(ctx, null, 'POST', '/auth/register', { username: 'stangd_ny', displayName: 'Dimman', password: 'mitt-langa-losenord' });
      expect(r.statusCode).toBe(400);
      const code = await createInvite(ctx);
      expect((await call(ctx, null, 'POST', '/auth/register', { invite: code, username: 'stangd_ny', displayName: 'Dimman', password: 'mitt-langa-losenord' })).statusCode).toBe(201);
    } finally {
      cfg.OPPEN_REGISTRERING = 'på';
    }
  });
});

describe('Lösenordets längd', () => {
  it('minst 8 tecken', async () => {
    await ctx.deps.redis.flushdb(); // gränsen för registreringar per minut gäller hela testfilen
    const { password } = await import('@tm/shared');
    expect(password.safeParse('1234567').success).toBe(false);
    expect(password.safeParse('12345678').success).toBe(true);
    const r = await call(ctx, null, 'POST', '/auth/register', { username: 'atta_tecken', displayName: 'Åttan', password: 'kortare' });
    expect(r.statusCode).toBe(400);
    expect((await call(ctx, null, 'POST', '/auth/register', { username: 'atta_tecken', displayName: 'Åttan', password: 'langre12' })).statusCode).toBe(201);
  });
});

describe('Kom ihåg mig', () => {
  const setCookie = (r: { headers: Record<string, unknown> }) => String([r.headers['set-cookie']].flat()[0] ?? '');
  const expiresIn = async (username: string) => {
    const [s] = await ctx.sql<{ h: number; remember: boolean }[]>`
      SELECT (extract(epoch FROM s.expires_at - now()) / 3600)::float8 AS h, s.remember FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE u.username = ${username} ORDER BY s.created_at DESC LIMIT 1`;
    return s!;
  };

  it('utan kryss: kakan försvinner när webbläsaren stängs och sessionen gäller i 12 timmar', async () => {
    await ctx.deps.redis.flushdb();
    await makeUser(ctx, 'glomsk', { verified: true });
    const r = await call(ctx, null, 'POST', '/auth/login', { username: 'glomsk', password: PASSWORD });
    expect(r.statusCode).toBe(200);
    expect(setCookie(r)).not.toMatch(/Max-Age/i);
    const s = await expiresIn('glomsk');
    expect(s.remember).toBe(false);
    expect(s.h).toBeGreaterThan(11.9);
    expect(s.h).toBeLessThanOrEqual(12);
  });

  it('med kryss: 30 dagar, och sessionen förlängs när den används', async () => {
    await ctx.deps.redis.flushdb();
    await makeUser(ctx, 'minnesgod', { verified: true });
    const r = await call(ctx, null, 'POST', '/auth/login', { username: 'minnesgod', password: PASSWORD, remember: true });
    expect(setCookie(r)).toMatch(/Max-Age=2592000/i);
    expect((await expiresIn('minnesgod')).h).toBeGreaterThan(30 * 24 - 1);

    // Tio dagar senare används appen igen: 30 nya dagar.
    await ctx.sql`UPDATE sessions SET last_used_at = now() - interval '10 days', expires_at = now() + interval '20 days'
      WHERE user_id = (SELECT id FROM users WHERE username = 'minnesgod')`;
    const cookie = setCookie(r).split(';')[0]!;
    const again = await ctx.app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } });
    expect(again.statusCode).toBe(200);
    expect(setCookie(again)).toMatch(/Max-Age=2592000/i);
    expect((await expiresIn('minnesgod')).h).toBeGreaterThan(30 * 24 - 1);
  });

  it('gäller även när kontot skapas', async () => {
    await ctx.deps.redis.flushdb();
    const r = await call(ctx, null, 'POST', '/auth/register', { username: 'ny_minnesgod', displayName: 'Minnet', password: 'langre12', remember: true });
    expect(r.statusCode).toBe(201);
    expect(setCookie(r)).toMatch(/Max-Age=2592000/i);
    expect((await expiresIn('ny_minnesgod')).remember).toBe(true);
  });
});
