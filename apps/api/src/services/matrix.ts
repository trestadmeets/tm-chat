import { createHmac, randomUUID } from 'node:crypto';
import type { Sql } from '../db';

/**
 * Kopplingen till Synapse (Matrix).
 *
 * Trestad-API:t är den enda som bestämmer vem som är med i vilket rum.
 * Det sker via ett tjänstekonto (Application Service) som:
 *  - skapar ett Matrix-konto när en användare öppnar chatten första gången
 *  - skapar ett krypterat rum per kanal
 *  - bjuder in, lägger till och tar bort medlemmar när roller ändras
 *  - tar bort alla enheter när ett konto inaktiveras eller sessioner återkallas
 *
 * Tjänstekontot kan inte läsa meddelanden: det har inga krypteringsnycklar.
 * Synapse-modulen trestad_rules hindrar alla andra från att skapa rum och bjuda in.
 */

export interface MatrixConfig {
  internalUrl: string;
  serverName: string;
  publicBaseUrl: string;
  botLocalpart: string;
  jwtSecret: string;
  asToken: string;
}

/** Behörighetsnivåer i kanalrummen. */
export const LEVEL = { read: 0, write: 10, moderate: 50, bot: 100 } as const;
type Level = (typeof LEVEL)[keyof typeof LEVEL];

export class MatrixError extends Error {
  constructor(public status: number, public errcode: string | undefined, message: string) {
    super(message);
  }
}

interface Log { warn: (o: unknown, msg?: string) => void; error: (o: unknown, msg?: string) => void }

interface PowerLevels { users?: Record<string, number>; users_default?: number; [k: string]: unknown }

export class MatrixService {
  readonly botUserId: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private cfg: MatrixConfig, private sql: Sql, private log: Log = console) {
    this.botUserId = `@${cfg.botLocalpart}:${cfg.serverName}`;
  }

  get publicBaseUrl() { return this.cfg.publicBaseUrl; }

  localpartFor(userId: string) { return `tm-${userId}`; }
  mxidFor(userId: string) { return `@${this.localpartFor(userId)}:${this.cfg.serverName}`; }

  private async req<T = Record<string, unknown>>(method: string, path: string, body?: unknown, actAs?: string): Promise<T> {
    const url = new URL(`/_matrix/client/v3${path}`, this.cfg.internalUrl);
    if (actAs) url.searchParams.set('user_id', actAs);
    const res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${this.cfg.asToken}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) throw new MatrixError(res.status, json.errcode as string | undefined, (json.error as string) ?? res.statusText);
    return json as T;
  }

  /** Alla ändringar av medlemskap körs en i taget, så att behörighetsnivåer inte skrivs över av varandra. */
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Skapar Matrix-kontot första gången. Id:t bygger på Trestads användar-id och ändras aldrig. */
  async ensureUser(userId: string): Promise<string> {
    const [row] = await this.sql<{ matrixUserId: string | null }[]>`SELECT matrix_user_id FROM users WHERE id = ${userId}`;
    if (!row) throw new Error('Användaren finns inte');
    if (row.matrixUserId) return row.matrixUserId;
    try {
      await this.req('POST', '/register', { type: 'm.login.application_service', username: this.localpartFor(userId), inhibit_login: true });
    } catch (e) {
      if (!(e instanceof MatrixError && e.errcode === 'M_USER_IN_USE')) throw e;
    }
    const mxid = this.mxidFor(userId);
    await this.sql`UPDATE users SET matrix_user_id = ${mxid} WHERE id = ${userId} AND matrix_user_id IS NULL`;
    return mxid;
  }

  /** Kortlivad engångsbiljett som webbläsaren byter mot en egen Matrix-inloggning. API:t ser aldrig användarens Matrix-token. */
  loginToken(userId: string): string {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'HS256', typ: 'JWT' });
    const body = b64({ sub: this.localpartFor(userId), iss: 'trestad-api', aud: 'trestad-matrix', iat: now, nbf: now - 5, exp: now + 60, jti: randomUUID() });
    const sig = createHmac('sha256', this.cfg.jwtSecret).update(`${head}.${body}`).digest('base64url');
    return `${head}.${body}.${sig}`;
  }

  private roomBody(kind: string, name: string, topic: string | null) {
    const isDm = kind === 'dm';
    return {
      preset: 'private_chat',
      visibility: 'private',
      // Ett DM har inget namn i Matrix; klienten visar den andra personens namn från Trestad.
      name: isDm ? undefined : name,
      topic: isDm ? undefined : topic ?? undefined,
      is_direct: isDm || undefined,
      initial_state: [
        // Nya medlemmar ser inte meddelanden från tiden innan de gick med.
        { type: 'm.room.history_visibility', state_key: '', content: { history_visibility: 'joined' } },
        { type: 'm.room.guest_access', state_key: '', content: { guest_access: 'forbidden' } },
        { type: 'm.room.join_rules', state_key: '', content: { join_rule: 'invite' } },
        { type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2', rotation_period_ms: 604_800_000, rotation_period_msgs: 500 } },
      ],
      power_level_content_override: {
        users: { [this.botUserId]: LEVEL.bot },
        users_default: LEVEL.read,
        events_default: LEVEL.write,
        state_default: LEVEL.bot,
        invite: LEVEL.bot,
        kick: LEVEL.bot,
        ban: LEVEL.bot,
        redact: LEVEL.moderate,
        notifications: { room: LEVEL.moderate },
        events: {
          'm.room.name': LEVEL.bot,
          'm.room.topic': LEVEL.bot,
          'm.room.avatar': LEVEL.bot,
          'm.room.power_levels': LEVEL.bot,
          'm.room.history_visibility': LEVEL.bot,
          'm.room.encryption': LEVEL.bot,
          'm.room.pinned_events': LEVEL.moderate,
          'm.room.redaction': LEVEL.write,
          'm.reaction': LEVEL.write,
        },
      },
    };
  }

  /** Skapar kanalens eller samtalets krypterade rum om det inte finns. Låset hindrar att två rum skapas samtidigt. */
  async ensureChannelRoom(channelId: string): Promise<string> {
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`matrix-room:${channelId}`}))`;
      const [ch] = await tx<{ kind: string; name: string; description: string | null; matrixRoomId: string | null }[]>`
        SELECT kind, name, description, matrix_room_id FROM channels WHERE id = ${channelId}`;
      if (!ch) throw new Error('Kanalen finns inte');
      if (ch.matrixRoomId) return ch.matrixRoomId;
      const { room_id } = await this.req<{ room_id: string }>('POST', '/createRoom', this.roomBody(ch.kind, ch.name, ch.description));
      await tx`UPDATE channels SET matrix_room_id = ${room_id} WHERE id = ${channelId}`;
      return room_id;
    }) as Promise<string>;
  }

  /** Håller rummets namn och beskrivning i takt med kanalen. */
  async syncRoomDetails(roomId: string, name: string, topic: string | null) {
    const get = async (type: string) => this.req<Record<string, string>>('GET', `/rooms/${enc(roomId)}/state/${type}/`).catch(() => ({} as Record<string, string>));
    if ((await get('m.room.name')).name !== name) await this.req('PUT', `/rooms/${enc(roomId)}/state/m.room.name/`, { name });
    if (((await get('m.room.topic')).topic ?? null) !== (topic ?? null)) await this.req('PUT', `/rooms/${enc(roomId)}/state/m.room.topic/`, { topic: topic ?? '' });
  }

  private async desiredLevels(userId: string): Promise<Map<string, Level>> {
    const rows = await this.sql<{ matrixRoomId: string; canWrite: boolean; canModerate: boolean }[]>`
      SELECT c.matrix_room_id, a.can_write, a.can_moderate
      FROM user_channel_access(${userId}) a JOIN channels c ON c.id = a.channel_id
      WHERE a.can_read AND c.matrix_room_id IS NOT NULL
      UNION ALL
      -- Direktmeddelanden och grupper: alla medlemmar skriver; gruppens ägare kan även ta bort andras meddelanden.
      SELECT c.matrix_room_id, true, m.is_owner AND c.kind IN ('privat_grupp', 'offentlig_grupp')
      FROM user_conversations(${userId}) m JOIN channels c ON c.id = m.channel_id
      WHERE c.matrix_room_id IS NOT NULL`;
    return new Map(rows.map((r) => [r.matrixRoomId, r.canModerate ? LEVEL.moderate : r.canWrite ? LEVEL.write : LEVEL.read]));
  }

  private async setLevel(roomId: string, mxid: string, level: Level) {
    const pl = await this.req<PowerLevels>('GET', `/rooms/${enc(roomId)}/state/m.room.power_levels/`);
    const users = { ...(pl.users ?? {}) };
    const current = users[mxid] ?? pl.users_default ?? 0;
    if (current === level && (level !== LEVEL.read || !(mxid in users))) return;
    if (level === LEVEL.read) delete users[mxid];
    else users[mxid] = level;
    await this.req('PUT', `/rooms/${enc(roomId)}/state/m.room.power_levels/`, { ...pl, users });
  }

  private async joinedRooms(mxid: string): Promise<Set<string>> {
    const r = await this.req<{ joined_rooms: string[] }>('GET', '/joined_rooms', undefined, mxid);
    return new Set(r.joined_rooms);
  }

  /** Gör en användares rumsmedlemskap lika med det behörigheterna säger. */
  reconcileUser(userId: string): Promise<void> {
    return this.serialize(() => this.reconcileUserNow(userId));
  }

  private async reconcileUserNow(userId: string) {
    const [u] = await this.sql<{ verified: boolean; matrixUserId: string | null }[]>`
      SELECT user_is_verified(id) AS verified, matrix_user_id FROM users WHERE id = ${userId}`;
    if (!u?.matrixUserId) return; // Har aldrig öppnat chatten – inget att synka.
    const mxid = u.matrixUserId;
    // Inaktiverat konto eller återkallad verifiering: ut ur alla rum och alla enheter loggas ut.
    if (!u.verified) {
      await this.removeEverywhereNow(mxid);
      return;
    }
    const desired = await this.desiredLevels(userId);
    const managed = await this.sql<{ matrixRoomId: string }[]>`SELECT matrix_room_id FROM channels WHERE matrix_room_id IS NOT NULL`;
    const joined = await this.joinedRooms(mxid);
    for (const { matrixRoomId: room } of managed) {
      const want = desired.get(room);
      try {
        if (want !== undefined) {
          // Nivån sätts före inbjudan, så att ingen hinner skriva i en kanal hen bara får läsa.
          await this.setLevel(room, mxid, want);
          if (!joined.has(room)) {
            await this.req('POST', `/rooms/${enc(room)}/invite`, { user_id: mxid }).catch((e) => {
              if (!(e instanceof MatrixError && e.status === 403)) throw e; // redan inbjuden
            });
            await this.req('POST', `/join/${enc(room)}`, {}, mxid);
          }
        } else if (joined.has(room)) {
          await this.req('POST', `/rooms/${enc(room)}/kick`, { user_id: mxid, reason: 'Behörigheten har ändrats' });
          await this.setLevel(room, mxid, LEVEL.read);
        }
      } catch (e) {
        this.log.error({ err: e, room, userId }, 'Kunde inte synka rumsmedlemskap');
        throw e;
      }
    }
  }

  /** Tar bort alla enheter. Används när sessioner återkallas: alla inloggningar i chatten upphör direkt. */
  logoutDevices(userId: string): Promise<void> {
    return this.serialize(async () => {
      const [u] = await this.sql<{ matrixUserId: string | null }[]>`SELECT matrix_user_id FROM users WHERE id = ${userId}`;
      if (u?.matrixUserId) await this.deleteDevicesNow(u.matrixUserId);
    });
  }

  private async deleteDevicesNow(mxid: string) {
    const { devices } = await this.req<{ devices: { device_id: string }[] }>('GET', '/devices', undefined, mxid);
    if (devices.length) await this.req('POST', '/delete_devices', { devices: devices.map((d) => d.device_id) }, mxid);
  }

  /**
   * Ny krypteringsidentitet för en användare som tappat återställningsnyckeln och alla enheter.
   * Bara publika nycklar skickas. Kräver tjänstekontot eftersom chatten saknar lösenord;
   * lösenordet kontrolleras i stället av Trestad-API:t innan detta anropas.
   */
  async uploadSigningKeys(mxid: string, keys: unknown) {
    await this.req('POST', '/keys/device_signing/upload', keys, mxid);
  }

  async listDevices(mxid: string) {
    const { devices } = await this.req<{ devices: { device_id: string; display_name?: string; last_seen_ts?: number }[] }>('GET', '/devices', undefined, mxid);
    return devices;
  }

  async deleteDevices(mxid: string, deviceIds: string[]) {
    await this.req('POST', '/delete_devices', { devices: deviceIds }, mxid);
  }

  /** Inaktiverat eller raderat konto: lämnar alla rum (även DM och grupper) och loggar ut alla enheter. */
  private async removeEverywhereNow(mxid: string) {
    for (const room of await this.joinedRooms(mxid)) {
      await this.req('POST', `/rooms/${enc(room)}/leave`, {}, mxid).catch((e) => this.log.warn({ err: e, room }, 'Kunde inte lämna rum'));
    }
    await this.deleteDevicesNow(mxid);
  }

  /** Full avstämning: rum för alla kanaler och medlemskap för alla som har ett Matrix-konto. */
  async reconcileAll() {
    const channels = await this.sql<{ id: string; kind: string; name: string; description: string | null; matrixRoomId: string | null }[]>`
      SELECT id, kind, name, description, matrix_room_id FROM channels WHERE NOT is_archived ORDER BY sort_order`;
    for (const ch of channels) {
      try {
        const room = ch.matrixRoomId ?? (await this.ensureChannelRoom(ch.id));
        if (ch.kind !== 'dm') await this.syncRoomDetails(room, ch.name, ch.description);
      } catch (e) {
        this.log.error({ err: e, channelId: ch.id }, 'Kunde inte skapa eller uppdatera rum');
      }
    }
    const users = await this.sql<{ id: string }[]>`SELECT id FROM users WHERE matrix_user_id IS NOT NULL`;
    for (const u of users) {
      await this.reconcileUser(u.id).catch((e) => this.log.error({ err: e, userId: u.id }, 'Avstämning misslyckades'));
    }
  }
}

const enc = encodeURIComponent;

export function matrixConfigFrom(c: {
  MATRIX_INTERNAL_URL?: string; MATRIX_SERVER_NAME?: string; MATRIX_PUBLIC_BASEURL?: string;
  MATRIX_BOT_LOCALPART: string; MATRIX_JWT_SECRET?: string; MATRIX_AS_TOKEN?: string;
}): MatrixConfig | null {
  if (!c.MATRIX_INTERNAL_URL || !c.MATRIX_SERVER_NAME || !c.MATRIX_PUBLIC_BASEURL || !c.MATRIX_JWT_SECRET || !c.MATRIX_AS_TOKEN) return null;
  return {
    internalUrl: c.MATRIX_INTERNAL_URL,
    serverName: c.MATRIX_SERVER_NAME,
    publicBaseUrl: c.MATRIX_PUBLIC_BASEURL,
    botLocalpart: c.MATRIX_BOT_LOCALPART,
    jwtSecret: c.MATRIX_JWT_SECRET,
    asToken: c.MATRIX_AS_TOKEN,
  };
}
