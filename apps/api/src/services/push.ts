import webpush from 'web-push';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type { Sql } from '../db';
import type { Config } from '../config';

/**
 * Pushnotiser (Web Push med VAPID).
 *
 * Servern räknar alltid fram mottagarna själv, ur samma behörigheter som styr vad var och en ser:
 * en notis om en plats går bara till dem som får se platsen, ett POLIS-larm bara till dem som läser
 * infokanalerna, och ett chattmeddelande bara till dem som är med i rummet. Dessutom krävs att kontot
 * är aktivt och verifierat, att personen inte har stängt av den sortens notiser, och att inloggningen
 * som prenumerationen hör till fortfarande gäller.
 *
 * Notisens innehåll krypteras för enheten (RFC 8291) så att pushtjänsten (Google, Apple, Mozilla)
 * inte kan läsa det. Platser och meddelandetext skickas aldrig i en notis, bara att något har hänt.
 */
export type PushCategory = 'platser' | 'polis' | 'tavling' | 'dm' | 'grupper' | 'infokanaler' | 'kanaler';
export const PUSH_CATEGORIES: PushCategory[] = ['platser', 'polis', 'tavling', 'dm', 'grupper', 'infokanaler', 'kanaler'];

export interface PushMessage {
  kind: 'plats' | 'polis' | 'tavling' | 'meddelande' | 'test';
  title: string;
  body: string;
  /** Sidan som öppnas när man trycker på notisen. Alltid en sökväg i appen. */
  url: string;
  /** Notiser med samma tagg ersätter varandra (t.ex. flera meddelanden i samma rum). */
  tag?: string;
}

interface Subscription { id: string; userId: string; endpoint: string; p256dh: string; auth: string }
export type PushTransport = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string, opts: webpush.RequestOptions) => Promise<{ statusCode: number }>;

/** Bara riktiga pushtjänster. Servern skickar aldrig något till en adress som en klient hittat på. */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/, /^push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];
export function isPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.username && !u.password && (u.port === '' || u.port === '443') && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch { return false; }
}

export class PushService {
  readonly enabled: boolean;
  readonly publicKey: string | null;
  /** Byts ut i testerna. */
  transport: PushTransport;

  constructor(private sql: Sql, private redis: Redis, config: Config, private log?: FastifyBaseLogger) {
    this.enabled = Boolean(config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY);
    this.publicKey = config.VAPID_PUBLIC_KEY ?? null;
    const vapid = this.enabled
      ? { subject: config.VAPID_SUBJECT ?? config.PUBLIC_ORIGIN, publicKey: config.VAPID_PUBLIC_KEY!, privateKey: config.VAPID_PRIVATE_KEY! }
      : null;
    this.transport = (sub, payload, opts) => webpush.sendNotification(sub, payload, { ...opts, ...(vapid ? { vapidDetails: vapid } : {}) });
  }

  setLogger(log: FastifyBaseLogger) { this.log = log; }

  /**
   * Skickar till de av personerna som vill ha den här sortens notiser. Fel loggas men kastas inte:
   * en notis får aldrig stoppa det som utlöste den.
   */
  async send(userIds: Iterable<string>, category: PushCategory | null, msg: PushMessage): Promise<number> {
    const ids = [...new Set(userIds)];
    if (!ids.length) return 0;
    try {
      const subs = await this.sql<Subscription[]>`
        SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth
        FROM push_subscriptions p
        JOIN sessions s ON s.id = p.session_id AND s.revoked_at IS NULL AND s.expires_at > now()
        JOIN users u ON u.id = p.user_id AND u.status = 'aktiv'
        LEFT JOIN notification_settings n ON n.user_id = p.user_id
        WHERE p.user_id IN ${this.sql(ids)}
          AND user_is_verified(p.user_id)
          ${category ? this.sql`AND coalesce(${this.sql(`n.${category}`)}, ${category !== 'kanaler'})` : this.sql``}`;
      let sent = 0;
      const payload = JSON.stringify(msg);
      const opts: webpush.RequestOptions = { TTL: msg.kind === 'polis' ? 1800 : 6 * 3600, urgency: msg.kind === 'polis' || msg.kind === 'plats' ? 'high' : 'normal', timeout: 10_000 };
      for (let i = 0; i < subs.length; i += 25) {
        await Promise.all(subs.slice(i, i + 25).map(async (s) => {
          try {
            await this.transport({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, opts);
            sent++;
            await this.sql`UPDATE push_subscriptions SET last_success_at = now(), failures = 0 WHERE id = ${s.id}`;
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            // Prenumerationen finns inte längre (appen avinstallerad, notiser avstängda): ta bort den.
            if (status === 404 || status === 410) await this.sql`DELETE FROM push_subscriptions WHERE id = ${s.id}`;
            else await this.sql`UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ${s.id}`;
            this.log?.warn({ status }, 'Pushnotis gick inte fram');
          }
        }));
      }
      await this.sql`DELETE FROM push_subscriptions WHERE failures >= 10`;
      return sent;
    } catch (err) {
      this.log?.error({ err }, 'Kunde inte skicka pushnotiser');
      return 0;
    }
  }

  /** Skickar högst en notis per person och rum inom en halv minut, så att en livlig chatt inte väcker telefonen hela tiden. */
  async throttle(userIds: string[], key: string, seconds = 30): Promise<string[]> {
    const out: string[] = [];
    for (const u of userIds) {
      const ok = await this.redis.set(`push:paus:${key}:${u}`, '1', 'EX', seconds, 'NX');
      if (ok) out.push(u);
    }
    return out;
  }

  // ─────────── Mottagare, räknade ur databasen ───────────

  /** Alla aktiva, verifierade som kan läsa kanalen just nu. */
  async readers(channelId: string): Promise<string[]> {
    const rows = await this.sql<{ id: string }[]>`
      SELECT u.id FROM users u CROSS JOIN LATERAL user_channel_access(u.id) a
      WHERE u.status = 'aktiv' AND a.channel_id = ${channelId} AND a.can_read`;
    return rows.map((r) => r.id);
  }

  async listChannel(list: 'forare' | 'kvall' | 'sasong'): Promise<string | null> {
    const [c] = await this.sql<{ id: string }[]>`SELECT id FROM channels WHERE info_list = ${list} AND NOT is_archived`;
    return c?.id ?? null;
  }
}
