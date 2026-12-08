import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { guardHashInput, leakAttemptBody, placeVariants, raceHistoryQuery, raceListQuery, raceLocationBody, raceReleaseBody } from '@tm/shared';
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
interface ReleaseRow { id: string; nameEnc: Buffer; mapsUrlEnc: Buffer; addressEnc: Buffer; createdAt: Date; publicAt: Date; author: string; competitionId: string | null; driversOnly: boolean }

/**
 * Race hub: förvalda platser som en administratör släpper med ett klick.
 *
 * Förarlista får platsen direkt. Kvällslista och Säsongslista får den direkt eller efter en
 * fördröjning, eller aldrig om administratören släpper den för bara förare. En ny plats ersätter den förra. Servern avgör vem som får se vad och när – publiken
 * ser bara att en ny plats är på väg och när, aldrig platsen innan den är släppt till dem.
 * Platserna är krypterade i vila och hamnar aldrig i revisionsloggen.
 *
 * En plats kan också släppas från en tävling. Den visas i tävlingens infokanal, för deltagarna som har
 * betalat direkt. Har eventet kryssat i publiken visas den också för publiken, i tävlingskanalen och i
 * Kvällslista och Säsongslista, efter fördröjningen. Förarlista får aldrig en tävlings utskick.
 * En avslutad tävlings utskick visas inte längre någonstans utom för administratörerna.
 *
 * Här finns också jobbet som tar bort roller vars tid har gått ut (KVÄLLSLISTA efter 24 timmar).
 */
export default async function raceRoutes(app: FastifyInstance) {
  const sql = app.sql;
  const { cipher, events, push } = app.deps;
  const isStaff = (req: FastifyRequest) => requireAuth(req).eff.permissions.includes('race.manage');

  function asActor<T>(req: FastifyRequest, fn: (tx: Tx, actor: string) => Promise<T>) {
    const { session } = requireAuth(req);
    return withTx(sql, req.ipSealed, async (tx) => {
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
    ...(staff ? { publicAt: r.publicAt, isPublic: !r.driversOnly && r.publicAt.getTime() <= Date.now(), driversOnly: r.driversOnly, author: r.author } : {}),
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
      await audit(tx, { actorId: actor, action: 'race.plats_skapad', targetType: 'race_plats', targetId: r!.id, ip: req.ipSealed });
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
      await audit(tx, { actorId: actor, action: 'race.plats_andrad', targetType: 'race_plats', targetId: id, ip: req.ipSealed });
    });
    return { ok: true };
  });

  for (const [path, archived] of [['archive', true], ['restore', false]] as const) {
    app.post<{ Params: { id: string } }>(`/locations/:id/${path}`, { config: { access: { permission: 'race.manage' } } }, async (req) => {
      const id = uuidParam(req.params.id);
      await asActor(req, async (tx, actor) => {
        const r = await tx`UPDATE race_locations SET archived_at = ${archived ? sql`now()` : null}, updated_by = ${actor} WHERE id = ${id} RETURNING id`;
        if (!r.length) throw notFound('Platsen finns inte.');
        await audit(tx, { actorId: actor, action: archived ? 'race.plats_arkiverad' : 'race.plats_aterstalld', targetType: 'race_plats', targetId: id, ip: req.ipSealed });
      });
      return { ok: true };
    });
  }

  // ─────────── Släpp en plats ───────────
  app.post('/releases', { config: { access: { permission: 'race.manage' } } }, async (req, reply) => {
    const b = parse(raceReleaseBody, req.body);
    const id = await asActor(req, async (tx, actor) => {
      if (b.competitionId) {
        const [c] = await tx<{ status: string }[]>`SELECT status FROM competitions WHERE id = ${b.competitionId}`;
        if (!c) throw notFound('Tävlingen finns inte.');
        if (c.status === 'avslutad') throw new HttpError(409, 'avslutad', 'Tävlingen är avslutad.');
      }
      const [loc] = await tx<LocationRow[]>`
        SELECT id, name_enc, maps_url_enc, address_enc, updated_at, archived_at FROM race_locations WHERE id = ${b.locationId} FOR SHARE`;
      if (!loc) throw notFound('Platsen finns inte.');
      if (loc.archivedAt) throw new HttpError(409, 'arkiverad', 'Platsen är arkiverad. Återställ den först.');
      const driversOnly = b.driversOnly === true;
      const delay = driversOnly ? 0 : b.delayMinutes;
      const [r] = await tx<{ id: string }[]>`
        INSERT INTO race_releases (location_id, name_enc, maps_url_enc, address_enc, created_by, public_at, competition_id, drivers_only)
        VALUES (${loc.id}, ${loc.nameEnc}, ${loc.mapsUrlEnc}, ${loc.addressEnc}, ${actor}, now() + make_interval(mins => ${delay}), ${b.competitionId ?? null}, ${driversOnly})
        RETURNING id`;
      // Bara vilken plats och fördröjningen loggas, aldrig adressen.
      await audit(tx, { actorId: actor, action: 'race.slappt', targetType: 'race_plats', targetId: loc.id, after: { utskick: r!.id, ...(driversOnly ? { baraForare: true } : { fordrojningMinuter: delay }), ...(b.competitionId ? { tavling: b.competitionId } : {}) }, ip: req.ipSealed });
      return r!.id;
    });
    await changedAll();
    await pushInsiders(id, b.competitionId ?? null);
    if (b.delayMinutes === 0 || b.driversOnly) await notifyDue();
    return reply.status(201).send({ id });
  });

  app.post<{ Params: { id: string } }>('/releases/:id/release-now', { config: { access: { permission: 'race.manage' } } }, async (req) => {
    const id = uuidParam(req.params.id);
    await asActor(req, async (tx, actor) => {
      const [cur] = await tx<{ driversOnly: boolean }[]>`SELECT drivers_only FROM race_releases WHERE id = ${id}`;
      if (!cur) throw notFound('Utskicket finns inte.');
      if (cur.driversOnly) throw new HttpError(409, 'bara_forare', 'Platsen släpptes för bara förare. Publiken får den aldrig.');
      const r = await tx<{ locationId: string }[]>`
        UPDATE race_releases SET public_at = least(public_at, now()) WHERE id = ${id} RETURNING location_id`;
      if (!r.length) throw notFound('Utskicket finns inte.');
      await audit(tx, { actorId: actor, action: 'race.slappt_till_publik', targetType: 'race_plats', targetId: r[0]!.locationId, after: { utskick: id }, ip: req.ipSealed });
    });
    await notifyDue();
    return { ok: true };
  });

  // ─────────── Det som visas i Förarlista, Kvällslista, Säsongslista och tävlingarnas kanaler ───────────
  // Bara den senaste platsen gäller: en ny plats ersätter den förra.
  // Förarna (och administratörer) ser den senaste direkt. Publiken ser den när den släpps till dem;
  // fram till dess ser de bara att en ny plats är på väg och när den kommer – inte den gamla platsen,
  // som inte längre gäller.
  type Scope = { list: InfoList } | { competition: string };
  const latestSelect = (scope: Scope) => sql<ReleaseRow[]>`
    SELECT r.id, r.name_enc, r.maps_url_enc, r.address_enc, r.created_at, r.public_at, r.competition_id, r.drivers_only, p.display_name AS author
    FROM race_releases r JOIN user_profiles p ON p.user_id = r.created_by
    WHERE r.created_at > now() - make_interval(hours => ${VISIBLE_HOURS})
      AND ${'competition' in scope ? sql`r.competition_id = ${scope.competition}`
        : scope.list === 'forare' ? sql`r.competition_id IS NULL`
        // Publiken ser aldrig ett utskick för bara förare, inte ens att det finns.
        : sql`NOT r.drivers_only AND (r.competition_id IS NULL OR EXISTS (
            SELECT 1 FROM competitions t WHERE t.id = r.competition_id AND t.status <> 'avslutad' AND t.info_to_public))`}
    ORDER BY r.created_at DESC LIMIT 1`;

  /** Kan personen läsa kanalen, och får hen platsen direkt (förare) eller först när publiken får den? */
  async function access(userId: string, staff: boolean, scope: Scope): Promise<'insider' | 'publik' | null> {
    if ('list' in scope) {
      const [ch] = await sql<{ canRead: boolean }[]>`
        SELECT a.can_read FROM user_channel_access(${userId}) a JOIN channels c ON c.id = a.channel_id WHERE c.info_list = ${scope.list}`;
      if (!ch?.canRead) return null;
      return scope.list === 'forare' || staff ? 'insider' : 'publik';
    }
    const [r] = await sql<{ canRead: boolean; paid: boolean }[]>`
      SELECT a.can_read,
             EXISTS (SELECT 1 FROM competition_entries e WHERE e.competition_id = c.competition_id AND e.user_id = ${userId} AND e.status = 'betald') AS paid
      FROM user_channel_access(${userId}) a JOIN channels c ON c.id = a.channel_id
      WHERE c.competition_id = ${scope.competition}`;
    if (!r?.canRead) return null;
    return staff || r.paid ? 'insider' : 'publik';
  }

  async function viewFor(userId: string, staff: boolean, scope: Scope) {
    const who = await access(userId, staff, scope);
    if (!who) return null;
    const [latest] = await latestSelect(scope);
    if (!latest) return { current: null, upcoming: null };
    if (who === 'insider') return { current: releaseView(latest, true), upcoming: null };
    if (latest.publicAt.getTime() <= Date.now()) return { current: releaseView(latest, false), upcoming: null };
    return { current: null, upcoming: { publicAt: latest.publicAt } };
  }

  app.get('/releases', { config: { access: 'verified' } }, async (req) => {
    const { session } = requireAuth(req);
    const scope = parse(raceListQuery, req.query) as Scope;
    const v = await viewFor(session.userId, isStaff(req), scope);
    if (!v) throw forbidden('Du har inte tillgång till den här listan.');
    return v;
  });

  /**
   * Läckskyddet. Appen stoppar ett meddelande i en allmän kanal, en grupp eller ett direktmeddelande
   * som nämner en plats.
   *
   * Alla platser i registret skyddas (utom arkiverade), plus de som släppts de senaste 24 timmarna,
   * för alla utom administratörerna. Inte bara den som gäller nu, och inte bara för dem som ser den:
   * annars skulle ett stoppat meddelande avslöja vilken plats som gäller. Appen får bara hashar med ett
   * nytt salt varje gång, aldrig namnen.
   */
  app.get('/guard', { config: { access: 'verified' } }, async (req) => {
    // Administratörerna släpper platserna själva och måste kunna dela dem för hand om något krånglar.
    if (isStaff(req)) return { exempt: true, salt: '', hashes: [] as string[] };
    const rows = await sql<{ nameEnc: Buffer; addressEnc: Buffer; mapsUrlEnc: Buffer }[]>`
      SELECT name_enc, address_enc, maps_url_enc FROM race_locations WHERE archived_at IS NULL
      UNION ALL
      SELECT name_enc, address_enc, maps_url_enc FROM race_releases WHERE created_at > now() - make_interval(hours => ${VISIBLE_HOURS})`;
    const salt = randomBytes(16).toString('base64url');
    const hashes = new Set<string>();
    for (const r of rows) {
      const p = { name: cipher.decrypt(r.nameEnc), address: cipher.decrypt(r.addressEnc), mapsUrl: cipher.decrypt(r.mapsUrlEnc) };
      for (const v of placeVariants(p)) hashes.add(createHash('sha256').update(guardHashInput(salt, v)).digest('hex'));
    }
    // Ordningen avslöjar inget om vilken plats som är vilken.
    return { exempt: false, salt, hashes: [...hashes].sort() };
  });

  /** Ett stoppat läckförsök loggas, utan texten, så att administratörerna ser vem som försökte. */
  app.post('/leak-attempt', { config: { access: 'verified', rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { session } = requireAuth(req);
    const b = parse(leakAttemptBody, req.body);
    await audit(sql, {
      actorId: session.userId, action: 'plats.lackforsok', targetUserId: session.userId,
      targetType: b.channelId ? 'kanal' : null, targetId: b.channelId ?? null, after: { typ: b.kind, var: b.where }, ip: req.ipSealed,
    });
    return { ok: true };
  });

  // Administratörens historik: race hubbens egna utskick, eller en tävlings.
  app.get('/history', { config: { access: { permission: 'race.manage' } } }, async (req) => {
    const q = parse(raceHistoryQuery, req.query);
    const rows = await sql<ReleaseRow[]>`
      SELECT r.id, r.name_enc, r.maps_url_enc, r.address_enc, r.created_at, r.public_at, r.competition_id, r.drivers_only, p.display_name AS author
      FROM race_releases r JOIN user_profiles p ON p.user_id = r.created_by
      WHERE ${q.competition ? sql`r.competition_id = ${q.competition}` : sql`r.competition_id IS NULL`}
      ORDER BY r.created_at DESC LIMIT 30`;
    return { releases: rows.map((r, i) => ({ ...releaseView(r, true), superseded: i > 0 })) };
  });

  // ─────────── Bakgrundsjobb ───────────
  /** Publiken får en liveuppdatering när en fördröjd plats blir synlig. */
  async function notifyDue() {
    const due = await sql<{ id: string; competitionId: string | null }[]>`
      UPDATE race_releases SET notified_at = now() WHERE notified_at IS NULL AND public_at <= now() RETURNING id, competition_id`;
    if (!due.length) return;
    await changedAll();
    for (const r of due) await pushPublic(r.id, r.competitionId);
  }

  // ─────────── Pushnotiser om platser ───────────
  // Notisen säger bara att en ny plats har släppts, aldrig var. Mottagarna är exakt de som får se
  // platsen: förarna (och administratörerna) när den släpps, publiken först när den blir synlig för dem.
  // Förarlistans platser går aldrig till publiken innan dess, och en tävlings platser aldrig till förarna.
  const placeMsg = (url: string, competition: string | null, tag: string) => ({
    kind: 'plats' as const, title: competition ? `Ny plats: ${competition}` : 'Ny plats släppt',
    body: 'Öppna appen för att se platsen.', url, tag,
  });
  async function competitionChannel(competitionId: string) {
    const [c] = await sql<{ id: string; name: string; public: boolean; active: boolean }[]>`
      SELECT c.id, t.name, t.info_to_public AS public, t.status <> 'avslutad' AS active
      FROM channels c JOIN competitions t ON t.id = c.competition_id WHERE c.competition_id = ${competitionId}`;
    return c ?? null;
  }
  /** Administratörerna, och i en tävling de som betalat. De får platsen direkt. */
  async function insiders(competitionId: string | null): Promise<Set<string>> {
    const rows = await sql<{ id: string }[]>`
      SELECT u.id FROM users u WHERE u.status = 'aktiv' AND (user_is_staff(u.id)
        ${competitionId ? sql`OR EXISTS (SELECT 1 FROM competition_entries e WHERE e.competition_id = ${competitionId} AND e.user_id = u.id AND e.status = 'betald')` : sql``})`;
    return new Set(rows.map((r) => r.id));
  }

  async function pushInsiders(releaseId: string, competitionId: string | null) {
    if (!push.enabled) return;
    try {
      if (competitionId) {
        const ch = await competitionChannel(competitionId);
        if (!ch?.active) return;
        const inside = await insiders(competitionId);
        const to = (await push.readers(ch.id)).filter((u) => inside.has(u));
        await push.send(to, 'platser', placeMsg(`/kanal/${ch.id}`, ch.name, `plats-${competitionId}`));
        return;
      }
      const forare = await push.listChannel('forare');
      if (!forare) return;
      // Förarlistans läsare. Administratörerna läser den också.
      await push.send(await push.readers(forare), 'platser', placeMsg(`/kanal/${forare}`, null, 'plats-hub'));
    } catch (err) {
      app.log.error({ err, releaseId }, 'Kunde inte skicka notis om platsen');
    }
  }

  async function pushPublic(releaseId: string, competitionId: string | null) {
    if (!push.enabled) return;
    try {
      // En plats som redan ersatts av en nyare, eller som är för gammal, ger ingen notis.
      const [cur] = await sql<{ ok: boolean }[]>`
        SELECT NOT r.drivers_only AND r.created_at > now() - make_interval(hours => ${VISIBLE_HOURS}) AND NOT EXISTS (
          SELECT 1 FROM race_releases n WHERE n.competition_id IS NOT DISTINCT FROM r.competition_id AND NOT n.drivers_only
            AND n.created_at > r.created_at) AS ok
        FROM race_releases r WHERE r.id = ${releaseId}`;
      if (!cur?.ok) return;
      const inside = await insiders(competitionId);
      const sent = new Set<string>(inside);
      const targets: { channel: string; name: string | null }[] = [];
      if (competitionId) {
        const ch = await competitionChannel(competitionId);
        // Bara om administratören kryssat i publiken, och aldrig efter att tävlingen avslutats.
        if (!ch?.active || !ch.public) return;
        targets.push({ channel: ch.id, name: ch.name });
      }
      for (const list of ['kvall', 'sasong'] as const) {
        const id = await push.listChannel(list);
        if (id) targets.push({ channel: id, name: competitionId ? (targets[0]?.name ?? null) : null });
      }
      // Förarna har redan fått notisen när platsen släpptes.
      if (!competitionId) {
        const forare = await push.listChannel('forare');
        if (forare) for (const u of await push.readers(forare)) sent.add(u);
      }
      for (const t of targets) {
        const to = (await push.readers(t.channel)).filter((u) => !sent.has(u));
        to.forEach((u) => sent.add(u));
        await push.send(to, 'platser', placeMsg(`/kanal/${t.channel}`, t.name, `plats-${competitionId ?? 'hub'}`));
      }
    } catch (err) {
      app.log.error({ err, releaseId }, 'Kunde inte skicka notis om platsen');
    }
  }
  /** Alla hämtar om sin vy med sina egna behörigheter. Händelsen säger inte vilken plats. */
  async function changedAll() {
    for (const l of LISTS) await events.raceChanged(l).catch(() => {});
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
