import type { FastifyInstance } from 'fastify';
import { HttpError } from '../errors';
import { requireAuth } from '../plugins/auth';
import { securityLog } from '../services/audit';

const chatOff = () => new HttpError(503, 'chatt_avstangd', 'Chatten är inte i gång just nu.');

/**
 * Inloggning i den krypterade chatten.
 * Webbläsaren får en engångsbiljett (giltig i 60 sekunder) som den själv byter mot en
 * Matrix-inloggning. API:t ser aldrig chattens åtkomsttoken eller några krypteringsnycklar.
 */
export default async function matrixRoutes(app: FastifyInstance) {
  const { matrix } = app.deps;

  app.post('/login', { config: { access: 'authenticated', rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { session } = requireAuth(req);
    if (!matrix) throw chatOff();
    const userId = await matrix.ensureUser(session.userId);
    // Rätt rum innan klienten startar, så att kanallistan stämmer direkt.
    await matrix.reconcileUser(session.userId);
    await securityLog(app.sql, session.userId, 'chatt.inloggning', req.ipPrefix);
    return { homeserverUrl: matrix.publicBaseUrl, userId, loginToken: matrix.loginToken(session.userId) };
  });

  /**
   * Namn för chattens deltagare. Namnen kommer från Trestad, inte från Matrix,
   * så ingen kan byta visningsnamn i chatten och utge sig för att vara någon annan.
   */
  app.get('/members', { config: { access: 'authenticated' } }, async () => {
    if (!matrix) throw chatOff();
    const rows = await app.sql<{ matrixUserId: string; displayName: string; username: string; status: string }[]>`
      SELECT u.matrix_user_id, p.display_name, u.username, u.status
      FROM users u JOIN user_profiles p ON p.user_id = u.id
      WHERE u.matrix_user_id IS NOT NULL AND u.status <> 'raderad'`;
    return {
      botUserId: matrix.botUserId,
      members: rows.map((r) => ({ matrixUserId: r.matrixUserId, displayName: r.displayName, username: r.username, active: r.status === 'aktiv' })),
    };
  });
}
