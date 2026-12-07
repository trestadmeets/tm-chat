import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  addEveningParticipantBody, addSeasonParticipantBody, createEveningBody, createSeasonBody,
  eveningQuery, listPeopleQuery, seasonQuery, updateEveningBody, updateEveningParticipantBody,
  updateSeasonBody, updateSeasonParticipantBody, type Permission,
} from '@tm/shared';
import { parse } from '../validate';
import { withTx, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { requireAuth } from '../plugins/auth';
import { likePattern, uuidParam } from '../services/admin';
import { audit } from '../services/audit';

type List = 'kvallar' | 'sasonger';

/**
 * Fas 4: Kvällslistan och säsongslistan.
 *
 * Bara administratörer skriver. Ingen kan lägga till, ändra eller ta bort sig själv – det
 * kontrolleras i databasen, som också kräver att API:t säger vem som gör ändringen (tm.actor).
 * Alla visar bara alias. Känsliga fält är krypterade i vila och skickas bara till den som har
 * behörigheten att läsa dem.
 */
export default async function listRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher, events } = app.deps;
  const changed = (list: List) => events.listChanged(list).catch(() => {});
  const has = (req: FastifyRequest, p: Permission) => requireAuth(req).eff.permissions.includes(p);
  const dec = (b: Buffer | null) => (b ? cipher.decrypt(b) : null);
  const enc = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : cipher.encrypt(v));

  /** Transaktion där databasen vet vem som gör ändringen. */
  function asActor<T>(req: FastifyRequest, fn: (tx: Tx, actor: string) => Promise<T>) {
    const { session } = requireAuth(req);
    return withTx(sql, req.ipSealed, async (tx) => {
      await tx`SELECT set_config('tm.actor', ${session.userId}, true)`;
      return fn(tx, session.userId);
    });
  }
  const log = (tx: Tx, req: FastifyRequest, action: string, targetType: string, targetId: string, after: Record<string, unknown>, targetUserId?: string) =>
    audit(tx, { actorId: requireAuth(req).session.userId, action, targetType, targetId, targetUserId, after, ip: req.ipSealed });
  /** Vilka fält som ändrades – aldrig värdena för känsliga fält. */
  const fields = (b: Record<string, unknown>) => Object.keys(b).filter((k) => b[k] !== undefined);

  // ─────────── Personer att lägga till (bara för den som hanterar en lista) ───────────
  app.get('/people', { config: { access: 'verified' } }, async (req) => {
    if (!has(req, 'evening.manage') && !has(req, 'season.manage')) throw forbidden();
    const { session } = requireAuth(req);
    const q = parse(listPeopleQuery, req.query);
    const pattern = q.q ? likePattern(q.q) : '%';
    const rows = await sql<{ id: string; alias: string; isDriver: boolean }[]>`
      SELECT u.id, p.display_name AS alias,
             EXISTS (SELECT 1 FROM effective_roles(u.id) er WHERE er.key = 'forare') AS is_driver
      FROM users u JOIN user_profiles p ON p.user_id = u.id
      WHERE user_is_verified(u.id) AND u.id <> ${session.userId} AND p.display_name ILIKE ${pattern}
      ORDER BY p.display_name LIMIT 20`;
    return { people: q.role === 'forare' ? rows.filter((r) => r.isDriver) : rows };
  });

  // ═══════════════════════ Kvällslistan ═══════════════════════
  interface EveningRow {
    id: string; date: string; title: string; description: string | null; status: string; internalNoteEnc: Buffer | null;
    createdAt: Date; updatedAt: Date; drivers: number; participants: number;
  }
  const eveningView = (req: FastifyRequest, e: EveningRow) => ({
    id: e.id, date: e.date, title: e.title, description: e.description, status: e.status,
    drivers: e.drivers, participants: e.participants, updatedAt: e.updatedAt,
    // Interna anteckningar bara för den som hanterar listan.
    ...(has(req, 'evening.manage') ? { internalNote: dec(e.internalNoteEnc) } : {}),
  });
  const eveningSelect = (where: ReturnType<typeof sql>) => sql<EveningRow[]>`
    SELECT e.id, to_char(e.date, 'YYYY-MM-DD') AS date, e.title, e.description, e.status, e.internal_note_enc, e.created_at, e.updated_at,
           (SELECT count(*)::int FROM evening_participants ep WHERE ep.evening_id = e.id AND ep.part = 'forare') AS drivers,
           (SELECT count(*)::int FROM evening_participants ep WHERE ep.evening_id = e.id) AS participants
    FROM evenings e WHERE ${where} ORDER BY e.date, e.created_at`;

  app.get('/evenings', { config: { access: { permission: 'evening.view' } } }, async (req) => {
    const q = parse(eveningQuery, req.query);
    const rows = await eveningSelect(sql`
      (${q.from ?? null}::date IS NULL OR e.date >= ${q.from ?? null}::date)
      AND (${q.to ?? null}::date IS NULL OR e.date <= ${q.to ?? null}::date)
      AND (${q.status ?? null}::text IS NULL OR e.status = ${q.status ?? null})`);
    return { evenings: rows.map((e) => eveningView(req, e)) };
  });

  app.get('/evenings/:id', { config: { access: { permission: 'evening.view' } } }, async (req) => {
    const id = uuidParam((req.params as { id: string }).id);
    const [e] = await eveningSelect(sql`e.id = ${id}`);
    if (!e) throw notFound('Kvällen hittades inte');
    const manage = has(req, 'evening.manage');
    const parts = await sql<{ userId: string; alias: string; part: string; status: string; note: string | null; addedAt: Date }[]>`
      SELECT ep.user_id, p.display_name AS alias, ep.part, ep.status, ep.note, ep.added_at
      FROM evening_participants ep JOIN user_profiles p ON p.user_id = ep.user_id
      WHERE ep.evening_id = ${id} ORDER BY ep.part, p.display_name`;
    return {
      evening: eveningView(req, e),
      participants: parts.map((x) => ({
        userId: x.userId, alias: x.alias, part: x.part, status: x.status, addedAt: x.addedAt,
        ...(manage ? { note: x.note } : {}),
      })),
    };
  });

  app.post('/evenings', { config: { access: { permission: 'evening.manage' } } }, async (req, reply) => {
    const b = parse(createEveningBody, req.body);
    const id = await asActor(req, async (tx, actor) => {
      const [e] = await tx<{ id: string }[]>`
        INSERT INTO evenings (date, title, description, internal_note_enc, created_by, updated_by)
        VALUES (${b.date}, ${b.title}, ${b.description ?? null}, ${enc(b.internalNote) ?? null}, ${actor}, ${actor}) RETURNING id`;
      await log(tx, req, 'kvall.skapad', 'evening', e!.id, { date: b.date, title: b.title });
      return e!.id;
    });
    void changed('kvallar');
    reply.code(201);
    return { id };
  });

  app.patch('/evenings/:id', { config: { access: { permission: 'evening.manage' } } }, async (req) => {
    const id = uuidParam((req.params as { id: string }).id);
    const b = parse(updateEveningBody, req.body);
    await asActor(req, async (tx, actor) => {
      const r = await tx`
        UPDATE evenings SET
          date = coalesce(${b.date ?? null}::date, date),
          title = coalesce(${b.title ?? null}, title),
          description = CASE WHEN ${b.description !== undefined} THEN ${b.description ?? null} ELSE description END,
          internal_note_enc = CASE WHEN ${b.internalNote !== undefined} THEN ${enc(b.internalNote) ?? null}::bytea ELSE internal_note_enc END,
          status = coalesce(${b.status ?? null}, status),
          updated_by = ${actor}
        WHERE id = ${id} RETURNING id`;
      if (!r.length) throw notFound('Kvällen hittades inte');
      await log(tx, req, 'kvall.andrad', 'evening', id, { fields: fields(b), ...(b.status ? { status: b.status } : {}) });
    });
    void changed('kvallar');
    return { ok: true };
  });

  app.post('/evenings/:id/participants', { config: { access: { permission: 'evening.manage' } } }, async (req, reply) => {
    const id = uuidParam((req.params as { id: string }).id);
    const b = parse(addEveningParticipantBody, req.body);
    await asActor(req, async (tx, actor) => {
      await tx`INSERT INTO evening_participants (evening_id, user_id, part, status, note, added_by, updated_by)
        VALUES (${id}, ${b.userId}, ${b.part}, ${b.status}, ${b.note ?? null}, ${actor}, ${actor})`;
      await log(tx, req, 'kvall.deltagare_tillagd', 'evening', id, { part: b.part, status: b.status }, b.userId);
    });
    void changed('kvallar');
    reply.code(201);
    return { ok: true };
  });

  app.patch('/evenings/:id/participants/:userId', { config: { access: { permission: 'evening.manage' } } }, async (req) => {
    const p = req.params as { id: string; userId: string };
    const id = uuidParam(p.id);
    const userId = uuidParam(p.userId);
    const b = parse(updateEveningParticipantBody, req.body);
    await asActor(req, async (tx, actor) => {
      const r = await tx`UPDATE evening_participants SET
          part = coalesce(${b.part ?? null}, part), status = coalesce(${b.status ?? null}, status),
          note = CASE WHEN ${b.note !== undefined} THEN ${b.note ?? null} ELSE note END, updated_by = ${actor}
        WHERE evening_id = ${id} AND user_id = ${userId} RETURNING 1`;
      if (!r.length) throw notFound('Personen finns inte på kvällen');
      await log(tx, req, 'kvall.deltagare_andrad', 'evening', id, { fields: fields(b), ...(b.status ? { status: b.status } : {}), ...(b.part ? { part: b.part } : {}) }, userId);
    });
    void changed('kvallar');
    return { ok: true };
  });

  app.delete('/evenings/:id/participants/:userId', { config: { access: { permission: 'evening.manage' } } }, async (req) => {
    const p = req.params as { id: string; userId: string };
    const id = uuidParam(p.id);
    const userId = uuidParam(p.userId);
    await asActor(req, async (tx) => {
      const r = await tx`DELETE FROM evening_participants WHERE evening_id = ${id} AND user_id = ${userId} RETURNING 1`;
      if (!r.length) throw notFound('Personen finns inte på kvällen');
      await log(tx, req, 'kvall.deltagare_borttagen', 'evening', id, {}, userId);
    });
    void changed('kvallar');
    return { ok: true };
  });

  // ═══════════════════════ Säsongslistan ═══════════════════════
  interface SeasonRow { id: string; name: string; description: string | null; startsOn: string; endsOn: string; status: string; active: number; total: number }
  const seasonSelect = (where: ReturnType<typeof sql>) => sql<SeasonRow[]>`
    SELECT s.id, s.name, s.description, to_char(s.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(s.ends_on, 'YYYY-MM-DD') AS ends_on, s.status,
           (SELECT count(*)::int FROM season_participants sp WHERE sp.season_id = s.id AND sp.status = 'aktiv') AS active,
           (SELECT count(*)::int FROM season_participants sp WHERE sp.season_id = s.id) AS total
    FROM seasons s WHERE ${where} ORDER BY s.starts_on DESC, s.name`;

  app.get('/seasons', { config: { access: { permission: 'season.view' } } }, async (req) => {
    const q = parse(seasonQuery, req.query);
    const pattern = q.q ? likePattern(q.q) : null;
    const rows = await seasonSelect(sql`
      (${q.status ?? null}::text IS NULL OR s.status = ${q.status ?? null})
      AND (${pattern}::text IS NULL OR s.name ILIKE ${pattern}
           OR EXISTS (SELECT 1 FROM season_participants sp JOIN user_profiles p ON p.user_id = sp.user_id
                      WHERE sp.season_id = s.id AND p.display_name ILIKE ${pattern}))`);
    return { seasons: rows };
  });

  app.get('/seasons/:id', { config: { access: { permission: 'season.view' } } }, async (req) => {
    const id = uuidParam((req.params as { id: string }).id);
    const [s] = await seasonSelect(sql`s.id = ${id}`);
    if (!s) throw notFound('Säsongen hittades inte');
    const manage = has(req, 'season.manage');
    const parts = await sql<{ userId: string; alias: string; status: string; note: string | null; addedAt: Date }[]>`
      SELECT sp.user_id, p.display_name AS alias, sp.status, sp.note, sp.added_at
      FROM season_participants sp JOIN user_profiles p ON p.user_id = sp.user_id
      WHERE sp.season_id = ${id} ORDER BY sp.status, p.display_name`;
    return {
      season: s,
      participants: parts.map((x) => ({
        userId: x.userId, alias: x.alias, status: x.status, addedAt: x.addedAt,
        ...(manage ? { note: x.note } : {}),
      })),
    };
  });

  /** Säsongens historik ur revisionsloggen: vem som lades till, ändrades och togs bort, och av vem. */
  app.get('/seasons/:id/history', { config: { access: { permission: 'season.manage' } } }, async (req) => {
    const id = uuidParam((req.params as { id: string }).id);
    const rows = await sql`
      SELECT a.created_at AS at, a.action, a.after, ap.display_name AS actor, tp.display_name AS target
      FROM audit_log a
      LEFT JOIN user_profiles ap ON ap.user_id = a.actor_id
      LEFT JOIN user_profiles tp ON tp.user_id = a.target_user_id
      WHERE a.target_type = 'season' AND a.target_id = ${id}
      ORDER BY a.created_at DESC LIMIT 200`;
    return { history: rows };
  });

  app.post('/seasons', { config: { access: { permission: 'season.manage' } } }, async (req, reply) => {
    const b = parse(createSeasonBody, req.body);
    const id = await asActor(req, async (tx, actor) => {
      const [s] = await tx<{ id: string }[]>`
        INSERT INTO seasons (name, description, starts_on, ends_on, created_by, updated_by)
        VALUES (${b.name}, ${b.description ?? null}, ${b.startsOn}, ${b.endsOn}, ${actor}, ${actor}) RETURNING id`;
      await log(tx, req, 'sasong.skapad', 'season', s!.id, { name: b.name, startsOn: b.startsOn, endsOn: b.endsOn });
      return s!.id;
    });
    void changed('sasonger');
    reply.code(201);
    return { id };
  });

  app.patch('/seasons/:id', { config: { access: { permission: 'season.manage' } } }, async (req) => {
    const id = uuidParam((req.params as { id: string }).id);
    const b = parse(updateSeasonBody, req.body);
    await asActor(req, async (tx, actor) => {
      const r = await tx`
        UPDATE seasons SET
          name = coalesce(${b.name ?? null}, name),
          description = CASE WHEN ${b.description !== undefined} THEN ${b.description ?? null} ELSE description END,
          starts_on = coalesce(${b.startsOn ?? null}::date, starts_on),
          ends_on = coalesce(${b.endsOn ?? null}::date, ends_on),
          status = coalesce(${b.status ?? null}, status),
          updated_by = ${actor}
        WHERE id = ${id} RETURNING id`;
      if (!r.length) throw notFound('Säsongen hittades inte');
      await log(tx, req, 'sasong.andrad', 'season', id, { fields: fields(b), ...(b.status ? { status: b.status } : {}) });
    });
    void changed('sasonger');
    return { ok: true };
  });

  app.post('/seasons/:id/participants', { config: { access: { permission: 'season.manage' } } }, async (req, reply) => {
    const id = uuidParam((req.params as { id: string }).id);
    const b = parse(addSeasonParticipantBody, req.body);
    await asActor(req, async (tx, actor) => {
      await tx`INSERT INTO season_participants (season_id, user_id, status, note, added_by, updated_by)
        VALUES (${id}, ${b.userId}, ${b.status}, ${b.note ?? null}, ${actor}, ${actor})`;
      await log(tx, req, 'sasong.deltagare_tillagd', 'season', id, { status: b.status }, b.userId);
    });
    void changed('sasonger');
    reply.code(201);
    return { ok: true };
  });

  app.patch('/seasons/:id/participants/:userId', { config: { access: { permission: 'season.manage' } } }, async (req) => {
    const p = req.params as { id: string; userId: string };
    const id = uuidParam(p.id);
    const userId = uuidParam(p.userId);
    const b = parse(updateSeasonParticipantBody, req.body);
    await asActor(req, async (tx, actor) => {
      const r = await tx`UPDATE season_participants SET status = coalesce(${b.status ?? null}, status),
          note = CASE WHEN ${b.note !== undefined} THEN ${b.note ?? null} ELSE note END, updated_by = ${actor}
        WHERE season_id = ${id} AND user_id = ${userId} RETURNING 1`;
      if (!r.length) throw notFound('Personen finns inte i säsongen');
      await log(tx, req, 'sasong.deltagare_andrad', 'season', id, { fields: fields(b), ...(b.status ? { status: b.status } : {}) }, userId);
    });
    void changed('sasonger');
    return { ok: true };
  });

  app.delete('/seasons/:id/participants/:userId', { config: { access: { permission: 'season.manage' } } }, async (req) => {
    const p = req.params as { id: string; userId: string };
    const id = uuidParam(p.id);
    const userId = uuidParam(p.userId);
    await asActor(req, async (tx) => {
      const r = await tx`DELETE FROM season_participants WHERE season_id = ${id} AND user_id = ${userId} RETURNING 1`;
      if (!r.length) throw notFound('Personen finns inte i säsongen');
      await log(tx, req, 'sasong.deltagare_borttagen', 'season', id, {}, userId);
    });
    void changed('sasonger');
    return { ok: true };
  });
}
