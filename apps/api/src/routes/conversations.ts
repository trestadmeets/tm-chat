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

const KIND = { privat: 'privat_grupp', offentlig: 'offentlig_grupp' } as const;

/**
 * Direktmeddelanden, privata och offentliga gruppchattar.
 * Medlemskap bestäms bara här. Synapse-modulen hindrar alla andra från att bjuda in eller gå med.
 * I en offentlig grupp kan varje verifierad person gå med själv – det är inte en roll och ger ingen behörighet.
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
    if (!c || c.isArchived || !['privat_grupp', 'offentlig_grupp', 'dm'].includes(c.kind)) throw notFound('Samtalet hittades inte');
    return c;
  }
  async function membership(tx: Tx | typeof sql, channelId: string, userId: string) {
    const [m] = await tx<{ isOwner: boolean }[]>`SELECT is_owner FROM conversation_members WHERE channel_id = ${channelId} AND user_id = ${userId} AND left_at IS NULL`;
    return m ?? null;
  }
  /** Gruppens ägare, eller en administratör med behörigheten att hantera gruppchattar. */
  async function requireGroupManager(tx: Tx, channelId: string, userId: string, eff: Effective) {
    const c = await loadGroup(tx, channelId);
    if (c.kind === 'dm') throw forbidden('Direktmeddelanden kan inte ändras.');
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
    const rows = await sql<{ id: string; kind: string; name: string; description: string | null; matrixRoomId: string | null; isOwner: boolean; members: MemberRow[]; request: boolean; awaitingReply: boolean }[]>`
      SELECT c.id, c.kind, c.name, c.description, c.matrix_room_id, c.avatar_emoji, c.avatar_color, m.is_owner,
        -- En förfrågan som jag har fått och inte svarat på.
        (me.accepted_at IS NULL) AS request,
        -- Ett direktmeddelande där den andra inte har godkänt min förfrågan än.
        (c.kind = 'dm' AND EXISTS (SELECT 1 FROM conversation_members o WHERE o.channel_id = c.id AND o.user_id <> ${session.userId}
                                    AND o.left_at IS NULL AND o.accepted_at IS NULL)) AS awaiting_reply,
        coalesce((SELECT json_agg(json_build_object('userId', u.id, 'displayName', p.display_name, 'username', u.username,
                                                    'matrixUserId', u.matrix_user_id, 'isOwner', cm.is_owner) ORDER BY p.display_name)
                  FROM conversation_members cm JOIN users u ON u.id = cm.user_id JOIN user_profiles p ON p.user_id = u.id
                  WHERE cm.channel_id = c.id AND cm.left_at IS NULL AND u.status = 'aktiv'), '[]') AS members
      FROM user_conversations(${session.userId}) m JOIN channels c ON c.id = m.channel_id
      JOIN conversation_members me ON me.channel_id = c.id AND me.user_id = ${session.userId}
      ORDER BY c.created_at DESC`;
    return {
      conversations: rows.map((r) => ({
        ...r,
        // Ett DM heter som den andra personen.
        title: r.kind === 'dm' ? r.members.find((x) => x.userId !== session.userId)?.displayName ?? 'Direktmeddelande' : r.name,
      })),
    };
  });

  // ─────────── Offentliga grupper att gå med i ───────────
  app.get('/public', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const rows = await sql`
      SELECT c.id, c.name, c.description, c.avatar_emoji, c.avatar_color,
        (SELECT count(*)::int FROM conversation_members cm JOIN users u ON u.id = cm.user_id
          WHERE cm.channel_id = c.id AND cm.left_at IS NULL AND user_is_verified(u.id)) AS member_count,
        EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.channel_id = c.id AND cm.user_id = ${session.userId} AND cm.left_at IS NULL) AS joined
      FROM channels c
      WHERE c.kind = 'offentlig_grupp' AND NOT c.is_archived
      ORDER BY member_count DESC, c.name LIMIT 200`;
    return { groups: rows };
  });

  // ─────────── Gå med i en offentlig grupp ───────────
  app.post<{ Params: { id: string } }>('/:id/join', { config: { access: 'verified', rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { session } = requireAuth(req);
    if (!matrix) throw chatOff();
    await withTx(sql, req.ipPrefix, async (tx) => {
      const c = await loadGroup(tx, req.params.id);
      if (c.kind !== 'offentlig_grupp') throw notFound('Samtalet hittades inte');
      const [row] = await tx`INSERT INTO conversation_members (channel_id, user_id, added_by) VALUES (${c.id}, ${session.userId}, ${session.userId})
        ON CONFLICT (channel_id, user_id) DO UPDATE SET left_at = NULL, is_owner = false, added_by = EXCLUDED.added_by, added_at = now()
        WHERE conversation_members.left_at IS NOT NULL RETURNING user_id`;
      if (row) await audit(tx, { actorId: session.userId, action: 'grupp.gick_med', targetUserId: session.userId, targetType: 'kanal', targetId: c.id, ip: req.ipPrefix });
    });
    await sync([session.userId]);
    return { ok: true };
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
      if (existing) {
        // Den som har fått en förfrågan och själv väljer att skriva till avsändaren godkänner den.
        const [accepted] = await tx`UPDATE conversation_members SET accepted_at = now()
          WHERE channel_id = ${existing.id} AND user_id = ${session.userId} AND accepted_at IS NULL RETURNING user_id`;
        if (accepted) await audit(tx, { actorId: session.userId, action: 'dm.forfragan_godkand', targetUserId: b.userId, targetType: 'kanal', targetId: existing.id, ip: req.ipPrefix });
        return existing.id;
      }
      const [c] = await tx<{ id: string }[]>`INSERT INTO channels (kind, name, dm_key, created_by) VALUES ('dm', 'Direktmeddelande', ${dmKey}, ${session.userId}) RETURNING id`;
      // Mottagaren får en förfrågan: hen ser meddelandena men har inte godkänt samtalet än.
      await tx`INSERT INTO conversation_members (channel_id, user_id, added_by, accepted_at)
        VALUES (${c!.id}, ${session.userId}, ${session.userId}, now()), (${c!.id}, ${b.userId}, ${session.userId}, NULL)`;
      return c!.id;
    });
    await matrix.ensureChannelRoom(id);
    await sync([session.userId, b.userId]);
    return { id };
  });

  // ─────────── Svara på en meddelandeförfrågan ───────────
  /** Godkänn: samtalet fortsätter som vanligt, och det som redan skrivits finns kvar. */
  app.post<{ Params: { id: string } }>('/:id/accept', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const others = await withTx(sql, req.ipPrefix, async (tx) => {
      const c = await loadGroup(tx, req.params.id);
      const [row] = await tx`UPDATE conversation_members SET accepted_at = now()
        WHERE channel_id = ${c.id} AND user_id = ${session.userId} AND left_at IS NULL AND accepted_at IS NULL RETURNING user_id`;
      if (!row) throw notFound('Det finns ingen obesvarad förfrågan här.');
      await audit(tx, { actorId: session.userId, action: 'dm.forfragan_godkand', targetType: 'kanal', targetId: c.id, ip: req.ipPrefix });
      return tx<{ userId: string }[]>`SELECT user_id FROM conversation_members WHERE channel_id = ${c.id} AND left_at IS NULL`;
    });
    for (const o of others) await events.toUser(o.userId, { type: 'permissions.changed' }).catch(() => {});
    return { ok: true };
  });

  /** Avböj: hela samtalet försvinner för båda. Avsändaren kan skicka en ny förfrågan senare. */
  app.post<{ Params: { id: string } }>('/:id/decline', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    if (!matrix) throw chatOff();
    const people = await withTx(sql, req.ipPrefix, async (tx) => {
      const c = await loadGroup(tx, req.params.id);
      const [m] = await tx<{ acceptedAt: Date | null }[]>`SELECT accepted_at FROM conversation_members WHERE channel_id = ${c.id} AND user_id = ${session.userId} AND left_at IS NULL`;
      if (!m || m.acceptedAt !== null) throw notFound('Det finns ingen obesvarad förfrågan här.');
      const members = await tx<{ userId: string }[]>`SELECT user_id FROM conversation_members WHERE channel_id = ${c.id} AND left_at IS NULL`;
      await tx`UPDATE channels SET is_archived = true WHERE id = ${c.id}`;
      await audit(tx, { actorId: session.userId, action: 'dm.forfragan_avbojd', targetType: 'kanal', targetId: c.id, ip: req.ipPrefix });
      return members.map((r) => r.userId);
    });
    await sync(people);
    return { ok: true };
  });

  // ─────────── Skapa gruppchatt ───────────
  app.post('/groups', { config: { access: { permission: 'group.create_private' }, rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { session, eff } = requireAuth(req);
    if (!matrix) throw chatOff();
    const b = parse(createGroupBody, req.body);
    if (b.visibility === 'offentlig' && !eff.permissions.includes('group.create_public')) throw forbidden('Du kan inte skapa offentliga grupper.');
    const others = [...new Set(b.memberIds)].filter((x) => x !== session.userId);
    const id = await withTx(sql, req.ipPrefix, async (tx) => {
      await activeUsers(tx, others);
      const [c] = await tx<{ id: string }[]>`INSERT INTO channels (kind, name, description, created_by)
        VALUES (${KIND[b.visibility]}, ${b.name}, ${b.description ?? null}, ${session.userId}) RETURNING id`;
      await tx`INSERT INTO conversation_members (channel_id, user_id, is_owner, added_by) VALUES (${c!.id}, ${session.userId}, true, ${session.userId})`;
      for (const u of others) await tx`INSERT INTO conversation_members (channel_id, user_id, added_by) VALUES (${c!.id}, ${u}, ${session.userId})`;
      await audit(tx, { actorId: session.userId, action: 'grupp.skapad', targetType: 'kanal', targetId: c!.id, after: { namn: b.name, synlighet: b.visibility, medlemmar: others.length + 1 }, ip: req.ipPrefix });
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
      const c = await requireGroupManager(tx, req.params.id, session.userId, eff);
      // Att göra en grupp offentlig kräver behörighet. Att göra den privat igen får ägaren alltid.
      const kind = b.visibility ? KIND[b.visibility] : c.kind;
      if (kind === 'offentlig_grupp' && c.kind !== 'offentlig_grupp' && !eff.permissions.includes('group.create_public') && !eff.permissions.includes('group.manage')) {
        throw forbidden('Du kan inte göra gruppen offentlig.');
      }
      type Row = { name: string; description: string | null; kind: string; avatarEmoji: string | null; avatarColor: string | null };
      const [before] = await tx<Row[]>`SELECT name, description, kind, avatar_emoji, avatar_color FROM channels WHERE id = ${req.params.id}`;
      const pick = <T>(v: T | undefined, old: T) => (v === undefined ? old : v);
      const [after] = await tx<(Row & { matrixRoomId: string | null })[]>`
        UPDATE channels SET name = ${b.name ?? before!.name}, description = ${pick(b.description, before!.description)}, kind = ${kind},
          avatar_emoji = ${pick(b.avatarEmoji, before!.avatarEmoji)}, avatar_color = ${pick(b.avatarColor, before!.avatarColor)}
        WHERE id = ${req.params.id} RETURNING name, description, kind, avatar_emoji, avatar_color, matrix_room_id`;
      const { matrixRoomId: _, ...logged } = after!;
      await audit(tx, { actorId: session.userId, action: 'grupp.andrad', targetType: 'kanal', targetId: req.params.id, before, after: logged, ip: req.ipPrefix });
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
