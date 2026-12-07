import type { FastifyInstance, FastifyRequest } from 'fastify';
import { raceListQuery, raceLocationBody, raceReleaseBody } from '@tm/shared';
import { parse } from '../validate';
import { withTx, type Tx } from '../db';
import { forbidden, HttpError, notFound } from '../errors';
import { requireAuth } from '../plugins/auth';
import { uuidParam } from '../services/admin';
import { audit } from '../services/audit';

type InfoList = 'forare' | 'kvall' | 'sasong';
const LISTS: InfoList[] = ['forare', 'kvall', 'sasong'];

/** Hur länge ett utskick visas i listorna. Efter det är racet över. */
const VISIBLE_HOURS = 24;

declare module 'fastify' {
  interface FastifyInstance {
    jobs: { notifyDue: () => Promise<void>; expireRoles: () => Promise<void> };
  }
}

interface LocationRow { id: string; nameEnc: Buffer; mapsUrlEnc: Buffer; addressEnc: Buffer; updatedAt: Date; archivedAt: Date | null }
interface ReleaseRow { id: string; nameEnc: Buffer; mapsUrlEnc: Buffer; addressEnc: Buffer; createdAt: Date; publicAt: Date; author: string }

/**
 * Race hub: förvalda platser som en administratör släpper med ett klick.
 *
 * Förarlista får platsen direkt. Kvällslista och Säsongslista får den direkt eller efter en
 * fördröjning. En ny plats ersätter den förra. Servern avgör vem som får se vad och när – publiken
 * ser bara att en ny plats är på väg och när, aldrig platsen innan den är släppt till dem.
 * Platserna är krypterade i vila och hamnar aldrig i revisionsloggen.
 *
 * Här finns också jobbet som tar bort roller vars tid har gått ut (KVÄLLSLISTA efter 24 timmar).
 */
export default async function raceRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher, events } = app.deps;
  const isStaff = (req: FastifyRequest) => requireAuth(req).eff.permissions.includes('race.manage');

  function asActor<T>(req: FastifyRequest, fn: (tx: Tx, actor: string) => Promise<T>) {
    const { session } = requireAuth(req);
    return withTx(sql, req.ipPrefix, async (tx) => {
      await tx`SELECT set_config('tm.actor', ${session.userId}, true)`;
      return fn(tx, session.userId);
    });
  }

  const locationView = (l: LocationRow) => ({
    id: l.id, name: cipher.decrypt(l.nameEnc), mapsUrl: cipher.decrypt(l.mapsUrlEnc), address: cipher.decrypt(l.addressEnc),
    updatedAt: l.updatedAt, archived: l.archivedAt !== null,
  });
  const releaseView = (r: ReleaseRow, staff: boolean) => ({
    id: r.id, name: cipher.decrypt(r.nameEnc), mapsUrl: cipher.decrypt(r.mapsUrlEnc), address: cipher.decrypt(r.addressEnc),
    releasedAt: r.createdAt,
    // Bara förare och administratörer ser när publiken får platsen.
    ...(staff ? { publicAt: r.publicAt, isPublic: r.publicAt.getTime() <= Date.now(), author: r.author } : {}),
  });

  // ─────────── Förvalda platser (bara administratörer) ───────────
  app.get('/locations', { config: { access: { permission: 'race.manage' } } }, async () => {
    const rows = await sql<LocationRow[]>`SELECT id, name_enc, maps_url_enc, address_enc, updated_at, archived_at FROM race_locations`;
    const locations = rows.map(locationView).sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, 'sv'));
    return { locations };
  });

  app.post('/locations', { config: { access: { permission: 'race.manage' } } }, async (req, reply) => {
    const b = parse(raceLocationBody, req.body);
    const id = await asActor(req, async (tx, actor) => {
      const [r] = await tx<{ id: string }[]>`
        INSERT INTO race_locations (name_enc, maps_url_enc, address_enc, created_by, updated_by)
        VALUES (${cipher.encrypt(b.name)}, ${cipher.encrypt(b.mapsUrl)}, ${cipher.encrypt(b.address)}, ${actor}, ${actor}) RETURNING id`;
      await audit(tx, { actorId: actor, action: 'race.plats_skapad', targetType: 'race_plats', targetId: r!.id, ip: req.ipPrefix });
      return r!.id;
    });
    return reply.status(201).send({ id });
  });

  app.patch<{ Params: { id: string } }>('/locations/:id', { config: { access: { permission: 'race.manage' } } }, async (req) => {
    const id = uuidParam(req.params.id);
    const b = parse(raceLocationBody, req.body);
    await asActor(req, async (tx, actor) => {
      const r = await tx`UPDATE race_locations SET name_enc = ${cipher.encrypt(b.name)}, maps_url_enc = ${cipher.encrypt(b.mapsUrl)},
                           address_enc = ${cipher.encrypt(b.address)}, updated_by = ${actor}
                         WHERE id = ${id} RETURNING id`;
      if (!r.length) throw notFound('Platsen finns inte.');
      await audit(tx, { actorId: actor, action: 'race.plats_andrad', targetType: 'race_plats', targetId: id, ip: req.ipPrefix });
    });
    return { ok: true };
  });

  for (const [path, archived] of [['archive', true], ['restore', false]] as const) {
    app.post<{ Params: { id: string } }>(`/locations/:id/${path}`, { config: { access: { permission: 'race.manage' } } }, async (req) => {
      const id = uuidParam(req.params.id);
      await asActor(req, async (tx, actor) => {
        const r = await tx`UPDATE race_locations SET archived_at = ${archived ? sql`now()` : null}, updated_by = ${actor} WHERE id = ${id} RETURNING id`;
        if (!r.length) throw notFound('Platsen finns inte.');
        await audit(tx, { actorId: actor, action: archived ? 'race.plats_arkiverad' : 'race.plats_aterstalld', targetType: 'race_plats', targetId: id, ip: req.ipPrefix });
      });
      return { ok: true };
    });
  }

  // ─────────── Släpp en plats ───────────
  app.post('/releases', { config: { access: { permission: 'race.manage' } } }, async (req, reply) => {
    const b = parse(raceReleaseBody, req.body);
    const id = await asActor(req, async (tx, actor) => {
      const [loc] = await tx<LocationRow[]>`
        SELECT id, name_enc, maps_url_enc, address_enc, updated_at, archived_at FROM race_locations WHERE id = ${b.locationId} FOR SHARE`;
      if (!loc) throw notFound('Platsen finns inte.');
      if (loc.archivedAt) throw new HttpError(409, 'arkiverad', 'Platsen är arkiverad. Återställ den först.');
      const [r] = await tx<{ id: string }[]>`
        INSERT INTO race_releases (location_id, name_enc, maps_url_enc, address_enc, created_by, public_at)
        VALUES (${loc.id}, ${loc.nameEnc}, ${loc.mapsUrlEnc}, ${loc.addressEnc}, ${actor}, now() + make_interval(mins => ${b.delayMinutes}))
        RETURNING id`;
      // Bara vilken plats och fördröjningen loggas, aldrig adressen.
      await audit(tx, { actorId: actor, action: 'race.slappt', targetType: 'race_plats', targetId: loc.id, after: { utskick: r!.id, fordrojningMinuter: b.delayMinutes }, ip: req.ipPrefix });
      return r!.id;
    });
    for (const l of LISTS) await events.raceChanged(l).catch(() => {});
    if (b.delayMinutes === 0) await notifyDue();
    return reply.status(201).send({ id });
  });

  app.post<{ Params: { id: string } }>('/releases/:id/release-now', { config: { access: { permission: 'race.manage' } } }, async (req) => {
    const id = uuidParam(req.params.id);
    await asActor(req, async (tx, actor) => {
      const r = await tx<{ locationId: string }[]>`
        UPDATE race_releases SET public_at = least(public_at, now()) WHERE id = ${id} RETURNING location_id`;
      if (!r.length) throw notFound('Utskicket finns inte.');
      await audit(tx, { actorId: actor, action: 'race.slappt_till_publik', targetType: 'race_plats', targetId: r[0]!.locationId, after: { utskick: id }, ip: req.ipPrefix });
    });
    await notifyDue();
    return { ok: true };
  });

  // ─────────── Det som visas i Förarlista, Kvällslista och Säsongslista ───────────
  // Bara den senaste platsen gäller: en ny plats ersätter den förra.
  // Förarna (och administratörer) ser den senaste direkt. Publiken ser den när den släpps till dem;
  // fram till dess ser de bara att en ny plats är på väg och när den kommer – inte den gamla platsen,
  // som inte längre gäller.
  app.get('/releases', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const { list } = parse(raceListQuery, req.query);
    const [ch] = await sql<{ canRead: boolean }[]>`
      SELECT a.can_read FROM user_channel_access(${session.userId}) a JOIN channels c ON c.id = a.channel_id WHERE c.info_list = ${list}`;
    if (!ch?.canRead) throw forbidden('Du har inte tillgång till den här listan.');
    const insider = list === 'forare' || isStaff(req);
    const [latest] = await sql<ReleaseRow[]>`
      SELECT r.id, r.name_enc, r.maps_url_enc, r.address_enc, r.created_at, r.public_at, p.display_name AS author
      FROM race_releases r JOIN user_profiles p ON p.user_id = r.created_by
      WHERE r.created_at > now() - make_interval(hours => ${VISIBLE_HOURS})
      ORDER BY r.created_at DESC LIMIT 1`;
    if (!latest) return { current: null, upcoming: null };
    if (insider) return { current: releaseView(latest, true), upcoming: null };
    if (latest.publicAt.getTime() <= Date.now()) return { current: releaseView(latest, false), upcoming: null };
    return { current: null, upcoming: { publicAt: latest.publicAt } };
  });

  // Administratörens historik i race hubben.
  app.get('/history', { config: { access: { permission: 'race.manage' } } }, async () => {
    const rows = await sql<ReleaseRow[]>`
      SELECT r.id, r.name_enc, r.maps_url_enc, r.address_enc, r.created_at, r.public_at, p.display_name AS author
      FROM race_releases r JOIN user_profiles p ON p.user_id = r.created_by
      ORDER BY r.created_at DESC LIMIT 30`;
    return { releases: rows.map((r, i) => ({ ...releaseView(r, true), superseded: i > 0 })) };
  });

  // ─────────── Bakgrundsjobb ───────────
  /** Publiken får en liveuppdatering när en fördröjd plats blir synlig. */
  async function notifyDue() {
    const due = await sql`UPDATE race_releases SET notified_at = now() WHERE notified_at IS NULL AND public_at <= now() RETURNING id`;
    if (due.length) for (const l of LISTS) await events.raceChanged(l).catch(() => {});
  }

  /** Tar bort roller vars tid har gått ut. Var och en loggas, och chattrummen synkas direkt. */
  async function expireRoles() {
    const rows = await sql<{ userId: string; role: string }[]>`SELECT * FROM expire_roles()`;
    for (const userId of new Set(rows.map((r) => r.userId))) {
      await events.toUser(userId, { type: 'permissions.changed' }).catch(() => {});
    }
  }

  app.jobs.notifyDue = notifyDue;
  app.jobs.expireRoles = expireRoles;
  let timer: NodeJS.Timeout | null = null;
  const tick = () => {
    void notifyDue().catch((err) => app.log.error({ err }, 'Liveuppdatering för race hubben misslyckades'));
    void expireRoles().catch((err) => app.log.error({ err }, 'Borttagning av utgångna roller misslyckades'));
  };
  app.addHook('onReady', async () => { tick(); timer = setInterval(tick, 20_000); timer.unref(); });
  app.addHook('onClose', async () => { if (timer) clearInterval(timer); });
}
