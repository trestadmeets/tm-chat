import { createHash } from 'node:crypto';
import { ipRateKey } from '../crypto';
import { buildBoard, drawKnockout, drawPairs, type MatchRow } from '../services/competition-board';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  createCompetitionBody, joinCompetitionBody, matchResultBody, paymentDecisionBody, scanPaymentBody, updateCompetitionBody,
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
  maxEntries: number | null; status: 'oppen' | 'stangd' | 'avslutad'; format: 'utslag' | 'lottning'; createdAt: Date;
  infoToPublic: boolean;
}
interface Stats { paid: number; reserved: number; denied: number; expired: number; grossOre: string; feeOre: string; potOre: string }
interface EntryRow {
  id: string; competitionId: string; userId: string; alias: string; currentAlias?: string; carMake: string; carModel: string; regPlateEnc: Buffer;
  status: string; reservedUntil: Date; buyInOre: number; decidedAt: Date | null; createdAt: Date;
}

/**
 * Tävlingar med buy-in. Administratörer öppnar event och sätter serviceavgift. Förare anmäler sig
 * och får en plats reserverad i fem minuter. Crew skannar förarens QR-kod och godkänner eller nekar.
 * Reglerna (platser, reservationstid, vem som får anmäla sig och godkänna) ligger i databasen.
 */
export default async function competitionRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher, config, events, matrix, push } = app.deps;
  /** Pushnotis om tävlingen. Bara till dem det gäller, och aldrig någon plats. */
  const pushTo = async (userIds: string[] | 'betalda', competitionId: string, title: string, body: string) => {
    if (!push.enabled) return;
    try {
      const ids = userIds === 'betalda'
        ? (await sql<{ userId: string }[]>`SELECT user_id FROM competition_entries WHERE competition_id = ${competitionId} AND status = 'betald'`).map((r) => r.userId)
        : userIds;
      await push.send(ids, 'tavling', { kind: 'tavling', title, body, url: `/tavlingar/${competitionId}`, tag: `tavling-${competitionId}` });
    } catch (err) {
      app.log.error({ err }, 'Kunde inte skicka notis om tävlingen');
    }
  };
  const changed = (id: string) => events.competitionChanged(id).catch(() => {});
  const notify = async (userIds: string[]) => {
    for (const u of new Set(userIds)) await events.toUser(u, { type: 'permissions.changed' }).catch(() => {});
  };

  /**
   * Tävlingens infokanal: chattrummet skapas, och de som kan läsa kanalen (enligt databasen)
   * får rummet direkt. Bara de som kan ha fått eller förlorat åtkomst behöver synkas.
   */
  async function syncChannel(competitionId: string, roles: string[]) {
    const [ch] = await sql<{ id: string; name: string; description: string | null; matrixRoomId: string | null }[]>`
      SELECT id, name, description, matrix_room_id FROM channels WHERE competition_id = ${competitionId}`;
    if (!ch) return;
    if (matrix) {
      try {
        const room = ch.matrixRoomId ?? (await matrix.ensureChannelRoom(ch.id));
        await matrix.syncRoomDetails(room, ch.name, ch.description);
      } catch (err) {
        app.log.error({ err, competitionId }, 'Kunde inte skapa tävlingens chattrum');
      }
    }
    // Administratörerna, rollerna som fick eller tappade kanalen, och tävlingens deltagare.
    const people = await sql<{ userId: string }[]>`
      SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      WHERE r.key IN ${sql(['administrator', 'superadmin', ...roles])} AND ur.revoked_at IS NULL
      UNION SELECT user_id FROM competition_entries WHERE competition_id = ${competitionId}`;
    await notify(people.map((p) => p.userId));
  }
  // På ett event sitter många på samma wifi (samma IP). Gränsen gäller därför per inloggning.
  const perSession = (req: FastifyRequest) => `${ipRateKey(config.APP_ENCRYPTION_KEY, req.ip)}|${createHash('sha256').update(req.cookies[config.cookieName] ?? '').digest('hex').slice(0, 16)}`;

  const money = (s: Stats) => ({
    paid: s.paid, reserved: s.reserved, denied: s.denied, expired: s.expired,
    grossOre: Number(s.grossOre), feeOre: Number(s.feeOre), potOre: Number(s.potOre),
  });
  const view = (c: CompetitionRow, s: Stats, admin: boolean) => {
    const m = money(s);
    const taken = m.paid + m.reserved;
    return {
      id: c.id, name: c.name, description: c.description, status: c.status, format: c.format, createdAt: c.createdAt,
      buyInOre: c.buyInOre, serviceFeePercent: c.serviceFeeBp / 100, maxEntries: c.maxEntries,
      spotsLeft: c.maxEntries === null ? null : Math.max(0, c.maxEntries - taken),
      // Alla ser potten och antal betalda. Bara crew ser reservationer, nekade och avgiften.
      stats: admin ? m : { paid: m.paid, potOre: m.potOre },
      infoToPublic: c.infoToPublic,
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
    // Kontots nuvarande alias visas; det som gällde vid anmälan sparas i raden.
    id: e.id, alias: e.currentAlias ?? e.alias, carMake: e.carMake, carModel: e.carModel, regPlate: cipher.decrypt(e.regPlateEnc),
    // En reservation som gått ut visas som utgången även innan städjobbet hunnit markera den.
    status: e.status === 'reserverad' && e.reservedUntil.getTime() <= Date.now() ? 'utgangen' : e.status,
    reservedUntil: e.reservedUntil, buyInOre: e.buyInOre, decidedAt: e.decidedAt, createdAt: e.createdAt,
  });

  // ─────────── Lista ───────────
  app.get('/', { config: { access: { permission: 'competition.view' } } }, async (req) => {
    const { eff } = requireAuth(req);
    const crew = isCrew(eff.permissions);
    // Avslutade tävlingar syns kvar, så att alla kan se slutresultatet.
    const rows = await sql<(CompetitionRow & Stats)[]>`
      SELECT c.*, s.* FROM competitions c, competition_stats(c.id) s
      ORDER BY (c.status = 'avslutad'), (c.status = 'oppen') DESC, c.created_at DESC LIMIT 100`;
    return { competitions: rows.map((r) => view(r, r, crew)) };
  });

  // ─────────── En tävling, med min egen anmälan ───────────
  app.get<{ Params: { id: string } }>('/:id', { config: { access: { permission: 'competition.view' } } }, async (req) => {
    const { session, eff } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const crew = isCrew(eff.permissions);
    const { c, s } = await load(id);
    const [mine] = await sql<EntryRow[]>`
      SELECT e.*, (SELECT display_name FROM user_profiles WHERE user_id = e.user_id) AS current_alias FROM competition_entries e WHERE competition_id = ${id} AND user_id = ${session.userId}
      ORDER BY created_at DESC LIMIT 1`;
    const my = mine ? entryOut(mine) : null;
    // Tävlingens infokanal, om personen kan läsa den.
    const [channel] = await sql<{ id: string }[]>`
      SELECT ch.id FROM channels ch JOIN user_channel_access(${session.userId}) a ON a.channel_id = ch.id
      WHERE ch.competition_id = ${id} AND a.can_read`;
    return {
      competition: view(c, s, crew),
      channelId: channel?.id ?? null,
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
    const [e] = await withTx(sql, req.ipSealed, async (tx) => {
      const [c] = await tx<{ id: string }[]>`SELECT id FROM competitions WHERE id = ${id}`;
      if (!c) throw notFound('Tävlingen finns inte.');
      const [active] = await tx<{ status: string }[]>`
        SELECT status FROM competition_entries WHERE competition_id = ${id} AND user_id = ${session.userId}
          AND (status = 'betald' OR (status = 'reserverad' AND reserved_until > now()))`;
      if (active) throw new HttpError(409, 'redan_anmald', active.status === 'betald' ? 'Du är redan med i tävlingen.' : 'Du har redan en reserverad plats.');
      // Status, reservationstid och belopp sätts av databasen, inte av anropet.
      return tx<EntryRow[]>`
        INSERT INTO competition_entries (competition_id, user_id, alias, car_make, car_model, reg_plate_enc, buy_in_ore)
        VALUES (${id}, ${session.userId}, '', ${b.carMake}, ${b.carModel}, ${cipher.encrypt(b.regPlate)}, 0)
        RETURNING *`;
    });
    await audit(sql, { actorId: session.userId, action: 'tavling.anmalan', targetType: 'competition', targetId: id, after: { entryId: e!.id }, ip: req.ipSealed });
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
    const [c] = await withTx(sql, req.ipSealed, async (tx) => {
      const rows = await tx<CompetitionRow[]>`
        INSERT INTO competitions (name, format, description, buy_in_ore, service_fee_bp, max_entries, info_to_public, created_by)
        VALUES (${b.name}, ${b.format}, ${b.description ?? null}, ${b.buyIn * 100}, ${Math.round(b.serviceFeePercent * 100)}, ${b.maxEntries ?? null},
                ${b.infoToPublic}, ${session.userId})
        RETURNING *`;
      await audit(tx, { actorId: session.userId, action: 'tavling.skapad', targetType: 'competition', targetId: rows[0]!.id, after: b, ip: req.ipSealed });
      return rows;
    });
    void changed(c!.id);
    await syncChannel(c!.id, b.infoToPublic ? ['kvallslista', 'sasongslista'] : []);
    reply.status(201);
    return { id: c!.id };
  });

  app.patch<{ Params: { id: string } }>('/:id', { config: { access: { permission: 'competition.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const b = parse(updateCompetitionBody, req.body);
    const before = await withTx(sql, req.ipSealed, async (tx) => {
      const [before] = await tx<CompetitionRow[]>`SELECT * FROM competitions WHERE id = ${id} FOR UPDATE`;
      if (!before) throw notFound('Tävlingen finns inte.');
      await tx`UPDATE competitions SET
          name = ${b.name ?? before.name},
          description = ${b.description === undefined ? before.description : b.description},
          buy_in_ore = ${b.buyIn === undefined ? before.buyInOre : b.buyIn * 100},
          service_fee_bp = ${b.serviceFeePercent === undefined ? before.serviceFeeBp : Math.round(b.serviceFeePercent * 100)},
          max_entries = ${b.maxEntries === undefined ? before.maxEntries : b.maxEntries},
          status = ${b.status ?? before.status},
          format = ${b.format ?? before.format},
          info_to_public = ${b.infoToPublic ?? before.infoToPublic}
        WHERE id = ${id}`;
      await audit(tx, { actorId: session.userId, action: 'tavling.andrad', targetType: 'competition', targetId: id, before, after: b, ip: req.ipSealed });
      return before;
    });
    void changed(id);
    const roles = [
      ...(b.infoToPublic !== undefined && b.infoToPublic !== before.infoToPublic ? ['kvallslista', 'sasongslista'] : []),
    ];
    // När tävlingen avslutas förlorar deltagarna och publiken kanalen.
    const ended = b.status === 'avslutad' && before.status !== 'avslutad';
    if (ended && before.infoToPublic) roles.push('kvallslista', 'sasongslista');
    // Deltagarna får veta det innan de förlorar kanalen (notisen räknar ut mottagarna nu, före synken).
    if (ended) await pushTo('betalda', id, b.name ?? before.name, 'Tävlingen är avslutad.');
    if (roles.length || ended || (b.name && b.name !== before.name)) await syncChannel(id, roles);
    return { ok: true };
  });

  // ─────────── Crew: deltagare och betalningar ───────────
  app.get<{ Params: { id: string } }>('/:id/entries', { config: { access: { permission: 'competition.payments' } } }, async (req) => {
    const id = uuidParam(req.params.id);
    // Förarna visas med alias, även för crew. Namn och konto syns bara i revisionsloggen.
    const rows = await sql<(EntryRow & { decidedByName: string | null })[]>`
      SELECT e.*, dp.display_name AS decided_by_name, (SELECT display_name FROM user_profiles WHERE user_id = e.user_id) AS current_alias
      FROM competition_entries e LEFT JOIN user_profiles dp ON dp.user_id = e.decided_by
      WHERE e.competition_id = ${id} ORDER BY e.created_at DESC LIMIT 1000`;
    return {
      entries: rows.map((r) => ({ ...entryOut(r), decidedByName: r.decidedByName })),
    };
  });

  app.post('/scan', { config: { access: { permission: 'competition.payments' }, rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: perSession } } }, async (req) => {
    const { session } = requireAuth(req);
    const { code } = parse(scanPaymentBody, req.body);
    const entryId = readPaymentCode(config.APP_ENCRYPTION_KEY, code);
    if (!entryId) throw new HttpError(400, 'ogiltig_kod', 'Det här är ingen giltig betalningskod.');
    const [e] = await sql<(EntryRow & { competitionName: string })[]>`
      SELECT e.*, c.name AS competition_name, (SELECT display_name FROM user_profiles WHERE user_id = e.user_id) AS current_alias
      FROM competition_entries e JOIN competitions c ON c.id = e.competition_id WHERE e.id = ${entryId}`;
    if (!e) throw notFound();
    await audit(sql, { actorId: session.userId, action: 'tavling.betalning_skannad', targetUserId: e.userId, targetType: 'competition_entry', targetId: e.id, ip: req.ipSealed });
    return {
      entry: { ...entryOut(e), competitionId: e.competitionId, competitionName: e.competitionName },
    };
  });

  app.post<{ Params: { entryId: string } }>('/entries/:entryId/decision', { config: { access: { permission: 'competition.payments' } } }, async (req) => {
    const { session } = requireAuth(req);
    const entryId = uuidParam(req.params.entryId);
    const { decision } = parse(paymentDecisionBody, req.body);
    const status = decision === 'godkann' ? 'betald' : 'nekad';
    const comp = await withTx(sql, req.ipSealed, async (tx) => {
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
        targetUserId: e.userId, targetType: 'competition_entry', targetId: e.id, after: { buyInOre: e.buyInOre }, ip: req.ipSealed,
      });
      return { competitionId: e.competitionId, userId: e.userId };
    });
    const [c] = await sql<{ name: string }[]>`SELECT name FROM competitions WHERE id = ${comp.competitionId}`;
    await pushTo([comp.userId], comp.competitionId, c?.name ?? 'Tävlingen',
      status === 'betald' ? 'Din betalning är godkänd. Du är med i tävlingen.' : 'Din betalning nekades. Kontakta administratörerna.');
    void changed(comp.competitionId);
    // Betald plats: föraren kommer in i tävlingens infokanal direkt.
    if (status === 'betald') await notify([comp.userId]);
    return { ok: true, status };
  });

  // ─────────── Heat, resultat och leaderboard ───────────
  async function boardFor(id: string, viewer: string) {
    const [c] = await sql<CompetitionRow[]>`SELECT * FROM competitions WHERE id = ${id}`;
    if (!c) throw notFound('Tävlingen finns inte.');
    const entries = await sql<{ id: string; userId: string; alias: string; carMake: string; carModel: string }[]>`
      SELECT e.id, e.user_id, coalesce(p.display_name, e.alias) AS alias, e.car_make, e.car_model
      FROM competition_entries e LEFT JOIN user_profiles p ON p.user_id = e.user_id
      WHERE e.competition_id = ${id} AND e.status = 'betald' ORDER BY e.decided_at`;
    const matches = await sql<MatchRow[]>`
      SELECT id, round, position, entry_a, entry_b, is_bye, winner, score_a, score_b
      FROM competition_matches WHERE competition_id = ${id} ORDER BY round, position`;
    return buildBoard(c.format, entries, matches, viewer);
  }

  // Årets leaderboard: poängen från alla tävlingar som lottats under året, per alias.
  app.get<{ Querystring: { year?: string } }>('/season', { config: { access: { permission: 'competition.view' } } }, async (req) => {
    const { session } = requireAuth(req);
    const now = Number(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric' }).format(new Date()));
    const year = req.query.year === undefined ? now : Number(req.query.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new HttpError(400, 'ogiltigt_ar', 'Ogiltigt år.');
    const yearOf = sql`extract(year FROM created_at AT TIME ZONE 'Europe/Stockholm')::int`;
    const years = (await sql<{ y: number }[]>`SELECT DISTINCT ${yearOf} AS y FROM competitions ORDER BY 1 DESC`).map((r) => r.y);
    const comps = await sql<CompetitionRow[]>`
      SELECT * FROM competitions c WHERE ${yearOf} = ${year}
        AND EXISTS (SELECT 1 FROM competition_matches m WHERE m.competition_id = c.id)`;
    const ids = comps.map((c) => c.id);
    const entries = ids.length ? await sql<{ id: string; competitionId: string; userId: string; alias: string; carMake: string; carModel: string }[]>`
      SELECT e.id, e.competition_id, e.user_id, coalesce(p.display_name, e.alias) AS alias, e.car_make, e.car_model
      FROM competition_entries e LEFT JOIN user_profiles p ON p.user_id = e.user_id
      WHERE e.competition_id = ANY(${ids}::uuid[]) AND e.status = 'betald'` : [];
    const matches = ids.length ? await sql<(MatchRow & { competitionId: string })[]>`
      SELECT id, competition_id, round, position, entry_a, entry_b, is_bye, winner, score_a, score_b
      FROM competition_matches WHERE competition_id = ANY(${ids}::uuid[])` : [];

    const total = new Map<string, { alias: string; points: number; wins: number; competitions: number; titles: number }>();
    for (const c of comps) {
      const es = entries.filter((e) => e.competitionId === c.id);
      const b = buildBoard(c.format, es, matches.filter((m) => m.competitionId === c.id), session.userId);
      // En seger: vinnaren av ett färdigt utslagsträd, eller ettan i en avslutad tävling med lottade par.
      const decided = c.format === 'utslag' ? b.finished : c.status === 'avslutad';
      for (const row of b.leaderboard) {
        const userId = es.find((e) => e.id === row.entryId)!.userId;
        const t = total.get(userId) ?? { alias: row.alias, points: 0, wins: 0, competitions: 0, titles: 0 };
        t.points += row.points; t.wins += row.wins; t.competitions += 1;
        if (decided && row.place === 1) t.titles += 1;
        total.set(userId, t);
      }
    }
    const rows = [...total.entries()].map(([userId, t]) => ({ ...t, mine: userId === session.userId }))
      .sort((a, b) => b.points - a.points || b.titles - a.titles || a.alias.localeCompare(b.alias, 'sv'));
    const leaderboard = rows.map((r) => ({
      place: 1 + rows.findIndex((o) => o.points === r.points && o.titles === r.titles), ...r,
    }));
    return { year, years: years.includes(year) ? years : [year, ...years], competitions: comps.length, leaderboard };
  });

  app.get<{ Params: { id: string } }>('/:id/board', { config: { access: { permission: 'competition.view' } } }, async (req) => {
    const { session } = requireAuth(req);
    return boardFor(uuidParam(req.params.id), session.userId);
  });

  // Lottning: utslagsträd i ett svep, eller nästa omgång med lottade par.
  app.post<{ Params: { id: string } }>('/:id/draw', { config: { access: { permission: 'competition.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    const round = await withTx(sql, req.ipSealed, async (tx) => {
      const [c] = await tx<CompetitionRow[]>`SELECT * FROM competitions WHERE id = ${id} FOR UPDATE`;
      if (!c) throw notFound('Tävlingen finns inte.');
      if (c.status !== 'stangd') throw new HttpError(409, 'anmalan_oppen', c.status === 'oppen' ? 'Stäng anmälan innan du lottar.' : 'Tävlingen är avslutad.');
      const paid = (await tx<{ id: string }[]>`SELECT id FROM competition_entries WHERE competition_id = ${id} AND status = 'betald'`).map((r) => r.id);
      if (paid.length < 2) throw new HttpError(409, 'for_fa_forare', 'Det behövs minst två betalda förare.');
      const existing = await tx<MatchRow[]>`
        SELECT id, round, position, entry_a, entry_b, is_bye, winner, score_a, score_b FROM competition_matches WHERE competition_id = ${id}`;
      let plan;
      if (c.format === 'utslag') {
        if (existing.length) throw new HttpError(409, 'redan_lottad', 'Utslagsträdet är redan lottat.');
        plan = drawKnockout(paid);
      } else {
        const last = Math.max(0, ...existing.map((m) => m.round));
        if (existing.some((m) => m.round === last && !m.winner)) {
          throw new HttpError(409, 'omgang_pagar', `För in alla resultat i omgång ${last} innan nästa omgång lottas.`);
        }
        plan = drawPairs(paid, existing, last + 1);
      }
      for (const m of plan.matches) {
        await tx`INSERT INTO competition_matches (competition_id, round, position, entry_a, entry_b, is_bye, winner)
          VALUES (${id}, ${m.round}, ${m.position}, ${m.a}, ${m.b}, ${m.bye}, ${m.bye ? 'a' : null})`;
      }
      // Frironder i utslagsträdet går vidare direkt.
      for (const m of plan.matches.filter((x) => x.bye && c.format === 'utslag')) {
        await tx.unsafe(`UPDATE competition_matches SET ${m.position % 2 === 0 ? 'entry_a' : 'entry_b'} = $1
          WHERE competition_id = $2 AND round = $3 AND position = $4`, [m.a, id, m.round + 1, Math.floor(m.position / 2)]);
      }
      await audit(tx, { actorId: session.userId, action: 'tavling.lottad', targetType: 'competition', targetId: id, after: { format: c.format, round: plan.round, drivers: paid.length }, ip: req.ipSealed });
      return { round: plan.round, name: c.name };
    });
    void changed(id);
    await pushTo('betalda', id, round.name, round.round > 1 ? `Omgång ${round.round} är lottad.` : 'Lottningen är klar.');
    return { ok: true, round: round.round };
  });

  // Gör om lottningen, så länge inga resultat har förts in.
  app.delete<{ Params: { id: string } }>('/:id/draw', { config: { access: { permission: 'competition.manage' } } }, async (req) => {
    const { session } = requireAuth(req);
    const id = uuidParam(req.params.id);
    await withTx(sql, req.ipSealed, async (tx) => {
      const [c] = await tx<CompetitionRow[]>`SELECT * FROM competitions WHERE id = ${id} FOR UPDATE`;
      if (!c) throw notFound('Tävlingen finns inte.');
      const [lastRow] = await tx<{ last: number | null }[]>`SELECT max(round) AS last FROM competition_matches WHERE competition_id = ${id}`;
      const last = lastRow?.last ?? null;
      if (last === null) throw new HttpError(409, 'ej_lottad', 'Det finns ingen lottning att göra om.');
      const from = c.format === 'utslag' ? 1 : last;
      const [decidedRow] = await tx<{ decided: number }[]>`
        SELECT count(*)::int AS decided FROM competition_matches
        WHERE competition_id = ${id} AND round >= ${from} AND winner IS NOT NULL AND NOT is_bye`;
      if ((decidedRow?.decided ?? 0) > 0) throw new HttpError(409, 'har_resultat', 'Det finns redan resultat, så lottningen kan inte göras om.');
      await tx`DELETE FROM competition_matches WHERE competition_id = ${id} AND round >= ${from}`;
      await audit(tx, { actorId: session.userId, action: 'tavling.lottning_borttagen', targetType: 'competition', targetId: id, after: { fromRound: from }, ip: req.ipSealed });
    });
    void changed(id);
    return { ok: true };
  });

  app.post<{ Params: { matchId: string } }>('/matches/:matchId/result', { config: { access: { permission: 'competition.results' } } }, async (req) => {
    const { session } = requireAuth(req);
    const matchId = uuidParam(req.params.matchId);
    const b = parse(matchResultBody, req.body);
    const comp = await withTx(sql, req.ipSealed, async (tx) => {
      const [m] = await tx<(MatchRow & { competitionId: string })[]>`
        SELECT id, competition_id, round, position, entry_a, entry_b, is_bye, winner, score_a, score_b
        FROM competition_matches WHERE id = ${matchId} FOR UPDATE`;
      if (!m) throw notFound('Heatet finns inte.');
      if (m.isBye) throw new HttpError(409, 'frirond', 'En frirond har inget resultat.');
      const [c] = await tx<CompetitionRow[]>`SELECT * FROM competitions WHERE id = ${m.competitionId}`;
      const winnerEntry = b.winner === 'a' ? m.entryA : b.winner === 'b' ? m.entryB : null;
      // Databasen stoppar den som kör i heatet och resultat som redan förts vidare.
      await tx`UPDATE competition_matches SET winner = ${b.winner}, score_a = ${b.scoreA ?? null}, score_b = ${b.scoreB ?? null},
        recorded_by = ${session.userId} WHERE id = ${matchId}`;
      if (c!.format === 'utslag') {
        await tx.unsafe(`UPDATE competition_matches SET ${m.position % 2 === 0 ? 'entry_a' : 'entry_b'} = $1
          WHERE competition_id = $2 AND round = $3 AND position = $4`, [winnerEntry, m.competitionId, m.round + 1, Math.floor(m.position / 2)]);
      }
      await audit(tx, {
        actorId: session.userId, action: 'tavling.resultat', targetType: 'competition_match', targetId: matchId,
        before: { winner: m.winner, scoreA: m.scoreA, scoreB: m.scoreB }, after: b, ip: req.ipSealed,
      });
      return m.competitionId;
    });
    void changed(comp);
    return { ok: true };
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
