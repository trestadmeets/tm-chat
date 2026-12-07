import type { FastifyInstance, FastifyReply } from 'fastify';
import { loginBody, registerBody } from '@tm/shared';
import { parse } from '../validate';
import { withTx } from '../db';
import { HttpError, badRequest, notFound } from '../errors';
import { sha256 } from '../crypto';
import { hashPassword, verifyPassword } from '../services/passwords';
import { createSession, sessionCookieOptions } from '../services/sessions';
import { createAccount, sessionInfo } from '../services/accounts';
import { verifySecondFactor } from '../services/mfa';
import { audit, securityLog } from '../services/audit';

const LOCK_WINDOW_MIN = 15;
const LOCK_THRESHOLD = 5;
const GENERIC_LOGIN_ERROR = 'Fel användarnamn eller lösenord.';

export default async function authRoutes(app: FastifyInstance) {
  const { config: cfg, cipher } = app.deps;
  const sql = app.sql;

  const setSessionCookie = (reply: FastifyReply, token: string, remember: boolean) =>
    reply.setCookie(cfg.cookieName, token, sessionCookieOptions(cfg.secureCookies, remember));

  app.post('/login', {
    config: { access: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const body = parse(loginBody, req.body);
    const uHash = sha256(`login:${body.username}`);

    // Kontolåsning: för många misslyckade försök mot samma användarnamn
    const { failures, oldest } = (await sql<{ failures: number; oldest: Date | null }[]>`
      SELECT count(*)::int AS failures, min(created_at) AS oldest FROM login_attempts
      WHERE username_hash = ${uHash} AND NOT success
        AND created_at > now() - make_interval(mins => ${LOCK_WINDOW_MIN})
        AND created_at > coalesce((SELECT max(created_at) FROM login_attempts WHERE username_hash = ${uHash} AND success), '-infinity')`)[0]!;
    if (failures >= LOCK_THRESHOLD) {
      const mins = Math.max(1, Math.ceil(LOCK_WINDOW_MIN - (Date.now() - oldest!.getTime()) / 60000));
      throw new HttpError(429, 'konto_last', `För många misslyckade inloggningsförsök. Försök igen om ${mins} minuter.`);
    }

    const [u] = await sql<{ id: string; status: string; passwordHash: string; mfaEnabled: boolean }[]>`
      SELECT u.id, u.status, c.password_hash, (m.enabled_at IS NOT NULL) AS mfa_enabled
      FROM users u JOIN credentials c ON c.user_id = u.id LEFT JOIN mfa_totp m ON m.user_id = u.id
      WHERE u.username = ${body.username} AND u.status <> 'raderad'`;
    const ok = await verifyPassword(u?.passwordHash ?? null, body.password);

    const fail = async (msg = GENERIC_LOGIN_ERROR) => {
      await sql`INSERT INTO login_attempts (username_hash, ip_enc, success) VALUES (${uHash}, ${req.ipSealed}, false)`;
      if (u) await securityLog(sql, u.id, 'inloggning.misslyckad', req.ipSealed);
      throw new HttpError(401, 'inloggning_misslyckad', msg);
    };
    if (!u || !ok) return fail();
    if (u.status !== 'aktiv') return fail('Kontot är inaktiverat. Kontakta en administratör.');

    let mfaVerified = false;
    if (u.mfaEnabled) {
      if (!body.totp) return reply.send({ mfaRequired: true });
      const method = await withTx(sql, req.ipSealed, (tx) => verifySecondFactor(tx, cipher, u.id, body.totp!));
      if (!method) return fail('Fel verifieringskod.');
      mfaVerified = true;
      if (method === 'recovery') await securityLog(sql, u.id, 'mfa.aterstallningskod_anvand', req.ipSealed);
    }

    const { token } = await createSession(sql, u.id, { mfaVerified, userAgent: req.headers['user-agent'], ip: req.ipSealed, remember: body.remember });
    await sql`INSERT INTO login_attempts (username_hash, ip_enc, success) VALUES (${uHash}, ${req.ipSealed}, true)`;
    await securityLog(sql, u.id, 'inloggning.lyckad', req.ipSealed, { mfa: mfaVerified, komIhag: body.remember });
    setSessionCookie(reply, token, body.remember);
    return { ok: true };
  });

  app.get<{ Params: { code: string } }>('/invite/:code', {
    config: { access: 'public', rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req) => {
    const [inv] = await sql<{ email: string | null }[]>`
      SELECT email FROM invitations WHERE token_hash = ${sha256(req.params.code)}
        AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses`;
    if (!inv) throw notFound('Inbjudan är ogiltig eller har gått ut.');
    return { valid: true, emailLocked: !!inv.email };
  });

  /** Om vem som helst kan skapa ett konto, eller bara den som har en inbjudan. */
  app.get('/registration', { config: { access: 'public' } }, async () => ({ open: cfg.OPPEN_REGISTRERING === 'på' }));

  app.post('/register', {
    config: { access: 'public', rateLimit: { max: 5, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const body = parse(registerBody, req.body);
    const passwordHash = await hashPassword(body.password);
    const userId = await withTx(sql, req.ipSealed, async (tx) => {
      // Låser och förbrukar inbjudan atomiskt (förhindrar dubbelanvändning)
      const [inv] = body.invite ? await tx<{ id: string; email: string | null }[]>`
        UPDATE invitations SET uses = uses + 1
        WHERE token_hash = ${sha256(body.invite)} AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses
        RETURNING id, email` : [];
      if (body.invite && !inv) throw badRequest('Inbjudan är ogiltig eller har gått ut.');
      if (!inv && cfg.OPPEN_REGISTRERING !== 'på') throw badRequest('Konton skapas bara via inbjudan från en administratör.');
      if (inv?.email && inv.email !== body.email) throw badRequest('Inbjudan gäller en annan e-postadress.');
      const taken = await tx`SELECT 1 FROM users WHERE username = ${body.username}`;
      if (taken.length) throw new HttpError(409, 'finns_redan', 'Användarnamnet är upptaget.');
      const id = await createAccount(tx, {
        username: body.username, displayName: body.displayName, email: body.email ?? inv?.email ?? undefined, passwordHash,
      });
      if (inv) {
        await tx`INSERT INTO invitation_uses (invitation_id, user_id) VALUES (${inv.id}, ${id})`;
        await audit(tx, { actorId: id, action: 'konto.registrerat', targetUserId: id, targetType: 'inbjudan', targetId: inv.id, ip: req.ipSealed });
      } else {
        // Öppen registrering: kontot ser ingenting förrän det är verifierat.
        await audit(tx, { actorId: id, action: 'konto.registrerat_oppet', targetUserId: id, ip: req.ipSealed });
      }
      return id;
    });
    const { token } = await createSession(sql, userId, { mfaVerified: false, userAgent: req.headers['user-agent'], ip: req.ipSealed, remember: body.remember });
    setSessionCookie(reply, token, body.remember);
    return reply.status(201).send({ ok: true });
  });

  app.get('/session', { config: { access: 'authenticated', allowIncompleteAccount: true } }, async (req) => sessionInfo(sql, req));

  app.post('/logout', { config: { access: 'authenticated', allowIncompleteAccount: true } }, async (req, reply) => {
    await sql`UPDATE sessions SET revoked_at = now() WHERE id = ${req.auth!.session.id}`;
    // Enheten får inga fler notiser när man loggat ut.
    await sql`DELETE FROM push_subscriptions WHERE session_id = ${req.auth!.session.id}`;
    reply.clearCookie(cfg.cookieName, { path: '/' });
    return { ok: true };
  });
}
