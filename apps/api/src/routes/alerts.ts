import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../plugins/auth';
import { audit } from '../services/audit';

/**
 * POLIS-larm. En administratör trycker på knappen i en infokanal, och samma bild skickas till alla
 * infokanaler: Förarlista, Kvällslista, Säsongslista och tävlingskanalerna.
 *
 * Bilden skickas krypterad från administratörens app, så servern kan inte skicka den själv. Servern
 * bestämmer däremot vilka kanaler som får larmet, loggar det och svarar med rummen. Bara kanaler som
 * redan finns kommer med: en tävling utan kanal (eller en avslutad tävling) får inget larm, och inga
 * kanaler skapas här. Kanaler som har stängts efter en wipe hoppas över.
 */
export default async function alertRoutes(app: FastifyInstance) {
  const { sql } = app;
  const { push } = app.deps;

  const targets = (userId: string) => sql<{ id: string; name: string; matrixRoomId: string; kind: 'lista' | 'tavling' }[]>`
    SELECT c.id, c.name, c.matrix_room_id, CASE WHEN c.info_list IS NOT NULL THEN 'lista' ELSE 'tavling' END AS kind
    FROM user_channel_access(${userId}) a
    JOIN channels c ON c.id = a.channel_id
    LEFT JOIN competitions t ON t.id = c.competition_id
    WHERE a.can_write AND c.matrix_room_id IS NOT NULL AND c.closed_at IS NULL AND NOT c.is_archived
      AND (c.info_list IS NOT NULL OR (c.competition_id IS NOT NULL AND t.status <> 'avslutad'))
    ORDER BY c.info_list IS NULL, c.name`;

  /** Vilka kanaler ett larm skulle gå till. Visas i bekräftelsen innan något skickas. */
  app.get('/police', { config: { access: { permission: 'alert.police' } } }, async (req) => {
    const { session } = requireAuth(req);
    return { channels: await targets(session.userId) };
  });

  /** Larmet skickas: loggas här, och appen skickar bilden till rummen i svaret. */
  app.post('/police', { config: { access: { permission: 'alert.police' }, rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const { session } = requireAuth(req);
    const channels = await targets(session.userId);
    await audit(sql, {
      actorId: session.userId, action: 'larm.polis', targetType: 'larm', targetId: null,
      after: { kanaler: channels.map((c) => c.name) }, ip: req.ipSealed,
    });
    void notify(session.userId, channels.map((c) => c.id)).catch((err) => app.log.error({ err }, 'Kunde inte skicka POLIS-notis'));
    return { channels };
  });

  /**
   * Pushnotis till alla som läser någon av kanalerna, utom den som larmade. Var och en får en notis,
   * som öppnar den första av kanalerna hen kan läsa.
   */
  async function notify(sender: string, channelIds: string[]) {
    if (!push.enabled) return;
    const byUrl = new Map<string, string[]>();
    const seen = new Set<string>([sender]);
    for (const id of channelIds) {
      for (const u of await push.readers(id)) {
        if (seen.has(u)) continue;
        seen.add(u);
        const url = `/kanal/${id}`;
        byUrl.set(url, [...(byUrl.get(url) ?? []), u]);
      }
    }
    for (const [url, to] of byUrl) {
      await push.send(to, 'polis', { kind: 'polis', title: 'POLIS PÅ PLATS', body: 'Larm från administratörerna. Öppna appen.', url, tag: 'polis' });
    }
  }
}
