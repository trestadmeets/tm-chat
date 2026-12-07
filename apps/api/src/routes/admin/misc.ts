import type { FastifyInstance } from 'fastify';
import type postgres from 'postgres';
import { auditQuery, createInvitationBody, scanIdCodeBody, verificationTabQuery, PERMISSIONS, ROLES, ASSIGNABLE_ROLE_KEYS, type Permission } from '@tm/shared';
import { parse } from '../../validate';
import { withTx } from '../../db';
import { HttpError, notFound } from '../../errors';
import { requireAuth } from '../../plugins/auth';
import { openIp } from '../../services/ip';
import { randomToken, sha256 } from '../../crypto';
import { audit } from '../../services/audit';
import { likePattern, UUID_RE } from '../../services/admin';
import { readIdCode } from '../../services/idcode';

export default async function miscRoutes(app: FastifyInstance) {
  const sql = app.sql;

  // ─────────── Översikt ───────────
  app.get('/overview', { config: { access: { permission: 'admin.panel.access' } } }, async (req) => {
    const { eff } = requireAuth(req);
    if (!eff.permissions.includes('stats.view')) return { stats: null };
    const [stats] = await sql`
      SELECT
        (SELECT count(*)::int FROM users WHERE status <> 'raderad') AS total_users,
        (SELECT count(*)::int FROM users WHERE status = 'aktiv' AND last_seen_at > now() - interval '30 days') AS active_users,
        (SELECT count(*)::int FROM users WHERE status <> 'raderad' AND created_at > now() - interval '7 days') AS new_users,
        (SELECT count(DISTINCT ur.user_id)::int FROM user_roles ur JOIN roles r ON r.id = ur.role_id
           JOIN users u ON u.id = ur.user_id JOIN user_verifications v ON v.user_id = u.id
           WHERE r.key = 'forare' AND ur.revoked_at IS NULL AND u.status = 'aktiv' AND v.status = 'verifierad') AS drivers,
        (SELECT count(*)::int FROM user_verifications v JOIN users u ON u.id = v.user_id
           WHERE u.status = 'aktiv' AND v.status IN ('ej_verifierad', 'vantar_fysisk_verifiering')) AS unverified,
        (SELECT count(*)::int FROM user_verifications v JOIN users u ON u.id = v.user_id
           WHERE u.status = 'aktiv' AND v.status = 'vantar_fysisk_verifiering') AS awaiting_physical,
        (SELECT count(*)::int FROM channels WHERE kind = 'kanal' AND NOT is_archived) AS channels,
        (SELECT count(*)::int FROM channels WHERE kind IN ('privat_grupp', 'offentlig_grupp') AND NOT is_archived) AS group_chats,
        (SELECT count(*)::int FROM invitations WHERE revoked_at IS NULL AND expires_at > now() AND uses < max_uses) AS open_invitations`;
    const recent = await sql`
      SELECT a.id, a.action, a.created_at, a.target_id, ap.display_name AS actor_name, tp.display_name AS target_name
      FROM audit_log a LEFT JOIN user_profiles ap ON ap.user_id = a.actor_id LEFT JOIN user_profiles tp ON tp.user_id = a.target_user_id
      ORDER BY a.id DESC LIMIT 8`;
    return { stats, recent };
  });

  // ─────────── Metadata för gränssnittet (vad får JUST DENNA admin göra) ───────────
  app.get('/meta', { config: { access: { permission: 'admin.panel.access' } } }, async (req) => {
    const { eff } = requireAuth(req);
    return {
      roles: ASSIGNABLE_ROLE_KEYS.map((k) => ({
        key: k, name: ROLES[k].name, rank: ROLES[k].rank, requiresVerification: ROLES[k].requiresVerification,
        canAssign: !!ROLES[k].assignPermission && eff.permissions.includes(ROLES[k].assignPermission!),
      })),
      permissions: (Object.keys(PERMISSIONS) as Permission[]).map((k) => ({
        key: k, label: PERMISSIONS[k].label, category: PERMISSIONS[k].category,
        canAllow: eff.rank >= PERMISSIONS[k].grantRank && eff.permissions.includes(k),
      })),
      myPermissions: eff.permissions,
      myRank: eff.rank,
    };
  });

  // ─────────── Verifieringsöversikt ───────────
  app.get('/verifications', { config: { access: { permission: 'verification.manage' } } }, async (req) => {
    const q = parse(verificationTabQuery, req.query);
    const search = q.q ? sql`AND (u.username ILIKE ${likePattern(q.q)} OR p.display_name ILIKE ${likePattern(q.q)})` : sql``;
    const base = (where: postgres.PendingQuery<postgres.Row[]>) => sql`
      SELECT u.id, u.username, p.display_name, p.avatar_url, v.status AS verification,
             v.changed_at AS last_verification_at, cb.display_name AS responsible_admin,
             coalesce((SELECT array_agg(r.key ORDER BY r.rank) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                       WHERE ur.user_id = u.id AND ur.revoked_at IS NULL), '{}') AS roles
      FROM users u JOIN user_profiles p ON p.user_id = u.id JOIN user_verifications v ON v.user_id = u.id
      LEFT JOIN user_profiles cb ON cb.user_id = v.changed_by
      WHERE u.status = 'aktiv' ${where} ${search}
      ORDER BY v.changed_at DESC LIMIT 200`;

    if (q.tab === 'forare' || q.tab === 'kvallslista' || q.tab === 'sasongslista') {
      // Listposter: användare, tilldelande admin, datum, status och anteckning
      const rows = await sql`
        SELECT u.id, u.username, p.display_name, p.avatar_url, v.status AS verification,
               ur.granted_at, ur.note, gb.display_name AS granted_by_name,
               v.changed_at AS last_verification_at, cb.display_name AS responsible_admin,
               coalesce((SELECT array_agg(r2.key ORDER BY r2.rank) FROM user_roles x JOIN roles r2 ON r2.id = x.role_id
                         WHERE x.user_id = u.id AND x.revoked_at IS NULL), '{}') AS roles
        FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        JOIN users u ON u.id = ur.user_id JOIN user_profiles p ON p.user_id = u.id
        JOIN user_verifications v ON v.user_id = u.id
        LEFT JOIN user_profiles gb ON gb.user_id = ur.granted_by
        LEFT JOIN user_profiles cb ON cb.user_id = v.changed_by
        WHERE r.key = ${q.tab} AND ur.revoked_at IS NULL AND u.status = 'aktiv' ${search}
        ORDER BY ur.granted_at DESC LIMIT 500`;
      return { tab: q.tab, rows };
    }
    if (q.tab === 'aterkallade') {
      const users = await base(sql`AND v.status = 'aterkallad'`);
      const revokedRoles = await sql`
        SELECT ur.id, u.id AS user_id, u.username, p.display_name, r.key AS role, ur.revoked_at, ur.revoke_reason,
               rb.display_name AS revoked_by_name
        FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id
        JOIN user_profiles p ON p.user_id = u.id LEFT JOIN user_profiles rb ON rb.user_id = ur.revoked_by
        WHERE ur.revoked_at IS NOT NULL AND r.key <> 'bas' AND u.status <> 'raderad' ${search}
        ORDER BY ur.revoked_at DESC LIMIT 200`;
      return { tab: q.tab, rows: users, revokedRoles };
    }
    const where = {
      ej_verifierade: sql`AND v.status IN ('ej_verifierad', 'vantar_fysisk_verifiering')`,
      verifierade: sql`AND v.status = 'verifierad'`,
      avslagna: sql`AND v.status = 'avslagen'`,
    }[q.tab];
    return { tab: q.tab, rows: await base(where) };
  });

  // ─────────── Skanna personens QR-kod vid fysisk verifiering ───────────
  // Ger bara tillbaka vem koden tillhör. Själva verifieringen görs sedan med en vanlig åtgärd.
  app.post('/verifications/scan', { config: { access: { permission: 'verification.manage' }, rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { session } = requireAuth(req);
    const { code } = parse(scanIdCodeBody, req.body);
    const userId = readIdCode(app.deps.config.APP_ENCRYPTION_KEY, code);
    if (!userId) throw new HttpError(400, 'ogiltig_kod', 'Koden är ogiltig eller har gått ut. Be personen visa en ny.');
    const [u] = await sql<{ id: string; username: string; displayName: string; verification: string }[]>`
      SELECT u.id, u.username, p.display_name, v.status AS verification
      FROM users u JOIN user_profiles p ON p.user_id = u.id JOIN user_verifications v ON v.user_id = u.id
      WHERE u.id = ${userId} AND u.status = 'aktiv'`;
    if (!u) throw notFound();
    await audit(sql, { actorId: session.userId, action: 'verifiering.qr_skannad', targetUserId: u.id, targetType: 'user', targetId: u.id, ip: req.ipSealed });
    return { user: u };
  });

  // ─────────── Inbjudningar (ger alltid endast BAS) ───────────
  app.get('/invitations', { config: { access: { permission: 'invitation.manage' } } }, async () => {
    return sql`
      SELECT i.id, i.email, i.max_uses, i.uses, i.expires_at, i.revoked_at, i.created_at, p.display_name AS created_by_name,
             (i.revoked_at IS NULL AND i.expires_at > now() AND i.uses < i.max_uses) AS active
      FROM invitations i LEFT JOIN user_profiles p ON p.user_id = i.created_by
      ORDER BY i.created_at DESC LIMIT 200`;
  });

  app.post('/invitations', { config: { access: { permission: 'invitation.manage' } } }, async (req, reply) => {
    const { session } = requireAuth(req);
    const b = parse(createInvitationBody, req.body);
    const token = randomToken(24);
    const [inv] = await withTx(sql, req.ipSealed, async (tx) => {
      const r = await tx<{ id: string }[]>`
        INSERT INTO invitations (token_hash, created_by, email, max_uses, expires_at)
        VALUES (${sha256(token)}, ${session.userId}, ${b.email ?? null}, ${b.maxUses}, now() + make_interval(hours => ${b.expiresInHours}))
        RETURNING id`;
      await audit(tx, { actorId: session.userId, action: 'inbjudan.skapad', targetType: 'inbjudan', targetId: r[0]!.id,
        after: { email: b.email ?? null, maxAnvandningar: b.maxUses, timmar: b.expiresInHours }, ip: req.ipSealed });
      return r;
    });
    // Länken visas bara en gång – endast hashen lagras.
    return reply.status(201).send({ id: inv!.id, link: `${app.deps.config.PUBLIC_ORIGIN}/registrera?kod=${token}` });
  });

  app.delete<{ Params: { id: string } }>('/invitations/:id', { config: { access: { permission: 'invitation.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    if (!UUID_RE.test(req.params.id)) throw notFound();
    await withTx(sql, req.ipSealed, async (tx) => {
      const r = await tx`UPDATE invitations SET revoked_at = now(), revoked_by = ${session.userId}
                         WHERE id = ${req.params.id} AND revoked_at IS NULL RETURNING id`;
      if (!r.length) throw notFound('Inbjudan finns inte eller är redan återkallad.');
      await audit(tx, { actorId: session.userId, action: 'inbjudan.aterkallad', targetType: 'inbjudan', targetId: req.params.id, ip: req.ipSealed });
    });
    return { ok: true };
  });

  // ─────────── Revisionslogg (endast läsning – kan inte ändras) ───────────
  app.get('/audit', { config: { access: { permission: 'audit.view' } } }, async (req) => {
    const q = parse(auditQuery, req.query);
    const rows = await sql`
      SELECT a.id, a.created_at, a.action, a.target_type, a.target_id, a.before, a.after, a.ip_enc,
             a.actor_id, ap.display_name AS actor_name, au.username AS actor_username,
             a.target_user_id, tp.display_name AS target_name, tu.username AS target_username
      FROM audit_log a
      LEFT JOIN user_profiles ap ON ap.user_id = a.actor_id LEFT JOIN users au ON au.id = a.actor_id
      LEFT JOIN user_profiles tp ON tp.user_id = a.target_user_id LEFT JOIN users tu ON tu.id = a.target_user_id
      WHERE true
        ${q.before ? sql`AND a.id < ${q.before}` : sql``}
        ${q.action ? sql`AND a.action = ${q.action}` : sql``}
        ${q.targetUserId ? sql`AND a.target_user_id = ${q.targetUserId}` : sql``}
        ${q.q ? sql`AND (a.action ILIKE ${likePattern(q.q)} OR tu.username ILIKE ${likePattern(q.q)} OR au.username ILIKE ${likePattern(q.q)}
                        OR tp.display_name ILIKE ${likePattern(q.q)} OR a.target_id ILIKE ${likePattern(q.q)})` : sql``}
      ORDER BY a.id DESC LIMIT 100`;
    const { brokenAt } = (await sql<{ brokenAt: number | null }[]>`SELECT audit_verify_chain() AS broken_at`)[0]!;
    // IP-nätet är krypterat i databasen och visas bara för superadmin.
    const showIp = requireAuth(req).eff.permissions.includes('settings.security.manage');
    const entries = rows.map(({ ipEnc, ...r }) => ({ ...r, ipPrefix: showIp ? openIp(app.deps.cipher, ipEnc as Buffer | null) : null }));
    return { entries, nextBefore: rows.length === 100 ? rows[rows.length - 1]!.id : null, chainIntact: brokenAt === null, brokenAt };
  });
}
