import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  announcementBody, announcementQuery, addEveningParticipantBody, addSeasonParticipantBody, createDriverBody, createEveningBody, createSeasonBody, driverNoteBody,
  driverQuery, eveningQuery, listPeopleQuery, seasonQuery, updateDriverBody, updateEveningBody, updateEveningParticipantBody,
  updateSeasonBody, updateSeasonParticipantBody, type Permission,
} from '@tm/shared';
import { parse } from '../validate';
import { withTx, type Tx } from '../db';
import { forbidden, HttpError, notFound } from '../errors';
import { requireAuth } from '../plugins/auth';
import { likePattern, uuidParam } from '../services/admin';
import { audit } from '../services/audit';

type List = 'kvallar' | 'sasonger' | 'forare';

/**
 * Fas 4: Kvällslistan, säsongslistan och förarregistret.
 *
 * Bara administratörer skriver. Ingen kan lägga till, ändra eller ta bort sig själv – det
 * kontrolleras i databasen, som också kräver att API:t säger vem som gör ändringen (tm.actor).
 * Alla visar bara alias. Känsliga fält är krypterade i vila och skickas bara till den som har
 * behörigheten att läsa dem.
 */
export default async function listRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher, events, matrix } = app.deps;
  const changed = (list: List) => events.listChanged(list).catch(() => {});
  /** Publiken på en kväll eller säsong får tillgång till kanalen Kvällslista/Säsongslista – synka rummen direkt. */
  async function resync(userIds: string[]) {
    for (const id of new Set(userIds)) {
      if (matrix) await matrix.reconcileUser(id).catch((err) => app.log.error({ err }, 'Synk av listkanal misslyckades'));
      await events.toUser(id, { type: 'permissions.changed' }).catch(() => {});
    }
  }
  const has = (req: FastifyRequest, p: Permission) => requireAuth(req).eff.permissions.includes(p);
  const dec = (b: Buffer | null) => (b ? cipher.decrypt(b) : null);
  const enc = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : cipher.encrypt(v));

  /** Transaktion där databasen vet vem som gör ändringen. */
  function asActor<T>(req: FastifyRequest, fn: (tx: Tx, actor: string) => Promise<T>) {
    const { session } = requireAuth(req);
    return withTx(sql, req.ipPrefix, async (tx) => {
      await tx`SELECT set_config('tm.actor', ${session.userId}, true)`;
      return fn(tx, session.userId);
    });
  }
  const log = (tx: Tx, req: FastifyRequest, action: string, targetType: string, targetId: string, after: Record<string, unknown>, targetUserId?: string) =>
    audit(tx, { actorId: requireAuth(req).session.userId, action, targetType, targetId, targetUserId, after, ip: req.ipPrefix });
  /** Vilka fält som ändrades – aldrig värdena för känsliga fält. */
  const fields = (b: Record<string, unknown>) => Object.keys(b).filter((k) => b[k] !== undefined);

  // ─────────── Personer att lägga till (bara för den som hanterar en lista) ───────────
  app.get('/people', { config: { access: 'verified' } }, async (req) => {
    if (!has(req, 'evening.manage') && !has(req, 'season.manage') && !has(req, 'driver.registry.manage')) throw forbidden();
    const { session } = requireAuth(req);
    const q = parse(listPeopleQuery, req.query);
    const pattern = q.q ? likePattern(q.q) : '%';
    const rows = await sql<{ id: string; alias: string; isDriver: boolean; hasProfile: boolean }[]>`
      SELECT u.id, p.display_name AS alias,
             EXISTS (SELECT 1 FROM effective_roles(u.id) er WHERE er.key = 'forare') AS is_driver,
             EXISTS (SELECT 1 FROM driver_profiles d WHERE d.user_id = u.id) AS has_profile
      FROM users u JOIN user_profiles p ON p.user_id = u.id
      WHERE user_is_verified(u.id) AND u.id <> ${session.userId} AND p.display_name ILIKE ${pattern}
      ORDER BY p.display_name LIMIT 20`;
    return { people: q.role === 'forare' ? rows.filter((r) => r.isDriver) : rows };
  });

  // ═══════════════════════ Kvällslistan ═══════════════════════
  interface EveningRow {
    id: string; date: string; startsAt: string; clearsAt: Date; audienceCleared: boolean; title: string; description: string | null; status: string; internalNoteEnc: Buffer | null;
    createdAt: Date; updatedAt: Date; drivers: number; participants: number;
  }
  const eveningView = (req: FastifyRequest, e: EveningRow) => ({
    id: e.id, date: e.date, startsAt: e.startsAt, clearsAt: e.clearsAt, audienceCleared: e.audienceCleared,
    title: e.title, description: e.description, status: e.status,
    drivers: e.drivers, participants: e.participants, updatedAt: e.updatedAt,
    // Interna anteckningar bara för den som hanterar listan.
    ...(has(req, 'evening.manage') ? { internalNote: dec(e.internalNoteEnc) } : {}),
  });
  const eveningSelect = (where: ReturnType<typeof sql>) => sql<EveningRow[]>`
    SELECT e.id, to_char(e.date, 'YYYY-MM-DD') AS date, to_char(e.starts_at, 'HH24:MI') AS starts_at,
           evening_clears_at(e.date, e.starts_at) AS clears_at, evening_clears_at(e.date, e.starts_at) <= now() AS audience_cleared, e.title, e.description, e.status, e.internal_note_enc, e.created_at, e.updated_at,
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
    const seeCars = has(req, 'driver.registry.view');
    const parts = await sql<{ userId: string; alias: string; part: string; status: string; note: string | null; addedAt: Date; vehicle: string | null; vehicleModel: string | null }[]>`
      SELECT ep.user_id, p.display_name AS alias, ep.part, ep.status, ep.note, ep.added_at, d.vehicle, d.vehicle_model
      FROM evening_participants ep JOIN user_profiles p ON p.user_id = ep.user_id
      LEFT JOIN driver_profiles d ON d.user_id = ep.user_id
      WHERE ep.evening_id = ${id} ORDER BY ep.part, p.display_name`;
    return {
      evening: eveningView(req, e),
      participants: parts.map((x) => ({
        userId: x.userId, alias: x.alias, part: x.part, status: x.status, addedAt: x.addedAt,
        ...(manage ? { note: x.note } : {}),
        ...(seeCars && x.vehicle ? { car: `${x.vehicle} ${x.vehicleModel}` } : {}),
      })),
    };
  });

  app.post('/evenings', { config: { access: { permission: 'evening.manage' } } }, async (req, reply) => {
    const b = parse(createEveningBody, req.body);
    const id = await asActor(req, async (tx, actor) => {
      const [e] = await tx<{ id: string }[]>`
        INSERT INTO evenings (date, starts_at, title, description, internal_note_enc, created_by, updated_by)
        VALUES (${b.date}, ${b.startsAt}, ${b.title}, ${b.description ?? null}, ${enc(b.internalNote) ?? null}, ${actor}, ${actor}) RETURNING id`;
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
          starts_at = coalesce(${b.startsAt ?? null}::time, starts_at),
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
    // Inställd kväll eller ny tid påverkar publikens tillgång till kanalen.
    if (b.status || b.date || b.startsAt) {
      const audience = await sql<{ userId: string }[]>`SELECT user_id FROM evening_participants WHERE evening_id = ${id} AND part = 'publik'`;
      void resync(audience.map((a) => a.userId));
    }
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
    void resync([b.userId]);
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
    void resync([userId]);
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
    void resync([userId]);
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
    const seeCars = has(req, 'driver.registry.view');
    const parts = await sql<{ userId: string; alias: string; status: string; note: string | null; addedAt: Date; vehicle: string | null; vehicleModel: string | null; driverStatus: string | null }[]>`
      SELECT sp.user_id, p.display_name AS alias, sp.status, sp.note, sp.added_at, d.vehicle, d.vehicle_model, d.status AS driver_status
      FROM season_participants sp JOIN user_profiles p ON p.user_id = sp.user_id
      LEFT JOIN driver_profiles d ON d.user_id = sp.user_id
      WHERE sp.season_id = ${id} ORDER BY sp.status, p.display_name`;
    return {
      season: s,
      participants: parts.map((x) => ({
        userId: x.userId, alias: x.alias, status: x.status, addedAt: x.addedAt,
        ...(manage ? { note: x.note } : {}),
        // Koppling till förarregistret, för den som får se det.
        ...(seeCars && x.vehicle ? { driver: { car: `${x.vehicle} ${x.vehicleModel}`, status: x.driverStatus } } : {}),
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
    if (b.status) {
      const members = await sql<{ userId: string }[]>`SELECT user_id FROM season_participants WHERE season_id = ${id}`;
      void resync(members.map((m) => m.userId));
    }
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
    void resync([b.userId]);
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
    void resync([userId]);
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
    void resync([userId]);
    return { ok: true };
  });

  // ═══════════════════════ Förarregistret ═══════════════════════
  interface DriverRow {
    userId: string; alias: string; vehicle: string; vehicleModel: string; regNumberEnc: Buffer | null; contactEnc: Buffer | null;
    status: string; updatedAt: Date;
  }
  const driverSelect = (where: ReturnType<typeof sql>) => sql<DriverRow[]>`
    SELECT d.user_id, p.display_name AS alias, d.vehicle, d.vehicle_model, d.reg_number_enc, d.contact_enc, d.status, d.updated_at
    FROM driver_profiles d JOIN user_profiles p ON p.user_id = d.user_id
    WHERE ${where} ORDER BY p.display_name`;
  const driverView = (d: DriverRow, sensitive: boolean) => ({
    userId: d.userId, alias: d.alias, vehicle: d.vehicle, vehicleModel: d.vehicleModel, status: d.status, updatedAt: d.updatedAt,
    ...(sensitive ? { regNumber: dec(d.regNumberEnc), contact: dec(d.contactEnc) } : {}),
  });

  app.get('/drivers', { config: { access: { permission: 'driver.registry.view' } } }, async (req) => {
    const q = parse(driverQuery, req.query);
    const sensitive = has(req, 'driver.sensitive.read');
    const rows = await driverSelect(sql`(${q.status ?? null}::text IS NULL OR d.status = ${q.status ?? null})`);
    let list = rows.map((d) => driverView(d, sensitive));
    if (q.q) {
      // Registreringsnumren är krypterade, så sökningen görs här efter dekryptering – och bara för den som får se dem.
      const needle = q.q.toLocaleLowerCase('sv');
      const plate = needle.replace(/[\s-]/g, '');
      list = list.filter((d) => [d.alias, d.vehicle, d.vehicleModel, `${d.vehicle} ${d.vehicleModel}`].some((v) => v.toLocaleLowerCase('sv').includes(needle))
        || (sensitive && 'regNumber' in d && d.regNumber?.toLocaleLowerCase('sv').includes(plate)));
    }
    return { drivers: list };
  });

  /** Min egen förarprofil, med mina egna uppgifter. Bara läsning – föraren ändrar inget själv. */
  app.get('/drivers/me', { config: { access: { permission: 'driver.self.view' } } }, async (req) => {
    const { session } = requireAuth(req);
    const [d] = await driverSelect(sql`d.user_id = ${session.userId}`);
    return { driver: d ? driverView(d, true) : null };
  });

  app.get('/drivers/:userId', { config: { access: { permission: 'driver.registry.view' } } }, async (req) => {
    const userId = uuidParam((req.params as { userId: string }).userId);
    const [d] = await driverSelect(sql`d.user_id = ${userId}`);
    if (!d) throw notFound('Föraren finns inte i registret');
    const notes = has(req, 'driver.notes.read')
      ? (await sql<{ id: number; bodyEnc: Buffer; createdAt: Date; author: string }[]>`
          SELECT n.id, n.body_enc, n.created_at, p.display_name AS author
          FROM driver_notes n JOIN user_profiles p ON p.user_id = n.author_id
          WHERE n.driver_id = ${userId} ORDER BY n.created_at DESC`).map((n) => ({ id: n.id, body: cipher.decrypt(n.bodyEnc), createdAt: n.createdAt, author: n.author }))
      : undefined;
    const [stats] = await sql<{ evenings: number; seasons: number }[]>`
      SELECT (SELECT count(*)::int FROM evening_participants WHERE user_id = ${userId}) AS evenings,
             (SELECT count(*)::int FROM season_participants WHERE user_id = ${userId} AND status = 'aktiv') AS seasons`;
    return { driver: driverView(d, has(req, 'driver.sensitive.read')), notes, stats };
  });

  app.post('/drivers', { config: { access: { permission: 'driver.registry.manage' } } }, async (req, reply) => {
    const b = parse(createDriverBody, req.body);
    await asActor(req, async (tx, actor) => {
      await tx`INSERT INTO driver_profiles (user_id, vehicle, vehicle_model, reg_number_enc, contact_enc, status, created_by, updated_by)
        VALUES (${b.userId}, ${b.vehicle}, ${b.vehicleModel}, ${enc(b.regNumber) ?? null}, ${enc(b.contact) ?? null}, ${b.status}, ${actor}, ${actor})`;
      // Känsliga värden loggas aldrig, bara att de finns.
      await log(tx, req, 'forare.profil_skapad', 'driver', b.userId, { fields: fields(b), status: b.status }, b.userId);
    });
    void changed('forare');
    reply.code(201);
    return { ok: true };
  });

  app.patch('/drivers/:userId', { config: { access: { permission: 'driver.registry.manage' } } }, async (req) => {
    const userId = uuidParam((req.params as { userId: string }).userId);
    const b = parse(updateDriverBody, req.body);
    await asActor(req, async (tx, actor) => {
      const r = await tx`UPDATE driver_profiles SET
          vehicle = coalesce(${b.vehicle ?? null}, vehicle),
          vehicle_model = coalesce(${b.vehicleModel ?? null}, vehicle_model),
          reg_number_enc = CASE WHEN ${b.regNumber !== undefined} THEN ${enc(b.regNumber) ?? null}::bytea ELSE reg_number_enc END,
          contact_enc = CASE WHEN ${b.contact !== undefined} THEN ${enc(b.contact) ?? null}::bytea ELSE contact_enc END,
          status = coalesce(${b.status ?? null}, status),
          updated_by = ${actor}
        WHERE user_id = ${userId} RETURNING 1`;
      if (!r.length) throw notFound('Föraren finns inte i registret');
      await log(tx, req, 'forare.profil_andrad', 'driver', userId, { fields: fields(b), ...(b.status ? { status: b.status } : {}) }, userId);
    });
    void changed('forare');
    return { ok: true };
  });

  app.post('/drivers/:userId/notes', { config: { access: { permission: 'driver.registry.manage' } } }, async (req, reply) => {
    if (!has(req, 'driver.notes.read')) throw forbidden();
    const userId = uuidParam((req.params as { userId: string }).userId);
    const b = parse(driverNoteBody, req.body);
    await asActor(req, async (tx, actor) => {
      const [n] = await tx<{ id: number }[]>`INSERT INTO driver_notes (driver_id, author_id, body_enc) VALUES (${userId}, ${actor}, ${cipher.encrypt(b.body)}) RETURNING id`;
      await log(tx, req, 'forare.anteckning', 'driver', userId, { noteId: n!.id }, userId);
    });
    void changed('forare');
    reply.code(201);
    return { ok: true };
  });

  // ═══════════════════════ Platsinfo ═══════════════════════
  // Förarna får platsinfon direkt. Publiken (kvällens och säsongens) får den när public_at har passerat.
  interface AnnRow { id: string; eveningId: string; title: string; date: string; startsAt: string; bodyEnc: Buffer; createdAt: Date; publicAt: Date; author: string }
  const annView = (a: AnnRow, staff: boolean) => ({
    id: a.id, eveningId: a.eveningId, evening: { title: a.title, date: a.date, startsAt: a.startsAt },
    body: cipher.decrypt(a.bodyEnc), createdAt: a.createdAt,
    // Tidpunkten för publiken visas bara för förare och administratörer.
    ...(staff ? { publicAt: a.publicAt, isPublic: a.publicAt.getTime() <= Date.now(), author: a.author } : {}),
  });
  const annSelect = (where: ReturnType<typeof sql>) => sql<AnnRow[]>`
    SELECT a.id, a.evening_id, e.title, to_char(e.date, 'YYYY-MM-DD') AS date, to_char(e.starts_at, 'HH24:MI') AS starts_at,
           a.body_enc, a.created_at, a.public_at, p.display_name AS author
    FROM evening_announcements a JOIN evenings e ON e.id = a.evening_id JOIN user_profiles p ON p.user_id = a.created_by
    WHERE e.status <> 'installd' AND evening_clears_at(e.date, e.starts_at) > now() AND ${where}
    ORDER BY e.date, e.starts_at, a.created_at DESC`;

  app.get('/announcements', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const { list } = parse(announcementQuery, req.query);
    const [ch] = await sql<{ canRead: boolean }[]>`
      SELECT a.can_read FROM user_channel_access(${session.userId}) a JOIN channels c ON c.id = a.channel_id WHERE c.info_list = ${list}`;
    if (!ch?.canRead) throw forbidden('Du har inte tillgång till den här listan.');
    const staff = has(req, 'evening.manage');
    const me = session.userId;
    if (list === 'forare') {
      // Förarna får allt direkt.
      return { announcements: (await annSelect(sql`true`)).map((a) => annView(a, true)) };
    }
    const released = sql`(a.public_at <= now() OR ${staff})`;
    const rows = list === 'kvall'
      ? await annSelect(sql`${released} AND (${staff} OR user_has_role(${me}, 'kvallslista')
          OR EXISTS (SELECT 1 FROM evening_participants ep WHERE ep.evening_id = e.id AND ep.user_id = ${me} AND ep.part = 'publik'))`)
      : await annSelect(sql`${released} AND (${staff} OR user_has_role(${me}, 'sasongslista')
          OR EXISTS (SELECT 1 FROM season_participants sp JOIN seasons s ON s.id = sp.season_id
                     WHERE sp.user_id = ${me} AND sp.status = 'aktiv' AND s.status <> 'avslutad' AND e.date BETWEEN s.starts_on AND s.ends_on))`);
    return { announcements: rows.map((a) => annView(a, staff)) };
  });

  app.get('/evenings/:id/announcements', { config: { access: { permission: 'evening.manage' } } }, async (req) => {
    const id = uuidParam((req.params as { id: string }).id);
    const rows = await sql<AnnRow[]>`
      SELECT a.id, a.evening_id, e.title, to_char(e.date, 'YYYY-MM-DD') AS date, to_char(e.starts_at, 'HH24:MI') AS starts_at,
             a.body_enc, a.created_at, a.public_at, p.display_name AS author
      FROM evening_announcements a JOIN evenings e ON e.id = a.evening_id JOIN user_profiles p ON p.user_id = a.created_by
      WHERE a.evening_id = ${id} ORDER BY a.created_at DESC`;
    return { announcements: rows.map((a) => annView(a, true)) };
  });

  app.post('/evenings/:id/announcements', { config: { access: { permission: 'evening.manage' } } }, async (req, reply) => {
    const id = uuidParam((req.params as { id: string }).id);
    const b = parse(announcementBody, req.body);
    const annId = await asActor(req, async (tx, actor) => {
      const [e] = await tx<{ over: boolean; status: string }[]>`SELECT evening_clears_at(date, starts_at) <= now() AS over, status FROM evenings WHERE id = ${id}`;
      if (!e) throw notFound('Kvällen hittades inte');
      if (e.over || e.status === 'installd') throw new HttpError(409, 'kvallen_over', 'Kvällen är över eller inställd.');
      const [a] = await tx<{ id: string }[]>`
        INSERT INTO evening_announcements (evening_id, body_enc, created_by, public_at)
        VALUES (${id}, ${cipher.encrypt(b.body)}, ${actor}, now() + make_interval(mins => ${b.delayMinutes})) RETURNING id`;
      // Själva platsen loggas aldrig, bara att den skickades och när publiken får den.
      await log(tx, req, 'kvall.platsinfo', 'evening', id, { announcementId: a!.id, delayMinutes: b.delayMinutes });
      return a!.id;
    });
    void events.announcementChanged('forare').catch(() => {});
    if (b.delayMinutes === 0) await notifyDue();
    reply.code(201);
    return { id: annId };
  });

  /** Släpp till publiken nu, före den utlovade tiden. */
  app.post('/announcements/:id/release', { config: { access: { permission: 'evening.manage' } } }, async (req) => {
    const id = uuidParam((req.params as { id: string }).id);
    await asActor(req, async (tx) => {
      const r = await tx<{ eveningId: string }[]>`UPDATE evening_announcements SET public_at = least(public_at, now()) WHERE id = ${id} RETURNING evening_id`;
      if (!r.length) throw notFound('Platsinfon hittades inte');
      await log(tx, req, 'kvall.platsinfo_slappt', 'evening', r[0]!.eveningId, { announcementId: id });
    });
    await notifyDue();
    return { ok: true };
  });

  // ─────────── Bakgrundsjobb: släpp platsinfo i tid, rensa publiken efter kvällen ───────────
  async function notifyDue() {
    const due = await sql`UPDATE evening_announcements SET notified_at = now() WHERE notified_at IS NULL AND public_at <= now() RETURNING id`;
    if (due.length) {
      await events.announcementChanged('kvall').catch(() => {});
      await events.announcementChanged('sasong').catch(() => {});
      await events.announcementChanged('forare').catch(() => {});
    }
  }
  async function clearAudiences() {
    const removed = await sql<{ eveningId: string; userId: string }[]>`SELECT * FROM clear_evening_audiences()`;
    if (!removed.length) return;
    await withTx(sql, null, async (tx) => {
      for (const eveningId of new Set(removed.map((r) => r.eveningId))) {
        const users = removed.filter((r) => r.eveningId === eveningId).map((r) => r.userId);
        await audit(tx, { actorId: null, action: 'kvall.publik_rensad', targetType: 'evening', targetId: eveningId, after: { count: users.length } });
      }
    });
    void changed('kvallar');
    await resync(removed.map((r) => r.userId));
  }
  const tick = () => { void notifyDue().catch((err) => app.log.error({ err }, 'Platsinfo')); void clearAudiences().catch((err) => app.log.error({ err }, 'Rensning')); };
  const timer = setInterval(tick, 20_000);
  timer.unref();
  app.addHook('onReady', async () => tick());
  app.addHook('onClose', async () => clearInterval(timer));
  // Objektet ägs av appen (se app.ts), så att jobben kan köras även utanför den här modulen, t.ex. i tester.
  app.listJobs.notifyDue = notifyDue;
  app.listJobs.clearAudiences = clearAudiences;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Bakgrundsjobben för platsinfo och rensning av publik. */
    listJobs: { notifyDue: () => Promise<void>; clearAudiences: () => Promise<void> };
  }
}
