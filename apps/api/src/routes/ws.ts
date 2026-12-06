import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../plugins/auth';

/**
 * Realtidskanal för app-händelser (behörighetsändringar, utloggning, ändringar i tävlingar).
 * Chattmeddelanden går INTE här – de går krypterat via Matrix (Fas 3).
 * Autentiseras med sessionscookien vid uppkopplingen och kontrollerar Origin.
 */
export default async function wsRoutes(app: FastifyInstance) {
  app.get('/ws', { websocket: true, config: { access: 'authenticated', allowIncompleteAccount: true } }, (socket, req) => {
    const { session } = requireAuth(req);
    if (req.headers.origin && req.headers.origin !== app.deps.config.PUBLIC_ORIGIN) {
      socket.close(1008, 'Otillåtet ursprung');
      return;
    }
    const sub = app.deps.redisSub();
    const channel = `user:${session.userId}`;
    void sub.subscribe(channel, 'broadcast');
    sub.on('message', (_ch, msg) => {
      if (socket.readyState === socket.OPEN) socket.send(msg);
      const ev = JSON.parse(msg) as { type: string };
      if (ev.type === 'account.disabled' || ev.type === 'session.revoked') socket.close(4001, 'Sessionen avslutad');
    });
    const ping = setInterval(() => socket.readyState === socket.OPEN && socket.ping(), 30_000);
    socket.on('close', () => {
      clearInterval(ping);
      void sub.quit();
    });
  });
}
