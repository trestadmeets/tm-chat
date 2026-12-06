import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  createCompetitionBody, joinCompetitionBody, paymentDecisionBody, scanPaymentBody, updateCompetitionBody,
} from '@tm/shared';
import { parse } from '../validate';
import { withTx } from '../db';
import { HttpError, notFound } from '../errors';
import { requireAuth } from '../plugins/auth';
import { uuidParam } from '../services/admin';
import { audit } from '../services/audit';
import { issuePaymentCode, readPaymentCode } from '../services/idcode';

interface CompetitionRow {
  id: string; name: string; description: string | null; buyInOre: number; serviceFeeBp: number;
  maxEntries: number | null; status: 'oppen' | 'stangd' | 'avslutad'; createdAt: Date;
}
interface Stats { paid: number; reserved: number; denied: number; expired: number; grossOre: string; feeOre: string; potOre: string }
interface EntryRow {
  id: string; competitionId: string; userId: string; carMake: string; carModel: string; regPlateEnc: Buffer;
  status: string; reservedUntil: Date; buyInOre: number; decidedAt: Date | null; createdAt: Date;
}

/**
 * Tävlingar med buy-in. Administratörer öppnar event och sätter serviceavgift. Förare anmäler sig
 * och får en plats reserverad i fem minuter. Crew skannar förarens QR-kod och godkänner eller nekar.
 * Reglerna (platser, reservationstid, vem som får anmäla sig och godkänna) ligger i databasen.
 */
export default async function competitionRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher, config, events } = app.deps;
  const changed = (id: string) => events.competitionChanged(id).catch(() => {});
  // På ett event sitter många på samma wifi (samma IP). Gränsen gäller därför per inloggning.
  const perSession = (req: FastifyRequest) => `${req.ip}|${createHash('sha256').update(req.cookies[config.cookieName] ?? '').digest('hex').slice(0, 16)}`;

  const money = (s: Stats) => ({
    paid: s.paid, reserved: s.reserved, denied: s.denied, expired: s.expired,
    grossOre: Number(s.grossOre), feeOre: Number(s.feeOre), potOre: Number(s.potOre),
  });
  const view = (c: CompetitionRow, s: Stats, admin: boolean) => {
    const m = money(s);
    const taken = m.paid + m.reserved;
    return {
      id: c.id, name: c.name, description: c.description, status: c.status, createdAt: c.createdAt,
      buyInOre: c.buyInOre, serviceFeePercent: c.serviceFeeBp / 100, maxEntries: c.maxEntries,
      spotsLeft: c.maxEntries === null ? null : Math.max(0, c.maxEntries - taken),
      // Alla ser potten och antal betalda. Bara crew ser reservationer, nekade och avgiften.
      stats: admin ? m : { paid: m.paid, potOre: m.potOre },
    };
  };
  async function load(id: string) {
    const [c] = await sql<CompetitionRow[]>`SELECT * FROM competitions WHERE id = ${id}`;
    if (!c) throw notFound('Tävlingen finns inte.');
    const [s] = await sql<Stats[]>`SELECT * FROM competition_stats(${id})`;
    return { c, s: s! };
  }
  const isCrew = (perms: string[]) => perms.includes('competition.manage') || perms.includes('competition.payments');
  const entryOut = (e: EntryRow) => ({
    id: e.id, carMake: e.carMake, carModel: e.carModel, regPlate: cipher.decrypt(e.regPlateEnc),
    // En reservation som gått ut visas som utgången även innan städjobbet hunnit markera den.
    status: e.status === 'reserverad' && e.reservedUntil.getTime() <= Date.now() ? 'utgangen' : e.status,
    reservedUntil: e.reservedUntil, buyInOre: e.buyInOre, decidedAt: e.decidedAt, createdAt: e.createdAt,
  });

  // ─────────── Lista ───────────
  app.get('/', { config: { access: { permission: 'competition.view' } } }, async (req) => {
    const { eff } = requireAuth(req);
    const crew = isCrew(eff.permissions);
    // Förare ser öppna och stängda event; avslutade bara crew.
    const rows = await sql<(CompetitionRow & Stats)[]>`
      SELECT c.*, s.* FROM competitions c, competition_stats(c.id) s
      WHERE ${crew} OR c.status <> 'avslutad'
      ORDER BY (c.status = 'oppen') DESC, c.created_at DESC LIMIT 100`;
    return { competitions: rows.map((r) => view(r, r, crew)) };
  });

  // ─────────── En tävling, med min egen anmälan ───────────
  app.get<{ Params: { id: string } }>('/:id', { config: { access: { permission: 'competition.view' } } }, async (req) => {
    const { session, eff } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const crew = isCrew(eff.permissions);
    const { c, s } = await load(id);
    if (c.status === 'avslutad' && !crew) throw notFound('Tävlingen finns inte.');
    const [mine] = await sql<EntryRow[]>`
      SELECT * FROM competition_entries WHERE competition_id = ${id} AND user_id = ${session.userId}
      ORDER BY created_at DESC LIMIT 1`;
    const my = mine ? entryOut(mine) : null;
    return {
      competition: view(c, s, crew),
      myEntry: my ? { ...my, paymentCode: my.status === 'reserverad' ? issuePaymentCode(config.APP_ENCRYPTION_KEY, my.id, mine!.reservedUntil) : null } : null,
    };
  });

  // ─────────── Anmälan (förare) ───────────
  app.post<{ Params: { id: string } }>('/:id/entries', {
    config: { access: { permission: 'competition.join' }, rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: perSession } },
  }, async (req, reply) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const b = parse(joinCompetitionBody, req.body);
    const [e] = await withTx(sql, req.ipPrefix, async (tx) => {
      const [c] = await tx<{ id: string }[]>`SELECT id FROM competitions WHERE id = ${id}`;
      if (!c) throw notFound('Tävlingen finns inte.');
      const [active] = await tx<{ status: string }[]>`
        SELECT status FROM competition_entries WHERE competition_id = ${id} AND user_id = ${session.userId}
          AND (status = 'betald' OR (status = 'reserverad' AND reserved_until > now()))`;
      if (active) throw new HttpError(409, 'redan_anmald', active.status === 'betald' ? 'Du är redan med i tävlingen.' : 'Du har redan en reserverad plats.');
      // Status, reservationstid och belopp sätts av databasen, inte av anropet.
      return tx<EntryRow[]>`
        INSERT INTO competition_entries (competition_id, user_id, car_make, car_model, reg_plate_enc, buy_in_ore)
        VALUES (${id}, ${session.userId}, ${b.carMake}, ${b.carModel}, ${cipher.encrypt(b.regPlate)}, 0)
        RETURNING *`;
    });
    await audit(sql, { actorId: session.userId, action: 'tavling.anmalan', targetType: 'competition', targetId: id, after: { entryId: e!.id }, ip: req.ipPrefix });
    void changed(id);
    reply.status(201);
    const out = entryOut(e!);
    return { entry: { ...out, paymentCode: issuePaymentCode(config.APP_ENCRYPTION_KEY, e!.id, e!.reservedUntil) } };
  });

  // Föraren släpper sin reservation.
  app.delete<{ Params: { id: string } }>('/:id/entries/mine', { config: { access: { permission: 'competition.join' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const rows = await sql`UPDATE competition_entries SET status = 'avbokad'
      WHERE competition_id = ${id} AND user_id = ${session.userId} AND status = 'reserverad' RETURNING id`;
    if (!rows.length) throw notFound('Du har ingen reservation att släppa.');
    void changed(id);
    return { ok: true };
  });

  // ─────────── Crew: skapa och ändra ───────────
  app.post('/', { config: { access: { permission: 'competition.manage' } } }, async (req, reply) => {
    const { session } = requireAuth(req);
    const b = parse(createCompetitionBody, req.body);
    const [c] = await withTx(sql, req.ipPrefix, async (tx) => {
      const rows = await tx<CompetitionRow[]>`
        INSERT INTO competitions (name, description, buy_in_ore, service_fee_bp, max_entries, created_by)
        VALUES (${b.name}, ${b.description ?? null}, ${b.buyIn * 100}, ${Math.round(b.serviceFeePercent * 100)}, ${b.maxEntries ?? null}, ${session.userId})
        RETURNING *`;
      await audit(tx, { actorId: session.userId, action: 'tavling.skapad', targetType: 'competition', targetId: rows[0]!.id, after: b, ip: req.ipPrefix });
      return rows;
    });
    void changed(c!.id);
    reply.status(201);
    return { id: c!.id };
  });

  app.patch<{ Params: { id: string } }>('/:id', { config: { access: { permission: 'competition.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const b = parse(updateCompetitionBody, req.body);
    await withTx(sql, req.ipPrefix, async (tx) => {
      const [before] = await tx<CompetitionRow[]>`SELECT * FROM competitions WHERE id = ${id} FOR UPDATE`;
      if (!before) throw notFound('Tävlingen finns inte.');
      await tx`UPDATE competitions SET
          name = ${b.name ?? before.name},
          description = ${b.description === undefined ? before.description : b.description},
          buy_in_ore = ${b.buyIn === undefined ? before.buyInOre : b.buyIn * 100},
          service_fee_bp = ${b.serviceFeePercent === undefined ? before.serviceFeeBp : Math.round(b.serviceFeePercent * 100)},
          max_entries = ${b.maxEntries === undefined ? before.maxEntries : b.maxEntries},
          status = ${b.status ?? before.status}
        WHERE id = ${id}`;
      await audit(tx, { actorId: session.userId, action: 'tavling.andrad', targetType: 'competition', targetId: id, before, after: b, ip: req.ipPrefix });
    });
    void changed(id);
    return { ok: true };
  });

  // ─────────── Crew: deltagare och betalningar ───────────
  app.get<{ Params: { id: string } }>('/:id/entries', { config: { access: { permission: 'competition.payments' } } }, async (req) => {
    const id = uuidParam(req.params.id);
    const rows = await sql<(EntryRow & { displayName: string; username: string; decidedByName: string | null })[]>`
      SELECT e.*, p.display_name, u.username, dp.display_name AS decided_by_name
      FROM competition_entries e JOIN users u ON u.id = e.user_id JOIN user_profiles p ON p.user_id = e.user_id
      LEFT JOIN user_profiles dp ON dp.user_id = e.decided_by
      WHERE e.competition_id = ${id} ORDER BY e.created_at DESC LIMIT 1000`;
    return {
      entries: rows.map((r) => ({ ...entryOut(r), userId: r.userId, displayName: r.displayName, username: r.username, decidedByName: r.decidedByName })),
    };
  });

  app.post('/scan', { config: { access: { permission: 'competition.payments' }, rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: perSession } } }, async (req) => {
    const { session } = requireAuth(req);
    const { code } = parse(scanPaymentBody, req.body);
    const entryId = readPaymentCode(config.APP_ENCRYPTION_KEY, code);
    if (!entryId) throw new HttpError(400, 'ogiltig_kod', 'Det här är ingen giltig betalningskod.');
    const [e] = await sql<(EntryRow & { displayName: string; username: string; competitionName: string })[]>`
      SELECT e.*, p.display_name, u.username, c.name AS competition_name
      FROM competition_entries e JOIN users u ON u.id = e.user_id JOIN user_profiles p ON p.user_id = e.user_id
      JOIN competitions c ON c.id = e.competition_id WHERE e.id = ${entryId}`;
    if (!e) throw notFound();
    await audit(sql, { actorId: session.userId, action: 'tavling.betalning_skannad', targetUserId: e.userId, targetType: 'competition_entry', targetId: e.id, ip: req.ipPrefix });
    return {
      entry: { ...entryOut(e), competitionId: e.competitionId, competitionName: e.competitionName, userId: e.userId, displayName: e.displayName, username: e.username },
    };
  });

  app.post<{ Params: { entryId: string } }>('/entries/:entryId/decision', { config: { access: { permission: 'competition.payments' } } }, async (req) => {
    const { session } = requireAuth(req);
    const entryId = uuidParam(req.params.entryId);
    const { decision } = parse(paymentDecisionBody, req.body);
    const status = decision === 'godkann' ? 'betald' : 'nekad';
    const comp = await withTx(sql, req.ipPrefix, async (tx) => {
      const [e] = await tx<EntryRow[]>`SELECT * FROM competition_entries WHERE id = ${entryId} FOR UPDATE`;
      if (!e) throw notFound();
      if (e.userId === session.userId) throw new HttpError(403, 'atkomst_nekad', 'Du kan inte godkänna din egen betalning.');
      if (e.status !== 'reserverad') throw new HttpError(409, 'redan_avgjord', 'Anmälan är redan avgjord.');
      if (status === 'betald' && e.reservedUntil.getTime() <= Date.now()) {
        throw new HttpError(409, 'reservation_utgangen', 'Reservationen har gått ut. Platsen är släppt – be föraren anmäla sig igen.');
      }
      await tx`UPDATE competition_entries SET status = ${status}, decided_by = ${session.userId} WHERE id = ${entryId}`;
      await audit(tx, {
        actorId: session.userId, action: status === 'betald' ? 'tavling.betalning_godkand' : 'tavling.betalning_nekad',
        targetUserId: e.userId, targetType: 'competition_entry', targetId: e.id, after: { buyInOre: e.buyInOre }, ip: req.ipPrefix,
      });
      return e.competitionId;
    });
    void changed(comp);
    return { ok: true, status };
  });
}

/** Markerar reservationer som gått ut, så att platserna syns som lediga för alla direkt. */
export async function expireReservations(app: FastifyInstance) {
  const rows = await app.sql<{ competitionId: string }[]>`
    UPDATE competition_entries SET status = 'utgangen'
    WHERE status = 'reserverad' AND reserved_until <= now()
    RETURNING competition_id`;
  for (const id of new Set(rows.map((r) => r.competitionId))) await app.deps.events.competitionChanged(id).catch(() => {});
  return rows.length;
}
