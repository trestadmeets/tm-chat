import type { FastifyInstance } from 'fastify';
import { changePasswordBody, mfaDisableBody, mfaEnableBody, updateOwnProfileBody, aliasDiffersFromUsername } from '@tm/shared';
import { parse } from '../validate';
import { withTx } from '../db';
import { HttpError, notFound } from '../errors';
import { requireAuth } from '../plugins/auth';
import { hashPassword, verifyPassword } from '../services/passwords';
import { revokeAllSessions } from '../services/sessions';
import { beginEnrollment, confirmEnrollment, disableMfa, verifySecondFactor } from '../services/mfa';
import { MFA_REQUIRED_RANK } from '../services/permissions';
import { audit, securityLog } from '../services/audit';
import { issueIdCode } from '../services/idcode';

export default async function meRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher } = app.deps;
  const incomplete = { access: 'authenticated' as const, allowIncompleteAccount: true };

  // Personlig QR-kod att visa för en administratör vid fysisk verifiering. Bara för den som
  // ännu inte är verifierad. Koden ändrar ingenting – den visar bara vem man är.
  app.get('/id-code', { config: { access: 'authenticated', rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { session, eff } = requireAuth(req);
    if (eff.verified) throw new HttpError(409, 'redan_verifierad', 'Du är redan verifierad.');
    return issueIdCode(app.deps.config.APP_ENCRYPTION_KEY, session.userId);
  });

  // Endast alias, statusrad och tema. Schemat är strikt: fält som
  // "roles", "verification" eller "isAdmin" avvisas med 400.
  app.patch('/profile', { config: { access: { permission: 'profile.edit_own' } } }, async (req) => {
    const { session } = requireAuth(req);
    const b = parse(updateOwnProfileBody, req.body);
    if (b.displayName !== undefined) {
      const [u] = await sql<{ username: string }[]>`SELECT username FROM users WHERE id = ${session.userId}`;
      if (!aliasDiffersFromUsername(b.displayName, u!.username)) {
        throw new HttpError(400, 'ogiltigt_alias', 'Aliaset får inte vara samma som användarnamnet.');
      }
    }
    await sql`UPDATE user_profiles SET
        display_name = coalesce(${b.displayName ?? null}, display_name),
        status_text  = ${b.statusText === undefined ? sql`status_text` : b.statusText},
        theme        = coalesce(${b.theme ?? null}, theme)
      WHERE user_id = ${session.userId}`;
    return { ok: true };
  });

  app.post('/password', { config: incomplete }, async (req) => {
    const { session } = requireAuth(req);
    const b = parse(changePasswordBody, req.body);
    const [c] = await sql<{ passwordHash: string }[]>`SELECT password_hash FROM credentials WHERE user_id = ${session.userId}`;
    if (!(await verifyPassword(c?.passwordHash ?? null, b.currentPassword))) {
      throw new HttpError(400, 'fel_losenord', 'Nuvarande lösenord är fel.');
    }
    if (b.currentPassword === b.newPassword) throw new HttpError(400, 'samma_losenord', 'Välj ett nytt lösenord.');
    const h = await hashPassword(b.newPassword);
    await withTx(sql, req.ipPrefix, async (tx) => {
      await tx`UPDATE credentials SET password_hash = ${h}, changed_at = now() WHERE user_id = ${session.userId}`;
      await tx`UPDATE users SET must_change_password = false WHERE id = ${session.userId}`;
      await revokeAllSessions(tx, session.userId, session.id);
      await securityLog(tx, session.userId, 'losenord.bytt', req.ipPrefix);
    });
    return { ok: true };
  });

  app.post('/mfa/setup', { config: incomplete }, async (req) => {
    const { session } = requireAuth(req);
    const [m] = await sql`SELECT 1 FROM mfa_totp WHERE user_id = ${session.userId} AND enabled_at IS NOT NULL`;
    if (m) throw new HttpError(409, 'redan_aktiv', 'Tvåstegsverifiering är redan aktiverad.');
    return beginEnrollment(sql, cipher, session.userId, session.username);
  });

  app.post('/mfa/enable', { config: incomplete }, async (req) => {
    const { session } = requireAuth(req);
    const b = parse(mfaEnableBody, req.body);
    const codes = await withTx(sql, req.ipPrefix, async (tx) => {
      const c = await confirmEnrollment(tx, cipher, session.userId, b.code);
      if (!c) return null;
      // Denna session har nu bevisat andra faktorn
      await tx`UPDATE sessions SET mfa_verified = true WHERE id = ${session.id}`;
      await securityLog(tx, session.userId, 'mfa.aktiverad', req.ipPrefix);
      return c;
    });
    if (!codes) throw new HttpError(400, 'fel_kod', 'Fel kod. Kontrollera att klockan i telefonen stämmer och försök igen.');
    return { recoveryCodes: codes };
  });

  app.post('/mfa/disable', { config: { access: 'authenticated' } }, async (req) => {
    const { session, eff } = requireAuth(req);
    const b = parse(mfaDisableBody, req.body);
    if (eff.rank >= MFA_REQUIRED_RANK) {
      throw new HttpError(403, 'mfa_kravs', 'Din roll kräver tvåstegsverifiering. Den kan inte stängas av.');
    }
    const [c] = await sql<{ passwordHash: string }[]>`SELECT password_hash FROM credentials WHERE user_id = ${session.userId}`;
    if (!(await verifyPassword(c?.passwordHash ?? null, b.password))) throw new HttpError(400, 'fel_losenord', 'Fel lösenord.');
    await withTx(sql, req.ipPrefix, async (tx) => {
      if (!(await verifySecondFactor(tx, cipher, session.userId, b.code))) throw new HttpError(400, 'fel_kod', 'Fel kod.');
      await disableMfa(tx, session.userId);
      await securityLog(tx, session.userId, 'mfa.avaktiverad', req.ipPrefix);
    });
    return { ok: true };
  });

  app.get('/sessions', { config: { access: 'authenticated' } }, async (req) => {
    const { session } = requireAuth(req);
    const rows = await sql<{ id: string; userAgent: string | null; createdAt: Date; lastUsedAt: Date }[]>`
      SELECT id, user_agent, created_at, last_used_at FROM sessions
      WHERE user_id = ${session.userId} AND revoked_at IS NULL AND expires_at > now() ORDER BY last_used_at DESC`;
    return rows.map((r) => ({ ...r, current: r.id === session.id }));
  });

  app.delete<{ Params: { id: string } }>('/sessions/:id', { config: { access: 'authenticated' } }, async (req) => {
    const { session } = requireAuth(req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw notFound();
    const r = await sql`UPDATE sessions SET revoked_at = now()
      WHERE id = ${req.params.id} AND user_id = ${session.userId} AND revoked_at IS NULL RETURNING id`;
    if (!r.length) throw notFound();
    await audit(sql, { actorId: session.userId, action: 'session.utloggad', targetUserId: session.userId, targetId: req.params.id, ip: req.ipPrefix });
    return { ok: true };
  });
}
