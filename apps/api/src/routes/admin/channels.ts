import type { FastifyInstance } from 'fastify';
import { wipeBody } from '@tm/shared';
import { parse } from '../../validate';
import { withTx } from '../../db';
import { forbidden, HttpError, notFound } from '../../errors';
import { requireAuth } from '../../plugins/auth';
import { uuidParam } from '../../services/admin';
import { audit } from '../../services/audit';
import { verifySecondFactor } from '../../services/mfa';

/** Roller som en wipe aldrig rör: grundrollen och administratörernas egna. */
const NEVER_WIPED = ['bas', 'administrator', 'superadmin'];

interface ChannelRow { id: string; name: string; category: string | null; closedAt: Date | null; openToAll: boolean; roles: { key: string; name: string; people: number }[] }

/**
 * Wipe: om någon obehörig har tagit sig in i en kanal.
 *
 * - En kanal som styrs av roller (t.ex. Förarlista, Kvällslista, Moderatorchatt): rollerna som ger
 *   läsrätt tas bort från alla utom administratörer. Personerna försvinner ur chattrummet direkt.
 * - En kanal som alla verifierade (BAS) kan läsa: BAS kan inte tas bort, så kanalen stängs i stället
 *   för alla utom administratörer tills en administratör öppnar den igen.
 *
 * Bara superadmin. Kräver behörigheten channel.wipe, rollen SUPERADMIN, att kanalens namn skrivs in
 * för hand och en ny MFA-kod.
 * Allt loggas i revisionsloggen, och varje borttagen roll loggas för sig.
 */
export default async function channelAdminRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher, events } = app.deps;

  // Bara superadmin, även om någon skulle ha fått behörigheten som ett individuellt undantag.
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/admin/channels')) return;
    if (!requireAuth(req).eff.roles.includes('superadmin')) throw forbidden('Bara superadmin kan wipea kanaler.');
  });

  async function channels(id?: string) {
    return sql<ChannelRow[]>`
      SELECT c.id, c.name, cc.name AS category, c.closed_at,
             EXISTS (SELECT 1 FROM channel_role_access a JOIN roles r ON r.id = a.role_id
                     WHERE a.channel_id = c.id AND a.can_read AND r.key = 'bas') AS open_to_all,
             coalesce((
               SELECT json_agg(json_build_object('key', r.key, 'name', r.name, 'people', (
                        SELECT count(*)::int FROM user_roles ur
                        WHERE ur.role_id = r.id AND ur.revoked_at IS NULL AND (ur.expires_at IS NULL OR ur.expires_at > now())
                          AND NOT user_is_staff(ur.user_id)
                      )) ORDER BY r.rank)
               FROM channel_role_access a JOIN roles r ON r.id = a.role_id
               WHERE a.channel_id = c.id AND a.can_read AND r.key NOT IN ${sql(NEVER_WIPED)}
             ), '[]') AS roles
      FROM channels c LEFT JOIN channel_categories cc ON cc.id = c.category_id
      WHERE c.kind = 'kanal' AND NOT c.is_archived ${id ? sql`AND c.id = ${id}` : sql``}
      ORDER BY cc.id NULLS LAST, c.sort_order, c.name`;
  }
  const view = (c: ChannelRow) => ({
    id: c.id, name: c.name, category: c.category, closed: c.closedAt !== null, closedAt: c.closedAt,
    // Vad en wipe skulle göra.
    wipe: c.openToAll ? { kind: 'stang' as const, roles: [] } : { kind: 'roller' as const, roles: c.roles },
  });

  app.get('/channels', { config: { access: { permission: 'channel.wipe' } } }, async () => {
    return { channels: (await channels()).map(view) };
  });

  app.post<{ Params: { id: string } }>('/channels/:id/wipe', {
    config: { access: { permission: 'channel.wipe' }, rateLimit: { max: 5, timeWindow: '1 minute' } },
  }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const b = parse(wipeBody, req.body);

    const affected = await withTx(sql, req.ipPrefix, async (tx) => {
      const [c] = await tx<ChannelRow[]>`SELECT id, name, closed_at FROM channels WHERE id = ${id} AND kind = 'kanal' AND NOT is_archived FOR UPDATE`;
      if (!c) throw notFound('Kanalen finns inte.');
      if (b.confirm.trim() !== c.name) throw new HttpError(400, 'fel_bekraftelse', 'Kanalens namn stämmer inte. Skriv det exakt som det står.');
      const [mfa] = await tx<{ on: boolean }[]>`SELECT enabled_at IS NOT NULL AS on FROM mfa_totp WHERE user_id = ${session.userId}`;
      if (!mfa?.on) throw new HttpError(403, 'mfa_kravs', 'Slå på tvåstegsverifiering innan du kan wipea en kanal.');
      if (!(await verifySecondFactor(tx, cipher, session.userId, b.code))) throw new HttpError(400, 'fel_kod', 'Fel kod.');

      const [plan] = await channels(id);
      const roles = plan!.openToAll ? [] : plan!.roles.map((r) => r.key);

      // Alla som kan läsa kanalen nu, utom administratörer: de ska bort ur chattrummet.
      const readers = await tx<{ id: string }[]>`
        SELECT u.id FROM users u
        WHERE NOT user_is_staff(u.id)
          AND EXISTS (SELECT 1 FROM user_channel_access(u.id) a WHERE a.channel_id = ${id} AND a.can_read)`;

      const revoked = roles.length ? await tx<{ userId: string }[]>`
        UPDATE user_roles ur SET revoked_at = now(), revoked_by = ${session.userId}, revoke_reason = ${`Wipe av kanalen ${c.name}`}
        FROM roles r
        WHERE r.id = ur.role_id AND r.key IN ${tx(roles)} AND ur.revoked_at IS NULL
          AND ur.user_id <> ${session.userId} AND NOT user_is_staff(ur.user_id)
        RETURNING ur.user_id` : [];
      // Individuella undantag i kanalen tas också bort.
      const exceptions = await tx<{ userId: string }[]>`
        DELETE FROM channel_user_access WHERE channel_id = ${id} AND effect = 'allow' AND NOT user_is_staff(user_id) RETURNING user_id`;
      const close = plan!.openToAll;
      if (close) await tx`UPDATE channels SET closed_at = now(), closed_by = ${session.userId} WHERE id = ${id}`;

      const people = new Set([...readers, ...revoked, ...exceptions].map((r) => ('id' in r ? r.id : r.userId)));
      await audit(tx, {
        actorId: session.userId, action: 'kanal.wipe', targetType: 'kanal', targetId: id, ip: req.ipPrefix,
        after: { kanal: c.name, roller: roles, rollerBorttagna: revoked.length, undantagBorttagna: exceptions.length, stangd: close, personer: people.size },
      });
      return { people: [...people], revoked: revoked.length, closed: close, roles };
    });

    for (const userId of affected.people) await events.toUser(userId, { type: 'permissions.changed' }).catch(() => {});
    return { ok: true, people: affected.people.length, revoked: affected.revoked, closed: affected.closed, roles: affected.roles };
  });

  app.post<{ Params: { id: string } }>('/channels/:id/reopen', { config: { access: { permission: 'channel.wipe' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const people = await withTx(sql, req.ipPrefix, async (tx) => {
      const r = await tx<{ name: string }[]>`UPDATE channels SET closed_at = NULL, closed_by = NULL WHERE id = ${id} AND closed_at IS NOT NULL RETURNING name`;
      if (!r.length) throw notFound('Kanalen är inte stängd.');
      await audit(tx, { actorId: session.userId, action: 'kanal.oppnad', targetType: 'kanal', targetId: id, after: { kanal: r[0]!.name }, ip: req.ipPrefix });
      return tx<{ id: string }[]>`
        SELECT u.id FROM users u WHERE EXISTS (SELECT 1 FROM user_channel_access(u.id) a WHERE a.channel_id = ${id} AND a.can_read)`;
    });
    for (const p of people) await events.toUser(p.id, { type: 'permissions.changed' }).catch(() => {});
    return { ok: true };
  });
}
