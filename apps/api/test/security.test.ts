/**
 * Säkerhetstester för roll- och verifieringsmodellen (docs/03-behorighetsmodell.md §7).
 * Körs mot riktigt API och riktig PostgreSQL – inga mockar.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES, PERMISSIONS } from '@tm/shared';
import { activeRoles, call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';

let ctx: Ctx;
let bas: Auth;
let basId: string;
/** Verifierad på plats, men bara BAS. */
let member: Auth;
let memberId: string;

beforeAll(async () => {
  ctx = await createCtx();
  basId = await makeUser(ctx, 'vanlig');
  bas = await sessionFor(ctx, basId);
  memberId = await makeUser(ctx, 'medlem', { verified: true });
  member = await sessionFor(ctx, memberId);
});
afterAll(async () => ctx?.close());

const fill = (url: string, id: string) => url.replace(/:id\b/g, id).replace(/:role\b/g, 'forare')
  .replace(/:permission\b/g, 'evening.view').replace(/:code\b/g, 'x'.repeat(30)).replace(/:[a-zA-Z]+/g, id);

describe('1. BAS-användare når inga skyddade routes', () => {
  it('varje route som kräver verifiering eller en behörighet ger 403 för den som inte är verifierad – även mot sitt eget id', async () => {
    const protectedRoutes = ctx.app.registeredRoutes.filter((r) => typeof r.access === 'object' || r.access === 'verified');
    expect(protectedRoutes.length).toBeGreaterThan(15);
    for (const r of protectedRoutes) {
      for (const target of [basId, ctx.superadminId]) {
        const res = await call(ctx, bas, r.method as 'GET', fill(r.url, target), r.method === 'GET' ? undefined : {
          role: 'superadmin', action: 'verifiera', permission: 'user.manage', effect: 'allow', username: 'x_y', displayName: 'x',
        });
        expect(res.statusCode, `${r.method} ${r.url}`).toBe(403);
      }
    }
  });

  it('utan inloggning ger alla icke-publika routes 401', async () => {
    for (const r of ctx.app.registeredRoutes.filter((x) => x.access !== 'public' && x.url !== '/ws')) {
      const res = await call(ctx, null, r.method as 'GET', fill(r.url, basId), r.method === 'GET' ? undefined : {});
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
  });

  it('inte verifierad på plats: inga behörigheter alls', async () => {
    const res = await call(ctx, bas, 'GET', '/auth/session');
    expect(res.json().roles).toEqual(['bas']);
    expect(res.json().permissions).toEqual([]);
    expect(res.json().verification).toBe('ej_verifierad');
  });

  it('verifierad med bara BAS: endast grundbehörigheterna', async () => {
    const res = await call(ctx, member, 'GET', '/auth/session');
    expect(res.json().roles).toEqual(['bas']);
    expect(res.json().permissions.sort()).toEqual([...ROLES.bas.permissions].sort());
  });

  it('inte ens ett individuellt undantag ger behörighet till den som inte är verifierad', async () => {
    const a = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, a, 'POST', `/admin/users/${basId}/overrides`, { permission: 'dm.send', effect: 'allow' })).statusCode).toBeLessThan(300);
    expect((await call(ctx, bas, 'GET', '/auth/session')).json().permissions).toEqual([]);
    expect((await call(ctx, bas, 'GET', '/conversations/people')).statusCode).toBe(403);
  });
});

describe('2. Manipulerade profilanrop', () => {
  it.each([
    { roles: ['superadmin'] }, { verification: 'verifierad' }, { isAdmin: true }, { permissions: ['user.manage'] },
    { displayName: 'Ok', role: 'forare' }, { status: 'aktiv', displayName: 'X' },
  ])('avvisar %o med 400 och ändrar ingenting', async (payload) => {
    // Den som inte är verifierad får inte ens ändra sin profil.
    expect((await call(ctx, bas, 'PATCH', '/me/profile', payload)).statusCode).toBe(403);
    // Den som är verifierad får sitt manipulerade anrop avvisat.
    const res = await call(ctx, member, 'PATCH', '/me/profile', payload);
    expect(res.statusCode).toBe(400);
    expect(await activeRoles(ctx, basId)).toEqual(['bas']);
    expect(await activeRoles(ctx, memberId)).toEqual(['bas']);
    const [v] = await ctx.sql`SELECT status FROM user_verifications WHERE user_id = ${basId}`;
    expect(v!.status).toBe('ej_verifierad');
  });

  it('tillåter giltig profiländring', async () => {
    const res = await call(ctx, member, 'PATCH', '/me/profile', { displayName: 'Vanlig Användare' });
    expect(res.statusCode).toBe(200);
  });
});

describe('3. Rolltilldelning till sig själv via API', () => {
  it.each(['forare', 'kvallslista', 'sasongslista', 'moderator', 'administrator', 'superadmin'])('BAS kan inte ge sig själv %s', async (role) => {
    const res = await call(ctx, bas, 'POST', `/admin/users/${basId}/roles`, { role });
    expect(res.statusCode).toBe(403);
    expect(await activeRoles(ctx, basId)).toEqual(['bas']);
  });

  it('BAS kan inte verifiera sig själv', async () => {
    const res = await call(ctx, bas, 'POST', `/admin/users/${basId}/verification`, { action: 'verifiera' });
    expect(res.statusCode).toBe(403);
  });

  it('förfalskad eller saknad CSRF-token stoppas', async () => {
    const noCsrf = await ctx.app.inject({ method: 'PATCH', url: '/me/profile', headers: { cookie: bas.cookie, origin: 'http://localhost:3000' }, payload: { displayName: 'X' } });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error).toBe('csrf');
    const forged = await call(ctx, { ...bas, csrf: 'falsk-token-falsk-token-falsk' }, 'PATCH', '/me/profile', { displayName: 'X' });
    expect(forged.statusCode).toBe(403);
  });

  it('främmande ursprung (Origin) stoppas', async () => {
    const res = await call(ctx, bas, 'PATCH', '/me/profile', { displayName: 'X' }, { origin: 'https://ond.example' });
    expect(res.statusCode).toBe(403);
  });

  it('det finns inga routes för att ansöka om eller begära roller', () => {
    const forbiddenUrl = /(apply|application|request-?role|ansok|ansokan|begar|role-?request|verification-?request)/i;
    for (const r of ctx.app.registeredRoutes) expect(r.url).not.toMatch(forbiddenUrl);
    // Den enda vägen att ändra roller är under /admin och kräver admin-behörighet.
    const roleRoutes = ctx.app.registeredRoutes.filter((r) => /roles|verification|overrides/.test(r.url));
    for (const r of roleRoutes) {
      expect(r.url.startsWith('/admin/')).toBe(true);
      expect(typeof r.access).toBe('object');
    }
  });
});

describe('4. Administratör kan inte ge sig själv roller', () => {
  it('API: 403 vid självtilldelning', async () => {
    const adminId = await makeUser(ctx, 'admin_sjalv', { roles: ['administrator'] });
    const admin = await sessionFor(ctx, adminId);
    for (const role of ['forare', 'moderator', 'superadmin']) {
      const res = await call(ctx, admin, 'POST', `/admin/users/${adminId}/roles`, { role });
      expect(res.statusCode).toBe(403);
    }
    expect(await activeRoles(ctx, adminId)).toEqual(['administrator', 'bas']);
  });

  it('databasen stoppar självtilldelning även vid direkt SQL som applikationsrollen', async () => {
    const adminId = await makeUser(ctx, 'admin_sql', { roles: ['administrator'] });
    await expect(ctx.sql`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${adminId}, id, ${adminId} FROM roles WHERE key = 'forare'`)
      .rejects.toThrow(/ingen_sjalvtilldelning|får inte hantera/);
    await expect(ctx.sql`UPDATE user_verifications SET status = 'verifierad', changed_by = ${basId} WHERE user_id = ${basId}`)
      .rejects.toThrow(/ingen_sjalvverifiering|Saknar behörighet/);
  });

  it('databasen stoppar tilldelning från någon utan behörighet', async () => {
    const driverId = await makeUser(ctx, 'forare_sql', { roles: ['forare'] });
    const target = await makeUser(ctx, 'mal_sql', { verified: true });
    await expect(ctx.sql`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${target}, id, ${driverId} FROM roles WHERE key = 'forare'`)
      .rejects.toThrow(/saknar behörigheten/);
    await expect(ctx.sql`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${target}, id, NULL FROM roles WHERE key = 'forare'`)
      .rejects.toThrow(/måste tilldelas av en administratör/);
  });
});

describe('5. Endast superadmin utser administratörer', () => {
  it('administratör får 403 för ADMINISTRATÖR och SUPERADMIN', async () => {
    const adminId = await makeUser(ctx, 'admin_5', { roles: ['administrator'] });
    const admin = await sessionFor(ctx, adminId);
    const target = await makeUser(ctx, 'mal_5', { verified: true });
    for (const role of ['administrator', 'superadmin']) {
      const res = await call(ctx, admin, 'POST', `/admin/users/${target}/roles`, { role });
      expect(res.statusCode).toBe(403);
    }
    expect(await activeRoles(ctx, target)).toEqual(['bas']);
  });

  it('administratör kan inte hantera en annan administratör', async () => {
    const a1 = await makeUser(ctx, 'admin_a1', { roles: ['administrator'] });
    const a2 = await makeUser(ctx, 'admin_a2', { roles: ['administrator'] });
    const s = await sessionFor(ctx, a1);
    expect((await call(ctx, s, 'POST', `/admin/users/${a2}/deactivate`, {})).statusCode).toBe(403);
    expect((await call(ctx, s, 'DELETE', `/admin/users/${a2}/roles/administrator`, {})).statusCode).toBe(403);
    expect((await call(ctx, s, 'POST', `/admin/users/${a2}/verification`, { action: 'aterkalla' })).statusCode).toBe(403);
  });

  it('superadmin kan utse en administratör', async () => {
    const target = await makeUser(ctx, 'blivande_admin', { verified: true });
    const s = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, s, 'POST', `/admin/users/${target}/roles`, { role: 'administrator' })).statusCode).toBe(201);
  });

  it('administratör kan inte inaktivera, radera eller ändra en superadmin', async () => {
    const adminId = await makeUser(ctx, 'admin_mot_super', { roles: ['administrator'] });
    const a = await sessionFor(ctx, adminId);
    expect((await call(ctx, a, 'POST', `/admin/users/${ctx.superadminId}/deactivate`, {})).statusCode).toBe(403);
    expect((await call(ctx, a, 'POST', `/admin/users/${ctx.superadminId}/delete`, {})).statusCode).toBe(403);
    expect((await call(ctx, a, 'PATCH', `/admin/users/${ctx.superadminId}`, { displayName: 'Hackad' })).statusCode).toBe(403);
  });
});

describe('6. Verifieringskrav', () => {
  it('FÖRARE kan inte tilldelas en ej verifierad person (API)', async () => {
    const target = await makeUser(ctx, 'overifierad');
    const s = await sessionFor(ctx, ctx.superadminId);
    for (const role of ['forare', 'kvallslista', 'sasongslista']) {
      const res = await call(ctx, s, 'POST', `/admin/users/${target}/roles`, { role });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('ej_verifierad');
    }
  });

  it('databasen stoppar samma sak vid direkt SQL', async () => {
    const target = await makeUser(ctx, 'overifierad_sql');
    await expect(ctx.sql`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${target}, id, ${ctx.superadminId} FROM roles WHERE key = 'forare'`)
      .rejects.toThrow(/kräver att personen är verifierad/);
  });

  it('verifiering ger inga roller automatiskt', async () => {
    const target = await makeUser(ctx, 'bara_verifierad');
    const s = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, s, 'POST', `/admin/users/${target}/verification`, { action: 'verifiera' })).statusCode).toBe(200);
    expect(await activeRoles(ctx, target)).toEqual(['bas']);
  });
});

describe('7. Återkallad verifiering slutar gälla omedelbart', () => {
  it('förare tappar förarkanaler och listor vid nästa anrop', async () => {
    const id = await makeUser(ctx, 'forare_7', { roles: ['forare', 'kvallslista', 'sasongslista'] });
    const driver = await sessionFor(ctx, id);
    const names = async () => (await call(ctx, driver, 'GET', '/channels')).json().categories.flatMap((c: { channels: { name: string }[] }) => c.channels.map((x) => x.name));
    expect(await names()).toEqual(expect.arrayContaining(['Förarchatt', 'Kvällsplanering', 'Säsongsinformation', 'Fordonsfrågor']));
    expect((await call(ctx, driver, 'GET', '/auth/session')).json().permissions).toContain('evening.view');

    const s = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, s, 'POST', `/admin/users/${id}/verification`, { action: 'aterkalla', note: 'Test' })).statusCode).toBe(200);

    // Utan verifiering syns ingenting alls – inte heller de allmänna kanalerna.
    const after = await call(ctx, driver, 'GET', '/channels');
    expect(after.statusCode).toBe(403);
    expect(after.json().error).toBe('ej_verifierad');
    const sess = (await call(ctx, driver, 'GET', '/auth/session')).json();
    expect(sess.permissions).toEqual([]);
    expect(sess.roles).toEqual(['bas']);
    expect(await activeRoles(ctx, id)).toEqual(['bas']);
  });

  it('inaktiverat konto loggas ut direkt', async () => {
    const id = await makeUser(ctx, 'inaktiveras', { roles: ['forare'] });
    const u = await sessionFor(ctx, id);
    const s = await sessionFor(ctx, ctx.superadminId);
    await call(ctx, s, 'POST', `/admin/users/${id}/deactivate`, {});
    expect((await call(ctx, u, 'GET', '/auth/session')).statusCode).toBe(401);
  });
});

describe('8. Roller hanteras separat', () => {
  it('att ta bort KVÄLLSLISTA lämnar FÖRARE och SÄSONGSLISTA orörda (och tvärtom)', async () => {
    const id = await makeUser(ctx, 'separat', { roles: ['forare', 'kvallslista', 'sasongslista'] });
    const s = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, s, 'DELETE', `/admin/users/${id}/roles/kvallslista`, { reason: 'Test' })).statusCode).toBe(200);
    expect(await activeRoles(ctx, id)).toEqual(['bas', 'forare', 'sasongslista']);
    expect((await call(ctx, s, 'DELETE', `/admin/users/${id}/roles/sasongslista`, {})).statusCode).toBe(200);
    expect(await activeRoles(ctx, id)).toEqual(['bas', 'forare']);
    expect((await call(ctx, s, 'POST', `/admin/users/${id}/roles`, { role: 'kvallslista' })).statusCode).toBe(201);
    expect(await activeRoles(ctx, id)).toEqual(['bas', 'forare', 'kvallslista']);
  });

  it('BAS kan aldrig tas bort eller tilldelas manuellt', async () => {
    const id = await makeUser(ctx, 'bas_skydd', { verified: true });
    const s = await sessionFor(ctx, ctx.superadminId);
    expect((await call(ctx, s, 'DELETE', `/admin/users/${id}/roles/bas`, {})).statusCode).toBe(404);
    expect((await call(ctx, s, 'POST', `/admin/users/${id}/roles`, { role: 'bas' })).statusCode).toBe(400);
  });
});

describe('9. Inget ansökningsflöde i koden', () => {
  it('källkod och gränssnittstexter innehåller inga ansökningsfunktioner', () => {
    const roots = [join(__dirname, '../src'), join(__dirname, '../../web/src'), join(__dirname, '../../../packages/shared/src')];
    const pattern = /(ansök om|ansökan om|begär behörighet|begär roll|skicka verifieringsförfrågan|väntande ansökningar|apply for|request role|role request)/i;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      let entries: string[] = [];
      try { entries = readdirSync(dir); } catch { return; }
      for (const e of entries) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) { if (e !== 'node_modules' && e !== '.next') walk(p); continue; }
        if (!/\.(ts|tsx|json)$/.test(e)) continue;
        if (pattern.test(readFileSync(p, 'utf8'))) offenders.push(p);
      }
    };
    roots.forEach(walk);
    expect(offenders).toEqual([]);
  });
});

describe('10. Revisionsloggen', () => {
  it('rolländringar loggas automatiskt med vem, vem, vad och före/efter', async () => {
    const id = await makeUser(ctx, 'loggad', { verified: true });
    const s = await sessionFor(ctx, ctx.superadminId);
    await call(ctx, s, 'POST', `/admin/users/${id}/roles`, { role: 'forare', note: 'Träffades på mötet' });
    await call(ctx, s, 'DELETE', `/admin/users/${id}/roles/forare`, { reason: 'Slutat' });
    const rows = await ctx.sql`SELECT actor_id, action, target_id, before, after FROM audit_log WHERE target_user_id = ${id} AND target_type = 'roll' AND target_id = 'forare' ORDER BY id`;
    expect(rows.map((r) => r.action)).toEqual(['roll.tilldelad', 'roll.aterkallad']);
    expect(rows[0]).toMatchObject({ actorId: ctx.superadminId, targetId: 'forare', before: { aktiv: false }, after: { aktiv: true, anteckning: 'Träffades på mötet' } });
    expect(rows[1]).toMatchObject({ actorId: ctx.superadminId, after: { aktiv: false, orsak: 'Slutat' } });
  });

  it('applikationen kan inte ändra eller radera loggen, och hashkedjan är intakt', async () => {
    await expect(ctx.sql`UPDATE audit_log SET action = 'x'`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM audit_log`).rejects.toThrow();
    await expect(ctx.sql`TRUNCATE audit_log`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM user_roles`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM verification_events`).rejects.toThrow();
    const [r] = await ctx.sql`SELECT audit_verify_chain() AS broken`;
    expect(r!.broken).toBeNull();
  });

  it('applikationen kan inte ändra rolldefinitioner eller behörigheter', async () => {
    await expect(ctx.sql`UPDATE roles SET requires_verification = false WHERE key = 'forare'`).rejects.toThrow(/permission denied/);
    await expect(ctx.sql`INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = 'bas' AND p.key = 'user.manage'`).rejects.toThrow(/permission denied/);
  });

  it('en tilldelning kan inte skrivas om till en annan roll', async () => {
    const id = await makeUser(ctx, 'omskrivning', { roles: ['forare'] });
    await expect(ctx.sql`UPDATE user_roles SET role_id = (SELECT id FROM roles WHERE key = 'superadmin') WHERE user_id = ${id} AND revoked_at IS NULL AND role_id = (SELECT id FROM roles WHERE key = 'forare')`)
      .rejects.toThrow(/kan inte ändras/);
  });
});

describe('11. Inbjudningar ger endast BAS', () => {
  it('extra fält vid registrering avvisas och kontot blir BAS', async () => {
    const { createInvite } = await import('./helpers');
    const code = await createInvite(ctx);
    const bad = await call(ctx, null, 'POST', '/auth/register', { invite: code, username: 'smart', displayName: 'S', password: 'ett-langt-losenord', role: 'forare' });
    expect(bad.statusCode).toBe(400);
    const ok = await call(ctx, null, 'POST', '/auth/register', { invite: code, username: 'smart', displayName: 'Smartingen', password: 'ett-langt-losenord' });
    expect(ok.statusCode).toBe(201);
    const [u] = await ctx.sql`SELECT id FROM users WHERE username = 'smart'`;
    expect(await activeRoles(ctx, u!.id)).toEqual(['bas']);
    const cols = await ctx.sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'invitations'`;
    expect(cols.map((c) => c.columnName)).not.toEqual(expect.arrayContaining([expect.stringMatching(/role/)]));
  });
});

describe('12. Övrigt', () => {
  it('moderator kommer åt adminpanelen men inte användarhantering', async () => {
    const id = await makeUser(ctx, 'moddo', { roles: ['moderator'] });
    const m = await sessionFor(ctx, id);
    expect((await call(ctx, m, 'GET', '/admin/overview')).statusCode).toBe(200);
    expect((await call(ctx, m, 'GET', '/admin/users')).statusCode).toBe(403);
  });

  it('moderator utan genomförd tvåstegsverifiering spärras', async () => {
    const id = await makeUser(ctx, 'moddo_utan_mfa', { roles: ['moderator'] });
    const m = await sessionFor(ctx, id, false);
    const res = await call(ctx, m, 'GET', '/admin/overview');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('mfa_kravs');
  });

  it('individuellt undantag: admin kan ge evening.view men inte user.manage', async () => {
    const adminId = await makeUser(ctx, 'admin_12', { roles: ['administrator'] });
    const a = await sessionFor(ctx, adminId);
    const target = await makeUser(ctx, 'undantag', { verified: true });
    expect((await call(ctx, a, 'POST', `/admin/users/${target}/overrides`, { permission: 'evening.view', effect: 'allow' })).statusCode).toBe(201);
    expect((await call(ctx, a, 'POST', `/admin/users/${target}/overrides`, { permission: 'user.manage', effect: 'allow' })).statusCode).toBe(403);
    const t = await sessionFor(ctx, target);
    expect((await call(ctx, t, 'GET', '/auth/session')).json().permissions).toContain('evening.view');
    // deny vinner över roll
    expect((await call(ctx, a, 'POST', `/admin/users/${target}/overrides`, { permission: 'dm.send', effect: 'deny' })).statusCode).toBe(201);
    expect((await call(ctx, t, 'GET', '/auth/session')).json().permissions).not.toContain('dm.send');
  });

  it('en route utan åtkomstdeklaration stoppar serverstart', async () => {
    const { buildApp } = await import('../src/app');
    const app = await buildApp(ctx.deps);
    expect(() => app.get('/oskyddad', async () => 'hej')).toThrow(/saknar config.access/);
    await app.close().catch(() => {});
  });

  it('behörigheter i databasen motsvarar exakt definitionen i koden', async () => {
    const perms = await ctx.sql`SELECT key, grant_rank, requires_verification FROM permissions ORDER BY key`;
    expect(perms.map((p) => p.key)).toEqual(Object.keys(PERMISSIONS).sort());
    for (const [k, r] of Object.entries(ROLES)) {
      const rows = await ctx.sql`SELECT p.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.key = ${k} ORDER BY p.key`;
      expect(rows.map((x) => x.key), k).toEqual([...r.permissions].sort());
    }
  });
});
