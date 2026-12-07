import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ipRateKey } from '../crypto';
import { notificationSettingsBody, pushSubscribeBody, pushUnsubscribeBody } from '@tm/shared';
import { parse } from '../validate';
import { badRequest, HttpError } from '../errors';
import { requireAuth } from '../plugins/auth';
import { isPushEndpoint, PUSH_CATEGORIES } from '../services/push';

const DEFAULTS = { platser: true, polis: true, tavling: true, dm: true, grupper: true, infokanaler: true, kanaler: false };

/**
 * Pushnotiser: prenumerationer och inställningar. Prenumerationen hör till inloggningen den skapades
 * i. Loggar man ut, eller återkallas inloggningen, får enheten inga fler notiser.
 */
export default async function pushRoutes(app: FastifyInstance) {
  const { sql } = app;
  const { push, config } = app.deps;
  // Gränsen gäller per inloggning, så att flera i samma nät (t.ex. ett mobilnät) inte stoppar varandra.
  const perSession = (req: FastifyRequest) => `${ipRateKey(config.APP_ENCRYPTION_KEY, req.ip)}|${createHash('sha256').update(req.cookies[config.cookieName] ?? '').digest('hex').slice(0, 16)}`;

  app.get('/config', { config: { access: 'verified' } }, async () => ({ enabled: push.enabled, publicKey: push.publicKey }));

  app.post('/subscribe', { config: { access: 'verified', rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: perSession } } }, async (req) => {
    const { session } = requireAuth(req);
    if (!push.enabled) throw new HttpError(409, 'push_av', 'Pushnotiser är inte påslagna på servern.');
    const b = parse(pushSubscribeBody, req.body);
    if (!isPushEndpoint(b.endpoint)) throw badRequest('Okänd pushtjänst.');
    // Samma enhet kan ha bytt konto: prenumerationen flyttas till den som är inloggad nu.
    await sql`
      INSERT INTO push_subscriptions (user_id, session_id, endpoint, p256dh, auth, device)
      VALUES (${session.userId}, ${session.id}, ${b.endpoint}, ${b.keys.p256dh}, ${b.keys.auth}, ${b.device ?? null})
      ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, session_id = EXCLUDED.session_id,
        p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, device = EXCLUDED.device, failures = 0, created_at = now()`;
    return { ok: true };
  });

  app.post('/unsubscribe', { config: { access: 'authenticated', allowIncompleteAccount: true } }, async (req) => {
    const { session } = requireAuth(req);
    const b = parse(pushUnsubscribeBody, req.body);
    await sql`DELETE FROM push_subscriptions WHERE endpoint = ${b.endpoint} AND user_id = ${session.userId}`;
    return { ok: true };
  });

  app.get('/settings', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const [s] = await sql<Record<string, boolean>[]>`
      SELECT ${sql(PUSH_CATEGORIES)} FROM notification_settings WHERE user_id = ${session.userId}`;
    const [d] = await sql<{ devices: number }[]>`
      SELECT count(*)::int AS devices FROM push_subscriptions p JOIN sessions s ON s.id = p.session_id
      WHERE p.user_id = ${session.userId} AND s.revoked_at IS NULL AND s.expires_at > now()`;
    return { settings: { ...DEFAULTS, ...s }, devices: d!.devices };
  });

  app.put('/settings', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const b = parse(notificationSettingsBody, req.body);
    const [cur] = await sql<Record<string, boolean>[]>`SELECT ${sql(PUSH_CATEGORIES)} FROM notification_settings WHERE user_id = ${session.userId}`;
    const next = { ...DEFAULTS, ...cur, ...b };
    await sql`
      INSERT INTO notification_settings ${sql({ userId: session.userId, ...next }, 'userId', ...PUSH_CATEGORIES)}
      ON CONFLICT (user_id) DO UPDATE SET ${sql(next, ...PUSH_CATEGORIES)}, updated_at = now()`;
    return { settings: next };
  });

  /** En testnotis till personens egna enheter. */
  app.post('/test', { config: { access: 'verified', rateLimit: { max: 5, timeWindow: '1 minute', keyGenerator: perSession } } }, async (req) => {
    const { session } = requireAuth(req);
    const sent = await push.send([session.userId], null, { kind: 'test', title: 'Trestad Meets', body: 'Notiserna fungerar på den här enheten.', url: '/installningar/notiser' });
    return { sent };
  });
}
