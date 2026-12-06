import type { FastifyInstance } from 'fastify';
import { addMembersBody, createDmBody, createGroupBody, peopleQuery, updateGroupBody } from '@tm/shared';
import { parse } from '../validate';
import { withTx, type Tx } from '../db';
import { forbidden, HttpError, notFound } from '../errors';
import { requireAuth } from '../plugins/auth';
import { audit } from '../services/audit';
import { likePattern } from '../services/admin';
import type { Effective } from '../services/permissions';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const chatOff = () => new HttpError(503, 'chatt_avstangd', 'Chatten är inte i gång just nu.');

interface MemberRow { userId: string; displayName: string; username: string; matrixUserId: string | null; isOwner: boolean }

/**
 * Direktmeddelanden och privata gruppchattar.
 * Medlemskap bestäms bara här. Synapse-modulen hindrar alla andra från att bjuda in eller gå med.
 */
export default async function conversationRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { matrix, events } = app.deps;

  /** Synkar rummen för de berörda direkt och säger till deras öppna klienter att hämta om listan. */
  async function sync(userIds: string[]) {
    for (const id of new Set(userIds)) {
      await matrix!.reconcileUser(id).catch((err) => app.log.error({ err }, 'Synk av samtal misslyckades'));
      await events.toUser(id, { type: 'permissions.changed' }).catch(() => {});
    }
  }

  async function loadGroup(tx: Tx | typeof sql, id: string) {
    if (!UUID_RE.test(id)) throw notFound('Samtalet hittades inte');
    const [c] = await tx<{ id: string; kind: string; isArchived: boolean }[]>`SELECT id, kind, is_archived FROM channels WHERE id = ${id} FOR UPDATE`;
    if (!c || c.isArchived || (c.kind !== 'privat_grupp' && c.kind !== 'dm')) throw notFound('Samtalet hittades inte');
    return c;
  }
  async function membership(tx: Tx | typeof sql, channelId: string, userId: string) {
    const [m] = await tx<{ isOwner: boolean }[]>`SELECT is_owner FROM conversation_members WHERE channel_id = ${channelId} AND user_id = ${userId} AND left_at IS NULL`;
    return m ?? null;
  }
  /** Gruppens ägare, eller en administratör med behörigheten att hantera gruppchattar. */
  async function requireGroupManager(tx: Tx, channelId: string, userId: string, eff: Effective) {
    const c = await loadGroup(tx, channelId);
    if (c.kind !== 'privat_grupp') throw forbidden('Direktmeddelanden kan inte ändras.');
    const m = await membership(tx, channelId, userId);
    if (!m?.isOwner && !eff.permissions.includes('group.manage')) throw forbidden('Bara gruppens ägare kan göra det.');
    return c;
  }
  async function activeUsers(tx: Tx, ids: string[]) {
    const rows = await tx<{ id: string }[]>`SELECT id FROM users WHERE id = ANY(${ids}::uuid[]) AND user_is_verified(id)`;
    if (rows.length !== new Set(ids).size) throw new HttpError(400, 'ogiltig_indata', 'En eller flera personer finns inte, är inte aktiva eller är inte verifierade.');
  }

  // ─────────── Mina samtal ───────────
  app.get('/', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const rows = await sql<{ id: string; kind: string; name: string; description: string | null; matrixRoomId: string | null; isOwner: boolean; members: MemberRow[] }[]>`
      SELECT c.id, c.kind, c.name, c.description, c.matrix_room_id, m.is_owner,
        coalesce((SELECT json_agg(json_build_object('userId', u.id, 'displayName', p.display_name, 'username', u.username,
                                                    'matrixUserId', u.matrix_user_id, 'isOwner', cm.is_owner) ORDER BY p.display_name)
                  FROM conversation_members cm JOIN users u ON u.id = cm.user_id JOIN user_profiles p ON p.user_id = u.id
                  WHERE cm.channel_id = c.id AND cm.left_at IS NULL AND u.status = 'aktiv'), '[]') AS members
      FROM user_conversations(${session.userId}) m JOIN channels c ON c.id = m.channel_id
      ORDER BY c.created_at DESC`;
    return {
      conversations: rows.map((r) => ({
        ...r,
        // Ett DM heter som den andra personen.
        title: r.kind === 'dm' ? r.members.find((x) => x.userId !== session.userId)?.displayName ?? 'Direktmeddelande' : r.name,
      })),
    };
  });

  // ─────────── Sök personer att skriva till ───────────
  app.get('/people', { config: { access: { permission: 'dm.send' } } }, async (req) => {
    const { session } = requireAuth(req);
    const q = parse(peopleQuery, req.query);
    const pattern = q.q ? likePattern(q.q) : '%';
    const rows = await sql`
      SELECT u.id, p.display_name, u.username
      FROM users u JOIN user_profiles p ON p.user_id = u.id
      WHERE user_is_verified(u.id) AND u.id <> ${session.userId}
        AND (p.display_name ILIKE ${pattern} OR u.username ILIKE ${pattern})
      ORDER BY p.display_name LIMIT 20`;
    return { people: rows };
  });

  // ─────────── Starta direktmeddelande ───────────
  app.post('/dm', { config: { access: { permission: 'dm.send' }, rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { session } = requireAuth(req);
    if (!matrix) throw chatOff();
    const b = parse(createDmBody, req.body);
    if (b.userId === session.userId) throw new HttpError(400, 'ogiltig_indata', 'Du kan inte skicka direktmeddelanden till dig själv.');
    const dmKey = [session.userId, b.userId].sort().join(':');
    const id = await withTx(sql, req.ipPrefix, async (tx) => {
      await activeUsers(tx, [b.userId]);
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`dm:${dmKey}`}))`;
      const [existing] = await tx<{ id: string }[]>`SELECT id FROM channels WHERE dm_key = ${dmKey} AND NOT is_archived`;
      if (existing) return existing.id;
      const [c] = await tx<{ id: string }[]>`INSERT INTO channels (kind, name, dm_key, created_by) VALUES ('dm', 'Direktmeddelande', ${dmKey}, ${session.userId}) RETURNING id`;
      await tx`INSERT INTO conversation_members (channel_id, user_id, added_by) VALUES (${c!.id}, ${session.userId}, ${session.userId}), (${c!.id}, ${b.userId}, ${session.userId})`;
      return c!.id;
    });
    await matrix.ensureChannelRoom(id);
    await sync([session.userId, b.userId]);
    return { id };
  });

  // ─────────── Skapa gruppchatt ───────────
  app.post('/groups', { config: { access: { permission: 'group.create_private' }, rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { session } = requireAuth(req);
    if (!matrix) throw chatOff();
    const b = parse(createGroupBody, req.body);
    const others = [...new Set(b.memberIds)].filter((x) => x !== session.userId);
    const id = await withTx(sql, req.ipPrefix, async (tx) => {
      await activeUsers(tx, others);
      const [c] = await tx<{ id: string }[]>`INSERT INTO channels (kind, name, description, created_by)
        VALUES ('privat_grupp', ${b.name}, ${b.description ?? null}, ${session.userId}) RETURNING id`;
      await tx`INSERT INTO conversation_members (channel_id, user_id, is_owner, added_by) VALUES (${c!.id}, ${session.userId}, true, ${session.userId})`;
      for (const u of others) await tx`INSERT INTO conversation_members (channel_id, user_id, added_by) VALUES (${c!.id}, ${u}, ${session.userId})`;
      await audit(tx, { actorId: session.userId, action: 'grupp.skapad', targetType: 'kanal', targetId: c!.id, after: { namn: b.name, medlemmar: others.length + 1 }, ip: req.ipPrefix });
      return c!.id;
    });
    await matrix.ensureChannelRoom(id);
    await sync([session.userId, ...others]);
    return reply.status(201).send({ id });
  });

  // ─────────── Ändra namn och beskrivning ───────────
  app.patch<{ Params: { id: string } }>('/:id', { config: { access: 'verified' } }, async (req) => {
    const { session, eff } = requireAuth(req);
    if (!matrix) throw chatOff();
    const b = parse(updateGroupBody, req.body);
    const ch = await withTx(sql, req.ipPrefix, async (tx) => {
      await requireGroupManager(tx, req.params.id, session.userId, eff);
      const [before] = await tx<{ name: string; description: string | null }[]>`SELECT name, description FROM channels WHERE id = ${req.params.id}`;
      const [after] = await tx<{ name: string; description: string | null; matrixRoomId: string | null }[]>`
        UPDATE channels SET name = ${b.name ?? before!.name}, description = ${b.description === undefined ? before!.description : b.description}
        WHERE id = ${req.params.id} RETURNING name, description, matrix_room_id`;
      await audit(tx, { actorId: session.userId, action: 'grupp.andrad', targetType: 'kanal', targetId: req.params.id, before, after: { name: after!.name, description: after!.description }, ip: req.ipPrefix });
      return after!;
    });
    if (ch.matrixRoomId) await matrix.syncRoomDetails(ch.matrixRoomId, ch.name, ch.description);
    const members = await sql<{ userId: string }[]>`SELECT user_id FROM conversation_members WHERE channel_id = ${req.params.id} AND left_at IS NULL`;
    for (const m of members) await events.toUser(m.userId, { type: 'permissions.changed' }).catch(() => {});
    return { ok: true };
  });

  // ─────────── Lägg till medlemmar ───────────
  app.post<{ Params: { id: string } }>('/:id/members', { config: { access: 'verified' } }, async (req) => {
    const { session, eff } = requireAuth(req);
    if (!matrix) throw chatOff();
    const b = parse(addMembersBody, req.body);
    const ids = [...new Set(b.userIds)];
    await withTx(sql, req.ipPrefix, async (tx) => {
      await requireGroupManager(tx, req.params.id, session.userId, eff);
      await activeUsers(tx, ids);
      for (const u of ids) {
        await tx`INSERT INTO conversation_members (channel_id, user_id, added_by) VALUES (${req.params.id}, ${u}, ${session.userId})
          ON CONFLICT (channel_id, user_id) DO UPDATE SET left_at = NULL, is_owner = false, added_by = EXCLUDED.added_by, added_at = now()
          WHERE conversation_members.left_at IS NOT NULL`;
        await audit(tx, { actorId: session.userId, action: 'grupp.medlem_tillagd', targetUserId: u, targetType: 'kanal', targetId: req.params.id, ip: req.ipPrefix });
      }
    });
    await sync(ids);
    return { ok: true };
  });

  // ─────────── Ta bort medlem, eller lämna själv ───────────
  app.delete<{ Params: { id: string; userId: string } }>('/:id/members/:userId', { config: { access: 'verified' } }, async (req) => {
    const { session, eff } = requireAuth(req);
    if (!matrix) throw chatOff();
    if (!UUID_RE.test(req.params.userId)) throw notFound('Personen hittades inte');
    const self = req.params.userId === session.userId;
    const affected = await withTx(sql, req.ipPrefix, async (tx) => {
      const c = await loadGroup(tx, req.params.id);
      if (c.kind === 'dm') throw forbidden('Direktmeddelanden kan inte lämnas.');
      if (self) {
        if (!(await membership(tx, c.id, session.userId))) throw notFound('Du är inte med i gruppen.');
      } else {
        await requireGroupManager(tx, c.id, session.userId, eff);
      }
      const [left] = await tx`UPDATE conversation_members SET left_at = now(), is_owner = false
        WHERE channel_id = ${c.id} AND user_id = ${req.params.userId} AND left_at IS NULL RETURNING user_id`;
      if (!left) throw notFound('Personen är inte med i gruppen.');
      // Sista ägaren lämnar: den som varit med längst blir ägare. Tom grupp arkiveras.
      const [owner] = await tx`SELECT 1 FROM conversation_members WHERE channel_id = ${c.id} AND left_at IS NULL AND is_owner`;
      if (!owner) {
        const [next] = await tx<{ userId: string }[]>`UPDATE conversation_members SET is_owner = true
          WHERE (channel_id, user_id) = (SELECT channel_id, user_id FROM conversation_members WHERE channel_id = ${c.id} AND left_at IS NULL ORDER BY added_at LIMIT 1)
          RETURNING user_id`;
        if (!next) await tx`UPDATE channels SET is_archived = true WHERE id = ${c.id}`;
      }
      await audit(tx, { actorId: session.userId, action: self ? 'grupp.lamnad' : 'grupp.medlem_borttagen', targetUserId: req.params.userId, targetType: 'kanal', targetId: c.id, ip: req.ipPrefix });
      const rest = await tx<{ userId: string }[]>`SELECT user_id FROM conversation_members WHERE channel_id = ${c.id} AND left_at IS NULL`;
      return [req.params.userId, ...rest.map((r) => r.userId)];
    });
    await sync(affected);
    return { ok: true };
  });
}
