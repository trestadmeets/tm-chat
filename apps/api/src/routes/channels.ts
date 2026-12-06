import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../plugins/auth';

/**
 * Kanalstruktur som användaren får se. Åtkomst beräknas från användarens
 * VERKSAMMA roller (villkorade roller räknas bara om personen är verifierad)
 * plus individuella tillägg/undantag per kanal.
 * Själva meddelandena hanteras krypterat via Matrix från Fas 3.
 */
export default async function channelRoutes(app: FastifyInstance) {
  app.get('/', { config: { access: 'authenticated' } }, async (req) => {
    const { session, eff } = requireAuth(req);
    const showHidden = eff.permissions.includes('channel.manage');
    const rows = await app.sql<{
      id: string; name: string; description: string | null; categoryId: number; categoryName: string;
      canRead: boolean; canWrite: boolean; canModerate: boolean; isLocked: boolean;
    }[]>`
      WITH er AS (SELECT role_id FROM effective_roles(${session.userId})),
      role_acc AS (
        SELECT a.channel_id, bool_or(a.can_view) v, bool_or(a.can_read) r, bool_or(a.can_write) w, bool_or(a.can_moderate) m
        FROM channel_role_access a WHERE a.role_id IN (SELECT role_id FROM er) GROUP BY a.channel_id
      )
      SELECT c.id, c.name, c.description, c.category_id, cc.name AS category_name, c.is_locked,
             coalesce(ua.can_read, ra.r, false) AS can_read,
             coalesce(ua.can_write, ra.w, false) AND NOT c.is_locked AS can_write,
             coalesce(ra.m, false) AS can_moderate
      FROM channels c
      JOIN channel_categories cc ON cc.id = c.category_id
      LEFT JOIN role_acc ra ON ra.channel_id = c.id
      LEFT JOIN channel_user_access ua ON ua.channel_id = c.id AND ua.user_id = ${session.userId}
      WHERE c.kind = 'kanal' AND NOT c.is_archived
        AND (NOT c.is_hidden OR ${showHidden})
        AND coalesce(ua.effect, '') <> 'deny'
        AND (ua.effect = 'allow' OR coalesce(ra.v, false))
      ORDER BY cc.sort_order, c.sort_order, c.name`;
    const categories = new Map<number, { id: number; name: string; channels: unknown[] }>();
    for (const r of rows) {
      if (!categories.has(r.categoryId)) categories.set(r.categoryId, { id: r.categoryId, name: r.categoryName, channels: [] });
      categories.get(r.categoryId)!.channels.push({
        id: r.id, name: r.name, description: r.description, canRead: r.canRead, canWrite: r.canWrite,
        canModerate: r.canModerate, isLocked: r.isLocked,
      });
    }
    return { categories: [...categories.values()] };
  });
}
