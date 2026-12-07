import type { FastifyInstance } from 'fastify';
import {
  adminCreateUserBody, adminUpdateUserBody, assignRoleBody, overrideBody, reasonBody, userListQuery, verificationBody,
  ROLES, VERIFICATION_ACTIONS, type Permission, type RoleKey, type VerificationAction,
  aliasDiffersFromUsername,
} from '@tm/shared';
import { parse } from '../../validate';
import { withTx } from '../../db';
import { conflict, forbidden, HttpError, notFound } from '../../errors';
import { requireAuth } from '../../plugins/auth';
import { assertNotLastSuperadmin, likePattern, lockTarget, uuidParam } from '../../services/admin';
import { audit } from '../../services/audit';
import { revokeAllSessions } from '../../services/sessions';
import { hashPassword, temporaryPassword } from '../../services/passwords';
import { createAccount } from '../../services/accounts';
import { PermissionService } from '../../services/permissions';

/** Tillåtna övergångar för verifieringsstatus. */
const ALLOWED_FROM: Record<VerificationAction, string[]> = {
  markera_vantande: ['ej_verifierad', 'avslagen', 'aterkallad'],
  verifiera: ['ej_verifierad', 'vantar_fysisk_verifiering', 'avslagen', 'aterkallad'],
  avsla: ['ej_verifierad', 'vantar_fysisk_verifiering'],
  aterkalla: ['verifierad'],
};

export default async function usersRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { events } = app.deps;
  const notify = (userId: string) => events.toUser(userId, { type: 'permissions.changed' }).catch(() => {});

  // ─────────── Lista och sök ───────────
  app.get('/', { config: { access: { permission: 'user.view' } } }, async (req) => {
    const q = parse(userListQuery, req.query);
    const limit = 50;
    const rows = await sql`
      SELECT u.id, u.username, u.email, u.status, u.created_at, u.last_seen_at, p.display_name, p.avatar_url,
             v.status AS verification, v.changed_at AS verification_changed_at,
             coalesce((SELECT array_agg(r.key ORDER BY r.rank) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                       WHERE ur.user_id = u.id AND ur.revoked_at IS NULL), '{}') AS roles,
             count(*) OVER()::int AS total
      FROM users u JOIN user_profiles p ON p.user_id = u.id JOIN user_verifications v ON v.user_id = u.id
      WHERE true
        ${q.q ? sql`AND (u.username ILIKE ${likePattern(q.q)} OR p.display_name ILIKE ${likePattern(q.q)} OR u.email ILIKE ${likePattern(q.q)})` : sql``}
        ${q.status ? sql`AND u.status = ${q.status}` : sql`AND u.status <> 'raderad'`}
        ${q.verification ? sql`AND v.status = ${q.verification}` : sql``}
        ${q.role ? sql`AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                                   WHERE ur.user_id = u.id AND ur.revoked_at IS NULL AND r.key = ${q.role})` : sql``}
      ORDER BY u.created_at DESC
      LIMIT ${limit} OFFSET ${(q.page - 1) * limit}`;
    return { users: rows.map(({ total: _t, ...r }) => r), total: (rows[0]?.total as number) ?? 0, page: q.page, pageSize: limit };
  });

  // ─────────── Skapa konto (alltid BAS, med engångslösenord) ───────────
  app.post('/', { config: { access: { permission: 'user.manage' } } }, async (req, reply) => {
    const { session } = requireAuth(req);
    const b = parse(adminCreateUserBody, req.body);
    const tempPassword = temporaryPassword();
    const passwordHash = await hashPassword(tempPassword);
    const id = await withTx(sql, req.ipSealed, async (tx) => {
      if ((await tx`SELECT 1 FROM users WHERE username = ${b.username}`).length) throw conflict('Användarnamnet är upptaget.');
      const id = await createAccount(tx, { ...b, passwordHash, mustChangePassword: true });
      await audit(tx, { actorId: session.userId, action: 'konto.skapat_av_admin', targetUserId: id, after: { username: b.username }, ip: req.ipSealed });
      return id;
    });
    return reply.status(201).send({ id, temporaryPassword: tempPassword });
  });

  // ─────────── Detaljvy ───────────
  app.get<{ Params: { id: string } }>('/:id', { config: { access: { permission: 'user.view' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const [user] = await sql`
      SELECT u.id, u.username, u.email, u.status, u.created_at, u.last_seen_at, u.must_change_password,
             p.display_name, p.avatar_url, p.status_text,
             (SELECT enabled_at IS NOT NULL FROM mfa_totp WHERE user_id = u.id) AS mfa_enabled,
             (SELECT count(*)::int FROM sessions WHERE user_id = u.id AND revoked_at IS NULL AND expires_at > now()) AS active_sessions
      FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ${id}`;
    if (!user) throw notFound('Användaren hittades inte');
    const [verification] = await sql`
      SELECT v.status, v.changed_at, v.verified_at, v.note,
             cb.display_name AS changed_by_name, vb.display_name AS verified_by_name
      FROM user_verifications v
      LEFT JOIN user_profiles cb ON cb.user_id = v.changed_by
      LEFT JOIN user_profiles vb ON vb.user_id = v.verified_by
      WHERE v.user_id = ${id}`;
    const verificationEvents = await sql`
      SELECT e.id, e.action, e.old_status, e.new_status, e.note, e.created_at, p.display_name AS performed_by_name
      FROM verification_events e LEFT JOIN user_profiles p ON p.user_id = e.performed_by
      WHERE e.user_id = ${id} ORDER BY e.id DESC LIMIT 50`;
    const roleHistory = await sql`
      SELECT ur.id, r.key, r.name, ur.granted_at, ur.expires_at, ur.note, ur.revoked_at, ur.revoke_reason,
             gb.display_name AS granted_by_name, rb.display_name AS revoked_by_name
      FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      LEFT JOIN user_profiles gb ON gb.user_id = ur.granted_by
      LEFT JOIN user_profiles rb ON rb.user_id = ur.revoked_by
      WHERE ur.user_id = ${id} ORDER BY ur.id DESC`;
    const overrides = await sql`
      SELECT p.key AS permission, p.label, o.effect, o.granted_at, gb.display_name AS granted_by_name
      FROM user_permission_overrides o JOIN permissions p ON p.id = o.permission_id
      LEFT JOIN user_profiles gb ON gb.user_id = o.granted_by
      WHERE o.user_id = ${id} AND o.revoked_at IS NULL ORDER BY p.key`;
    const eff = await PermissionService.compute(sql, id);
    const { canManage } = (await sql<{ canManage: boolean }[]>`SELECT can_manage(${session.userId}, ${id}) AS can_manage`)[0]!;
    return {
      user, verification, verificationEvents,
      activeRoles: roleHistory.filter((r) => !r.revokedAt && !(r.expiresAt && new Date(r.expiresAt as string) <= new Date())),
      roleHistory,
      overrides,
      effectivePermissions: eff.permissions,
      effectiveRoles: eff.roles,
      canManage,
      isSelf: id === session.userId,
    };
  });

  // ─────────── Grunduppgifter ───────────
  app.patch<{ Params: { id: string } }>('/:id', { config: { access: { permission: 'user.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const b = parse(adminUpdateUserBody, req.body);
    await withTx(sql, req.ipSealed, async (tx) => {
      await lockTarget(tx, session.userId, id);
      const [before] = await tx`SELECT u.email, p.display_name FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ${id}`;
      if (b.displayName !== undefined) {
        const [u] = await tx<{ username: string }[]>`SELECT username FROM users WHERE id = ${id}`;
        if (u && !aliasDiffersFromUsername(b.displayName, u.username)) {
          throw new HttpError(400, 'ogiltigt_alias', 'Aliaset får inte vara samma som användarnamnet.');
        }
        await tx`UPDATE user_profiles SET display_name = ${b.displayName} WHERE user_id = ${id}`;
      }
      if (b.email !== undefined) await tx`UPDATE users SET email = ${b.email} WHERE id = ${id}`;
      await audit(tx, { actorId: session.userId, action: 'konto.uppgifter_andrade', targetUserId: id, before, after: b, ip: req.ipSealed });
    });
    return { ok: true };
  });

  // ─────────── Kontostatus ───────────
  const statusChange = (path: 'deactivate' | 'reactivate' | 'delete') =>
    app.post<{ Params: { id: string } }>(`/:id/${path}`, { config: { access: { permission: 'user.manage' } } }, async (req) => {
      const { session } = requireAuth(req);
      const id = uuidParam(req.params.id);
      const b = parse(reasonBody, req.body);
      await withTx(sql, req.ipSealed, async (tx) => {
        const t = await lockTarget(tx, session.userId, id);
        if (path === 'reactivate') {
          if (t.status !== 'inaktiverad') throw conflict('Kontot är inte inaktiverat.');
          await tx`UPDATE users SET status = 'aktiv' WHERE id = ${id}`;
        } else {
          if (t.status === 'raderad') throw conflict('Kontot är redan raderat.');
          if (path === 'deactivate' && t.status !== 'aktiv') throw conflict('Kontot är redan inaktiverat.');
          await assertNotLastSuperadmin(tx, id);
          if (path === 'delete') {
            // Mjuk radering: kontot avidentifieras men revisionshistoriken bevaras.
            await tx`UPDATE users SET status = 'raderad', email = NULL WHERE id = ${id}`;
            await tx`UPDATE user_profiles SET display_name = 'Raderad användare', avatar_url = NULL, status_text = NULL WHERE user_id = ${id}`;
            await tx`UPDATE user_roles SET revoked_at = now(), revoke_reason = 'konto_raderat' WHERE user_id = ${id} AND revoked_at IS NULL`;
            await tx`UPDATE credentials SET password_hash = '!raderad' WHERE user_id = ${id}`;
          } else {
            await tx`UPDATE users SET status = 'inaktiverad' WHERE id = ${id}`;
          }
          await revokeAllSessions(tx, id);
        }
        const action = { deactivate: 'konto.inaktiverat', reactivate: 'konto.ateraktiverat', delete: 'konto.raderat' }[path];
        await audit(tx, { actorId: session.userId, action, targetUserId: id, before: { status: t.status }, after: { orsak: b.reason ?? null }, ip: req.ipSealed });
      });
      await events.toUser(id, { type: 'account.disabled' }).catch(() => {});
      return { ok: true };
    });
  statusChange('deactivate');
  statusChange('reactivate');
  statusChange('delete');

  app.post<{ Params: { id: string } }>('/:id/sessions/revoke', { config: { access: { permission: 'user.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    await withTx(sql, req.ipSealed, async (tx) => {
      await lockTarget(tx, session.userId, id);
      await revokeAllSessions(tx, id);
      await audit(tx, { actorId: session.userId, action: 'konto.sessioner_aterkallade', targetUserId: id, ip: req.ipSealed });
    });
    await events.toUser(id, { type: 'session.revoked' }).catch(() => {});
    return { ok: true };
  });

  // ─────────── Verifiering (endast administratör, efter fysiskt möte) ───────────
  app.post<{ Params: { id: string } }>('/:id/verification', { config: { access: { permission: 'verification.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const b = parse(verificationBody, req.body);
    const to = VERIFICATION_ACTIONS[b.action].to;
    await withTx(sql, req.ipSealed, async (tx) => {
      const t = await lockTarget(tx, session.userId, id);
      if (t.status !== 'aktiv') throw conflict('Kontot är inte aktivt.');
      if (!ALLOWED_FROM[b.action].includes(t.verification)) {
        throw conflict(`Åtgärden går inte att utföra när statusen är "${t.verification}".`);
      }
      if (b.action === 'avsla' || b.action === 'aterkalla') {
        await assertNotLastSuperadmin(tx, id);
        // Alla roller som kräver verifiering återkallas i samma transaktion.
        await tx`UPDATE user_roles ur SET revoked_at = now(), revoked_by = ${session.userId},
                   revoke_reason = ${b.action === 'avsla' ? 'verifiering_avslagen' : 'verifiering_aterkallad'}
                 FROM roles r WHERE r.id = ur.role_id AND r.requires_verification
                   AND ur.user_id = ${id} AND ur.revoked_at IS NULL`;
      }
      await tx`UPDATE user_verifications SET status = ${to}, changed_by = ${session.userId}, changed_at = now(), note = ${b.note ?? null}
               ${b.action === 'verifiera' ? tx`, verified_at = now(), verified_by = ${session.userId}` : tx``}
               WHERE user_id = ${id}`;
      await tx`INSERT INTO verification_events (user_id, performed_by, action, old_status, new_status, note)
               VALUES (${id}, ${session.userId}, ${b.action}, ${t.verification}, ${to}, ${b.note ?? null})`;
    });
    await notify(id);
    return { ok: true, status: to };
  });

  // ─────────── Roller (varje roll tilldelas separat) ───────────
  app.post<{ Params: { id: string } }>('/:id/roles', { config: { access: { permission: 'admin.panel.access' } } }, async (req, reply) => {
    const { session, eff } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const b = parse(assignRoleBody, req.body);
    const role = ROLES[b.role as RoleKey];
    if (!role.assignPermission || !eff.permissions.includes(role.assignPermission)) {
      throw forbidden(`Du saknar behörighet att tilldela ${role.name}.`);
    }
    await withTx(sql, req.ipSealed, async (tx) => {
      const t = await lockTarget(tx, session.userId, id);
      if (t.status !== 'aktiv') throw conflict('Roller kan bara tilldelas aktiva konton.');
      if (role.requiresVerification && t.verification !== 'verifierad') {
        throw new HttpError(409, 'ej_verifierad', `${role.name} kan bara tilldelas en person som har verifierats fysiskt.`);
      }
      await tx`SELECT * FROM expire_roles()`; // en utgången kvällsbiljett ska inte stå i vägen för en ny
      const existing = await tx`SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                                WHERE ur.user_id = ${id} AND r.key = ${b.role} AND ur.revoked_at IS NULL`;
      if (existing.length) throw conflict(`Personen har redan ${role.name}.`);
      await tx`INSERT INTO user_roles (user_id, role_id, granted_by, note)
               SELECT ${id}, id, ${session.userId}, ${b.note ?? null} FROM roles WHERE key = ${b.role}`;
    });
    await notify(id);
    return reply.status(201).send({ ok: true });
  });

  app.delete<{ Params: { id: string; role: string } }>('/:id/roles/:role', { config: { access: { permission: 'admin.panel.access' } } }, async (req) => {
    const { session, eff } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const key = req.params.role as RoleKey;
    const role = ROLES[key];
    if (!role || !role.assignPermission) throw notFound('Rollen finns inte eller kan inte tas bort.');
    if (!eff.permissions.includes(role.assignPermission)) throw forbidden(`Du saknar behörighet att ta bort ${role.name}.`);
    const b = parse(reasonBody, req.body);
    await withTx(sql, req.ipSealed, async (tx) => {
      await lockTarget(tx, session.userId, id);
      if (key === 'superadmin') await assertNotLastSuperadmin(tx, id);
      const r = await tx`UPDATE user_roles ur SET revoked_at = now(), revoked_by = ${session.userId}, revoke_reason = ${b.reason ?? null}
                         FROM roles r WHERE r.id = ur.role_id AND r.key = ${key} AND ur.user_id = ${id} AND ur.revoked_at IS NULL
                         RETURNING ur.id`;
      if (!r.length) throw notFound(`Personen har inte ${role.name}.`);
    });
    await notify(id);
    return { ok: true };
  });

  // ─────────── Individuella behörigheter ───────────
  app.post<{ Params: { id: string } }>('/:id/overrides', { config: { access: { permission: 'permission.override.manage' } } }, async (req, reply) => {
    const { session, eff } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const b = parse(overrideBody, req.body);
    await withTx(sql, req.ipSealed, async (tx) => {
      await lockTarget(tx, session.userId, id);
      if (b.effect === 'allow') {
        const [p] = await tx<{ grantRank: number }[]>`SELECT grant_rank FROM permissions WHERE key = ${b.permission}`;
        if (!p || eff.rank < p.grantRank || !eff.permissions.includes(b.permission as Permission)) {
          throw forbidden('Den här behörigheten kan inte ges som individuellt undantag av dig.');
        }
      }
      // Ersätt eventuellt befintligt undantag för samma behörighet
      await tx`UPDATE user_permission_overrides o SET revoked_at = now(), revoked_by = ${session.userId}
               FROM permissions p WHERE p.id = o.permission_id AND p.key = ${b.permission} AND o.user_id = ${id} AND o.revoked_at IS NULL`;
      await tx`INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by)
               SELECT ${id}, id, ${b.effect}, ${session.userId} FROM permissions WHERE key = ${b.permission}`;
    });
    await notify(id);
    return reply.status(201).send({ ok: true });
  });

  app.delete<{ Params: { id: string; permission: string } }>('/:id/overrides/:permission', { config: { access: { permission: 'permission.override.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    await withTx(sql, req.ipSealed, async (tx) => {
      await lockTarget(tx, session.userId, id);
      const r = await tx`UPDATE user_permission_overrides o SET revoked_at = now(), revoked_by = ${session.userId}
                         FROM permissions p WHERE p.id = o.permission_id AND p.key = ${req.params.permission}
                           AND o.user_id = ${id} AND o.revoked_at IS NULL RETURNING o.id`;
      if (!r.length) throw notFound('Undantaget finns inte.');
    });
    await notify(id);
    return { ok: true };
  });
}
