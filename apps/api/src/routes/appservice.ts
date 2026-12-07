import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { safeEqual } from '../crypto';
import type { PushCategory } from '../services/push';

interface MatrixEvent {
  type?: string; room_id?: string; sender?: string; event_id?: string; state_key?: string;
  content?: { 'm.relates_to'?: { rel_type?: string } };
}

/**
 * Synapse skickar chattens händelser hit (Matrix appservice-API:t), så att API:t kan skicka en
 * pushnotis när någon skriver. Meddelandena är krypterade, och servern ser bara att något skrevs, av
 * vem och i vilket rum. Notisen säger bara det.
 *
 * Mottagarna räknas fram ur Trestads databas, inte ur chattrummet: i en kanal de som får läsa den, i
 * ett samtal de som är med. Den som skrev får ingen notis.
 *
 * Bara Synapse kan anropa vägarna: de kräver den hemliga hs_token. Utan den (eller utan push) svarar de 403.
 */
export default async function appserviceRoutes(app: FastifyInstance) {
  const { sql, deps } = app;
  const { config, push, redis } = deps;
  const bot = config.MATRIX_SERVER_NAME ? `@${config.MATRIX_BOT_LOCALPART}:${config.MATRIX_SERVER_NAME}` : null;

  function authorized(req: FastifyRequest) {
    const token = config.MATRIX_HS_TOKEN;
    if (!token) return false;
    const h = req.headers.authorization;
    const given = h?.startsWith('Bearer ') ? h.slice(7) : (req.query as { access_token?: string }).access_token;
    return typeof given === 'string' && safeEqual(given, token);
  }
  const deny = (reply: FastifyReply) => reply.status(403).send({ errcode: 'M_FORBIDDEN', error: 'Fel token' });
  const opts = { config: { access: 'public' as const, rateLimit: false as const }, bodyLimit: 8 * 1024 * 1024 };

  app.put<{ Params: { txn: string } }>('/_matrix/app/v1/transactions/:txn', opts, async (req, reply) => {
    if (!authorized(req)) return deny(reply);
    // Synapse skickar om en transaktion som inte kvitterats. Samma transaktion hanteras bara en gång.
    const first = await redis.set(`as:txn:${req.params.txn.slice(0, 128)}`, '1', 'EX', 86400, 'NX');
    const events = (req.body as { events?: MatrixEvent[] } | null)?.events;
    if (first && Array.isArray(events) && push.enabled) {
      void handle(events).catch((err) => app.log.error({ err }, 'Kunde inte skicka notiser för chatten'));
    }
    return {};
  });
  // Synapse frågar ibland efter användare och rumsalias. Allt skapas av API:t, så svaret är alltid nej.
  app.get('/_matrix/app/v1/users/:id', opts, async (req, reply) => (authorized(req) ? reply.status(404).send({ errcode: 'M_NOT_FOUND' }) : deny(reply)));
  app.get('/_matrix/app/v1/rooms/:alias', opts, async (req, reply) => (authorized(req) ? reply.status(404).send({ errcode: 'M_NOT_FOUND' }) : deny(reply)));
  app.post('/_matrix/app/v1/ping', opts, async (req, reply) => (authorized(req) ? {} : deny(reply)));

  async function handle(events: MatrixEvent[]) {
    for (const ev of events) {
      if (ev.type !== 'm.room.encrypted' && ev.type !== 'm.room.message') continue;
      if (ev.state_key !== undefined || !ev.room_id || !ev.sender || ev.sender === bot) continue;
      // Redigeringar och reaktioner ger ingen ny notis.
      const rel = ev.content?.['m.relates_to']?.rel_type;
      if (rel === 'm.replace' || rel === 'm.annotation') continue;
      await notify(ev.room_id, ev.sender);
    }
  }

  async function notify(roomId: string, senderMxid: string) {
    const [ch] = await sql<{ id: string; kind: string; name: string; infoList: string | null; competitionId: string | null; closed: boolean }[]>`
      SELECT id, kind, name, info_list, competition_id, closed_at IS NOT NULL AS closed
      FROM channels WHERE matrix_room_id = ${roomId} AND NOT is_archived`;
    if (!ch || ch.closed) return;
    const [sender] = await sql<{ id: string; alias: string }[]>`
      SELECT u.id, p.display_name AS alias FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.matrix_user_id = ${senderMxid}`;
    if (!sender) return;

    let recipients: string[];
    let category: PushCategory;
    let title: string;
    let body: string;
    let url: string;
    if (ch.kind === 'kanal') {
      recipients = await push.readers(ch.id);
      category = ch.infoList || ch.competitionId ? 'infokanaler' : 'kanaler';
      title = `#${ch.name}`;
      body = `Nytt meddelande från ${sender.alias}`;
      url = `/kanal/${ch.id}`;
    } else {
      const rows = await sql<{ userId: string }[]>`
        SELECT m.user_id FROM conversation_members m JOIN users u ON u.id = m.user_id
        WHERE m.channel_id = ${ch.id} AND m.left_at IS NULL AND u.status = 'aktiv'`;
      recipients = rows.map((r) => r.userId);
      category = ch.kind === 'dm' ? 'dm' : 'grupper';
      title = ch.kind === 'dm' ? sender.alias : ch.name;
      body = ch.kind === 'dm' ? 'Nytt meddelande' : `Nytt meddelande från ${sender.alias}`;
      url = `/samtal/${ch.id}`;
    }
    const to = await push.throttle(recipients.filter((u) => u !== sender.id), ch.id);
    await push.send(to, category, { kind: 'meddelande', title, body, url, tag: `rum-${ch.id}` });
  }
}
