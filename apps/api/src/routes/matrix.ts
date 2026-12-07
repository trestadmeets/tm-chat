import type { FastifyInstance } from 'fastify';
import { chatDeleteDevicesBody, chatResetIdentityBody } from '@tm/shared';
import { HttpError } from '../errors';
import { parse } from '../validate';
import { requireAuth } from '../plugins/auth';
import { securityLog } from '../services/audit';
import { verifyPassword } from '../services/passwords';

const chatOff = () => new HttpError(503, 'chatt_avstangd', 'Chatten är inte i gång just nu.');

/**
 * Inloggning i den krypterade chatten.
 * Webbläsaren får en engångsbiljett (giltig i 60 sekunder) som den själv byter mot en
 * Matrix-inloggning. API:t ser aldrig chattens åtkomsttoken eller några krypteringsnycklar.
 */
export default async function matrixRoutes(app: FastifyInstance) {
  const { matrix } = app.deps;

  app.post('/login', { config: { access: 'verified', rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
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
  app.get('/members', { config: { access: 'verified' } }, async () => {
    if (!matrix) throw chatOff();
    // canPingAll: servern intygar vem som får pinga roller och @alla. Meddelandena är krypterade,
    // så det är mottagarens app som kontrollerar pingen mot detta.
    const rows = await app.sql<{ matrixUserId: string; displayName: string; username: string; status: string; canPingAll: boolean }[]>`
      SELECT u.matrix_user_id, p.display_name, u.username, u.status,
        u.status = 'aktiv' AND EXISTS (SELECT 1 FROM effective_permissions(u.id) e WHERE e.key = 'mention.everyone') AS can_ping_all
      FROM users u JOIN user_profiles p ON p.user_id = u.id
      WHERE u.matrix_user_id IS NOT NULL AND u.status <> 'raderad'`;
    return {
      botUserId: matrix.botUserId,
      members: rows.map((r) => ({ matrixUserId: r.matrixUserId, displayName: r.displayName, username: r.username, active: r.status === 'aktiv', canPingAll: r.canPingAll })),
    };
  });

  async function requirePassword(userId: string, password: string) {
    const [c] = await app.sql<{ passwordHash: string }[]>`SELECT password_hash FROM credentials WHERE user_id = ${userId}`;
    if (!(await verifyPassword(c?.passwordHash ?? null, password))) throw new HttpError(400, 'fel_losenord', 'Fel lösenord.');
  }
  async function ownMxid(userId: string) {
    const [u] = await app.sql<{ matrixUserId: string | null }[]>`SELECT matrix_user_id FROM users WHERE id = ${userId}`;
    if (!u?.matrixUserId) throw new HttpError(409, 'ingen_chatt', 'Du har inte loggat in i chatten än.');
    return u.matrixUserId;
  }

  /**
   * Börja om med en ny krypteringsidentitet. Bara för den som tappat återställningsnyckeln och
   * alla inloggade enheter. Äldre meddelanden går då inte att läsa, och andra ser att identiteten bytts.
   */
  app.post('/reset-identity', { config: { access: 'verified', rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req) => {
    const { session } = requireAuth(req);
    if (!matrix) throw chatOff();
    const b = parse(chatResetIdentityBody, req.body);
    await requirePassword(session.userId, b.password);
    const mxid = await ownMxid(session.userId);
    for (const k of Object.values(b.keys)) {
      if (k.user_id !== mxid) throw new HttpError(400, 'ogiltig_indata', 'Nycklarna gäller fel användare.');
    }
    await matrix.uploadSigningKeys(mxid, b.keys);
    await securityLog(app.sql, session.userId, 'chatt.identitet_aterstalld', req.ipPrefix);
    return { ok: true };
  });

  /** Logga ut andra enheter från chatten. */
  app.post('/devices/delete', { config: { access: 'verified', rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req) => {
    const { session } = requireAuth(req);
    if (!matrix) throw chatOff();
    const b = parse(chatDeleteDevicesBody, req.body);
    await requirePassword(session.userId, b.password);
    const mxid = await ownMxid(session.userId);
    const own = new Set((await matrix.listDevices(mxid)).map((d) => d.device_id));
    const ids = b.deviceIds.filter((d) => own.has(d));
    if (ids.length) await matrix.deleteDevices(mxid, ids);
    await securityLog(app.sql, session.userId, 'chatt.enheter_utloggade', req.ipPrefix, { antal: ids.length });
    return { removed: ids.length };
  });
}
