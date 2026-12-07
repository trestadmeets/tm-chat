import { constants, createPrivateKey, generateKeyPair, privateDecrypt } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { b64uToBig, b64uToBytes, bigToB64u, createPollBody, modulusBytes, pollBallotBody, pollTokenBody, tokenHash, verifyToken } from '@tm/shared';
import { parse } from '../validate';
import { withTx } from '../db';
import { forbidden, HttpError, notFound } from '../errors';
import { requireAuth } from '../plugins/auth';
import { uuidParam } from '../services/admin';
import { audit } from '../services/audit';

const keyPair = promisify(generateKeyPair);

interface PollRow {
  id: string; channelId: string; createdBy: string; optionCount: number; closesAt: Date; closedAt: Date | null;
  keyN: string; keyE: string; createdAt: Date;
}

/**
 * Anonyma, krypterade omröstningar. Bara administratörer skapar dem.
 *
 * Frågan, alternativen och röstnyckeln finns bara i det krypterade chattmeddelandet. Servern vet
 * hur många alternativ det finns, inte vad de heter, och kan inte läsa rösterna.
 *
 * Anonymitet med blinda signaturer: den som får rösta hämtar en (1) signerad röstbiljett med
 * inloggning, men servern ser bara en blindad biljett. Rösten skickas sedan UTAN inloggning, med
 * biljetten. Servern kan kontrollera att biljetten är äkta och oanvänd, men inte vem den tillhör.
 * Varken biljetter eller röster har tidsstämplar i databasen.
 */
export default async function pollRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher, events } = app.deps;
  const changed = (id: string) => events.pollChanged(id).catch(() => {});

  async function loadPoll(id: string) {
    const [p] = await sql<PollRow[]>`SELECT id, channel_id, created_by, option_count, closes_at, closed_at, key_n, key_e, created_at FROM polls WHERE id = ${uuidParam(id)}`;
    if (!p) throw notFound('Omröstningen hittades inte');
    return p;
  }
  async function canRead(userId: string, channelId: string) {
    const [r] = await sql<{ ok: boolean }[]>`SELECT channel_readable_by(${userId}, ${channelId}) AS ok`;
    return r!.ok;
  }
  const isOpen = (p: PollRow) => !p.closedAt && p.closesAt.getTime() > Date.now();

  // ─────────── Skapa (bara administratörer) ───────────
  app.post('/', { config: { access: { permission: 'poll.create' } } }, async (req, reply) => {
    const { session } = requireAuth(req);
    const b = parse(createPollBody, req.body);
    const [w] = await sql<{ ok: boolean }[]>`SELECT channel_writable_by(${session.userId}, ${b.channelId}) AS ok`;
    if (!w!.ok) throw forbidden('Du kan inte skriva i den här kanalen.');
    const { publicKey, privateKey } = await keyPair('rsa', { modulusLength: 2048, publicExponent: 65537 });
    const jwk = publicKey.export({ format: 'jwk' });
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const poll = await withTx(sql, req.ipSealed, async (tx) => {
      const [p] = await tx<PollRow[]>`
        INSERT INTO polls (channel_id, created_by, option_count, closes_at, key_n, key_e, private_key_enc)
        VALUES (${b.channelId}, ${session.userId}, ${b.optionCount}, now() + make_interval(mins => ${b.durationMinutes}),
                ${jwk.n!}, ${jwk.e!}, ${cipher.encrypt(pem)})
        RETURNING id, channel_id, created_by, option_count, closes_at, closed_at, key_n, key_e, created_at`;
      await audit(tx, { actorId: session.userId, action: 'omrostning.skapad', targetType: 'channel', targetId: b.channelId, after: { pollId: p!.id, optionCount: b.optionCount, durationMinutes: b.durationMinutes }, ip: req.ipSealed });
      return p!;
    });
    reply.code(201);
    return { poll: await view(poll, session.userId) };
  });

  async function view(p: PollRow, userId: string) {
    const [s] = await sql<{ ballots: number; tokens: number; mine: boolean; creatorMxid: string | null }[]>`
      SELECT (SELECT count(*)::int FROM poll_ballots WHERE poll_id = ${p.id}) AS ballots,
             (SELECT count(*)::int FROM poll_tokens WHERE poll_id = ${p.id}) AS tokens,
             EXISTS (SELECT 1 FROM poll_tokens WHERE poll_id = ${p.id} AND user_id = ${userId}) AS mine,
             (SELECT matrix_user_id FROM users WHERE id = ${p.createdBy}) AS creator_mxid`;
    return {
      id: p.id, channelId: p.channelId, optionCount: p.optionCount, closesAt: p.closesAt, closedAt: p.closedAt,
      open: isOpen(p), key: { n: p.keyN, e: p.keyE },
      // Klienten kontrollerar att chattmeddelandet med frågan kommer från den som skapade omröstningen.
      creatorMatrixId: s!.creatorMxid, mine: p.createdBy === userId,
      ballotCount: s!.ballots, tokenCount: s!.tokens, hasToken: s!.mine,
    };
  }

  app.get('/:id', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const p = await loadPoll((req.params as { id: string }).id);
    if (!(await canRead(session.userId, p.channelId))) throw notFound('Omröstningen hittades inte');
    return { poll: await view(p, session.userId) };
  });

  // ─────────── Röstbiljett: en per person, blindad ───────────
  app.post('/:id/token', { config: { access: 'verified', rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { session } = requireAuth(req);
    const p = await loadPoll((req.params as { id: string }).id);
    if (!(await canRead(session.userId, p.channelId))) throw notFound('Omröstningen hittades inte');
    if (!isOpen(p)) throw new HttpError(409, 'stangd', 'Omröstningen är stängd.');
    const { blinded } = parse(pollTokenBody, req.body);
    const n = b64uToBig(p.keyN);
    const m = b64uToBig(blinded);
    const len = modulusBytes(n);
    if (b64uToBytes(blinded).length !== len || m <= 1n || m >= n) throw new HttpError(400, 'ogiltig_indata', 'Ogiltig röstbiljett.');
    const [priv] = await sql<{ privateKeyEnc: Buffer }[]>`SELECT private_key_enc FROM polls WHERE id = ${p.id}`;
    // Biljetten sparas först: misslyckas det (redan hämtad, stängd) signeras ingenting.
    const inserted = await sql`INSERT INTO poll_tokens (poll_id, user_id) VALUES (${p.id}, ${session.userId}) ON CONFLICT DO NOTHING RETURNING 1`;
    if (!inserted.length) throw new HttpError(409, 'redan_rostat', 'Du har redan fått din röstbiljett i den här omröstningen.');
    // Rå RSA-signering (s = mᵈ mod n) av den blindade biljetten.
    const key = createPrivateKey(cipher.decrypt(priv!.privateKeyEnc));
    const sig = privateDecrypt({ key, padding: constants.RSA_NO_PADDING }, Buffer.from(bigToB64u(m, len), 'base64url'));
    void changed(p.id);
    return { signature: Buffer.from(sig).toString('base64url') };
  });

  // ─────────── Rösta: utan inloggning ───────────
  // Webbläsaren skickar rösten utan cookie (credentials: 'omit'). Har den ändå en cookie används den inte.
  app.post('/:id/ballots', { config: { access: 'public', rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = await loadPoll((req.params as { id: string }).id);
    if (!isOpen(p)) throw new HttpError(409, 'stangd', 'Omröstningen är stängd.');
    const b = parse(pollBallotBody, req.body);
    const token = b64uToBytes(b.token);
    if (token.length !== 32 || !(await verifyToken(p.id, { n: p.keyN, e: p.keyE }, token, b.signature))) {
      throw new HttpError(403, 'ogiltig_biljett', 'Röstbiljetten är inte giltig.');
    }
    const hash = await tokenHash(token);
    const res = await sql`INSERT INTO poll_ballots (poll_id, token_hash, iv, ciphertext) VALUES (${p.id}, ${hash}, ${b.iv}, ${b.ciphertext})
      ON CONFLICT DO NOTHING RETURNING 1`;
    if (!res.length) throw new HttpError(409, 'redan_rostat', 'Den här röstbiljetten är redan använd.');
    void changed(p.id);
    reply.code(201);
    return { ok: true };
  });

  /** Alla krypterade röster. Klienterna dekrypterar och räknar själva. */
  app.get('/:id/ballots', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const p = await loadPoll((req.params as { id: string }).id);
    if (!(await canRead(session.userId, p.channelId))) throw notFound('Omröstningen hittades inte');
    // Ordningen följer biljettens fingeravtryck, inte när rösten kom in.
    const ballots = await sql<{ tokenHash: string; iv: string; ciphertext: string }[]>`
      SELECT token_hash, iv, ciphertext FROM poll_ballots WHERE poll_id = ${p.id} ORDER BY token_hash`;
    return { ballots };
  });

  app.post('/:id/close', { config: { access: { permission: 'poll.create' } } }, async (req) => {
    const { session } = requireAuth(req);
    const p = await loadPoll((req.params as { id: string }).id);
    if (!(await canRead(session.userId, p.channelId))) throw notFound('Omröstningen hittades inte');
    if (p.closedAt) return { poll: await view(p, session.userId) };
    await withTx(sql, req.ipSealed, async (tx) => {
      await tx`UPDATE polls SET closed_at = now() WHERE id = ${p.id}`;
      await audit(tx, { actorId: session.userId, action: 'omrostning.stangd', targetType: 'channel', targetId: p.channelId, after: { pollId: p.id }, ip: req.ipSealed });
    });
    void changed(p.id);
    return { poll: await view(await loadPoll(p.id), session.userId) };
  });
}
