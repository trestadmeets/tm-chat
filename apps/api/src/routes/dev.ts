import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../validate';
import { notFound } from '../errors';
import { createSession, SESSION_TTL_DAYS } from '../services/sessions';
import { securityLog } from '../services/audit';

/**
 * ENDAST FÖR LOKAL TESTNING. Registreras bara när DEV_SNABBINLOGGNING=på, vilket konfigurationen
 * bara tillåter med NODE_ENV=development och en http-adress. I produktion finns routerna inte alls.
 *
 * Gör det möjligt att klicka runt som varje roll utan lösenord och tvåstegskod. Ändrar inga roller
 * eller behörigheter: man blir inloggad som kontot precis som det är, och allt annat kontrolleras
 * som vanligt.
 */
export default async function devRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const cfg = app.deps.config;
  app.log.warn('DEV_SNABBINLOGGNING är på – vem som helst som når den här servern kan logga in som vilket konto som helst.');

  app.get('/accounts', { config: { access: 'public' } }, async () => {
    const accounts = await sql<{ username: string; alias: string; roles: string[]; verification: string }[]>`
      SELECT u.username, p.display_name AS alias, v.status AS verification,
             coalesce(array(SELECT er.key FROM effective_roles(u.id) er WHERE er.key <> 'bas' ORDER BY er.rank DESC), '{}') AS roles
      FROM users u JOIN user_profiles p ON p.user_id = u.id JOIN user_verifications v ON v.user_id = u.id
      WHERE u.status = 'aktiv' ORDER BY u.created_at LIMIT 50`;
    return { accounts };
  });

  app.post('/login', { config: { access: 'public' } }, async (req, reply) => {
    const { username } = parse(z.object({ username: z.string().min(1).max(64) }).strict(), req.body);
    const [u] = await sql<{ id: string }[]>`SELECT id FROM users WHERE username = ${username} AND status = 'aktiv'`;
    if (!u) throw notFound('Kontot finns inte.');
    const { token } = await createSession(sql, u.id, { mfaVerified: true, userAgent: req.headers['user-agent'], ip: req.ipSealed });
    await securityLog(sql, u.id, 'inloggning.lyckad', req.ipSealed, { snabbinloggning: true });
    reply.setCookie(cfg.cookieName, token, { httpOnly: true, secure: cfg.secureCookies, sameSite: 'lax', path: '/', maxAge: SESSION_TTL_DAYS * 86400 });
    return { ok: true };
  });
}
