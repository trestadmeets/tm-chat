import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../plugins/auth';

/**
 * Kanalstruktur som användaren får se. Åtkomst beräknas från användarens
 * VERKSAMMA roller (villkorade roller räknas bara om personen är verifierad)
 * plus individuella tillägg/undantag per kanal.
 * Åtkomsten räknas av databasfunktionen user_channel_access, samma som styr
 * medlemskapet i de krypterade Matrix-rummen.
 */
export default async function channelRoutes(app: FastifyInstance) {
  app.get('/', { config: { access: 'verified' } }, async (req) => {
    const { session, eff } = requireAuth(req);
    const showHidden = eff.permissions.includes('channel.manage');
    const rows = await app.sql<{
      id: string; name: string; description: string | null; categoryId: number; categoryName: string;
      canRead: boolean; canWrite: boolean; canModerate: boolean; isLocked: boolean; matrixRoomId: string | null; infoList: string | null; closed: boolean; competitionId: string | null;
    }[]>`
      SELECT c.id, c.name, c.description, c.category_id, cc.name AS category_name, c.is_locked, c.info_list, c.competition_id, c.closed_at IS NOT NULL AS closed,
             a.can_read, a.can_write, a.can_moderate,
             CASE WHEN a.can_read THEN c.matrix_room_id END AS matrix_room_id
      FROM user_channel_access(${session.userId}) a
      JOIN channels c ON c.id = a.channel_id
      JOIN channel_categories cc ON cc.id = c.category_id
      WHERE NOT c.is_hidden OR ${showHidden}
      ORDER BY cc.sort_order, c.sort_order, c.name`;
    const categories = new Map<number, { id: number; name: string; channels: unknown[] }>();
    for (const r of rows) {
      if (!categories.has(r.categoryId)) categories.set(r.categoryId, { id: r.categoryId, name: r.categoryName, channels: [] });
      categories.get(r.categoryId)!.channels.push({
        id: r.id, name: r.name, description: r.description, canRead: r.canRead, canWrite: r.canWrite,
        canModerate: r.canModerate, isLocked: r.isLocked, matrixRoomId: r.matrixRoomId, infoList: r.infoList, competitionId: r.competitionId, closed: r.closed,
      });
    }
    return { categories: [...categories.values()] };
  });
}
