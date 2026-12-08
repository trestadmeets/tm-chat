import { z } from 'zod';
import { ASSIGNABLE_ROLE_KEYS, PERMISSION_KEYS, VERIFICATION_ACTIONS, type VerificationAction } from './permissions';

/**
 * Alla scheman är .strict(): okända fält (t.ex. "roles", "isAdmin") avvisas
 * med 400 i stället för att ignoreras tyst.
 */
export const username = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9_.-]{3,32}$/, 'Användarnamnet får bara innehålla a–z, 0–9, _ . - och vara 3–32 tecken');
export const password = z.string().min(8, 'Lösenordet måste vara minst 8 tecken').max(256);
/**
 * Alias: det enda namn som visas för andra i hela appen (chatt, tävlingar, leaderboards).
 * Kolumnen heter display_name av historiska skäl. Unikt i plattformen (index i databasen).
 */
/**
 * Pingar som bara administratörer kan skicka: @alla och en roll. Mottagarens app godtar dem bara
 * när servern intygar att avsändaren har behörigheten mention.everyone.
 * `roles` är rollerna som pingas (Administratör pingar även superadmin).
 */
export const GROUP_MENTIONS = [
  { key: 'alla', label: 'alla', roles: null },
  { key: 'forare', label: 'Förare', roles: ['forare'] },
  { key: 'kvallslista', label: 'Kvällslista', roles: ['kvallslista'] },
  { key: 'sasongslista', label: 'Säsongslista', roles: ['sasongslista'] },
  { key: 'moderator', label: 'Moderator', roles: ['moderator'] },
  { key: 'administrator', label: 'Administratör', roles: ['administrator', 'superadmin'] },
] as const;
/** Alias som kan förväxlas med en roll eller @alla. */
const RESERVED_ALIASES = new Set(['alla', 'everyone', 'here', 'room', 'admin', 'administrator', 'administratör', 'superadmin', 'moderator', 'mod',
  'förare', 'forare', 'kvällslista', 'kvallslista', 'säsongslista', 'sasongslista', 'bas', 'trestad', 'system', 'crew']);
export const aliasIsReserved = (v: string) => RESERVED_ALIASES.has(v.toLocaleLowerCase('sv').replace(/[\s_.\-]/g, ''));

export const alias = z.string().transform((v) => v.trim().replace(/\s+/g, ' '))
  .pipe(z.string().min(2, 'Aliaset måste ha minst 2 tecken').max(24, 'Aliaset får ha högst 24 tecken')
    .regex(/^[\p{L}\p{N} _.\-]+$/u, 'Aliaset får bara innehålla bokstäver, siffror, mellanslag, punkt, bindestreck och understreck')
    .refine((v) => !aliasIsReserved(v), 'Aliaset är reserverat. Välj ett annat.'));
export const displayName = alias;
/** Aliaset får inte vara samma som användarnamnet (som också syns för andra). */
const flat = (v: string) => v.toLowerCase().replace(/[\s_.\-]/g, '');
export const aliasDiffersFromUsername = (a: string, u: string) => flat(a) !== flat(u);
export const totpCode = z.string().trim().regex(/^\d{6}$/, 'Ange den sexsiffriga koden');
export const recoveryCode = z.string().trim().regex(/^[a-z0-9]{5}-[a-z0-9]{5}$/i);
const note = z.string().trim().max(1000).optional();

export const loginBody = z.object({
  username: z.string().trim().toLowerCase().min(1).max(64),
  password: z.string().min(1).max(256),
  totp: z.union([totpCode, recoveryCode]).optional(),
  /** "Kom ihåg mig": inloggningen gäller i 30 dagar och förlängs när den används. */
  remember: z.boolean().default(false),
}).strict();

export const registerBody = z.object({
  /** Utan inbjudan om öppen registrering är påslagen. */
  invite: z.string().min(20).max(128).optional(),
  username,
  displayName,
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  password,
  remember: z.boolean().default(false),
}).strict().refine((b) => aliasDiffersFromUsername(b.displayName, b.username), {
  path: ['displayName'], message: 'Aliaset får inte vara samma som användarnamnet',
});

export const updateOwnProfileBody = z.object({
  displayName: displayName.optional(),
  statusText: z.string().trim().max(128).nullable().optional(),
  theme: z.enum(['mork', 'ljus', 'system']).optional(),
}).strict();

export const changePasswordBody = z.object({ currentPassword: z.string().min(1).max(256), newPassword: password }).strict();
export const mfaEnableBody = z.object({ code: totpCode }).strict();
export const mfaDisableBody = z.object({ password: z.string().min(1).max(256), code: totpCode }).strict();

export const adminCreateUserBody = z.object({
  username, displayName, email: z.string().trim().toLowerCase().email().max(254).optional(),
}).strict().refine((b) => aliasDiffersFromUsername(b.displayName, b.username), {
  path: ['displayName'], message: 'Aliaset får inte vara samma som användarnamnet',
});
export const adminUpdateUserBody = z.object({
  displayName: displayName.optional(),
  email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
}).strict();
export const reasonBody = z.object({ reason: note }).strict();

const verificationActionKeys = Object.keys(VERIFICATION_ACTIONS) as [VerificationAction, ...VerificationAction[]];
export const verificationBody = z.object({ action: z.enum(verificationActionKeys), note }).strict();
/** QR-koden som en administratör skannar vid fysisk verifiering. */
export const scanIdCodeBody = z.object({ code: z.string().min(10).max(200) }).strict();

export const assignRoleBody = z.object({
  role: z.enum(ASSIGNABLE_ROLE_KEYS as [string, ...string[]]),
  note,
}).strict();

export const overrideBody = z.object({
  permission: z.enum(PERMISSION_KEYS as [string, ...string[]]),
  effect: z.enum(['allow', 'deny']),
}).strict();

export const createInvitationBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  maxUses: z.number().int().min(1).max(100).default(1),
  expiresInHours: z.number().int().min(1).max(24 * 30).default(72),
}).strict();

export const userListQuery = z.object({
  q: z.string().trim().max(64).optional(),
  role: z.string().max(32).optional(),
  status: z.enum(['aktiv', 'inaktiverad', 'raderad']).optional(),
  verification: z.string().max(32).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
}).strict();

export const verificationTabQuery = z.object({
  tab: z.enum(['ej_verifierade', 'verifierade', 'forare', 'kvallslista', 'sasongslista', 'avslagna', 'aterkallade']).default('ej_verifierade'),
  q: z.string().trim().max(64).optional(),
}).strict();

export const auditQuery = z.object({
  q: z.string().trim().max(64).optional(),
  action: z.string().max(64).optional(),
  targetUserId: z.string().uuid().optional(),
  before: z.coerce.number().int().positive().optional(),
}).strict();

// ─────────── Krypterad chatt ───────────
const signingKey = z.object({
  user_id: z.string().max(255),
  usage: z.array(z.string().max(32)).max(4),
  keys: z.record(z.string().max(128), z.string().max(128)),
  signatures: z.record(z.string().max(255), z.record(z.string().max(128), z.string().max(256))).optional(),
}).strict();

/** Ny krypteringsidentitet (bara publika nycklar). Kräver lösenordet. */
export const chatResetIdentityBody = z.object({
  password: z.string().min(1).max(256),
  keys: z.object({ master_key: signingKey, self_signing_key: signingKey, user_signing_key: signingKey }).strict(),
}).strict();

/** Logga ut andra enheter från chatten. Kräver lösenordet. */
export const chatDeleteDevicesBody = z.object({
  password: z.string().min(1).max(256),
  deviceIds: z.array(z.string().min(1).max(255)).min(1).max(100),
}).strict();

// ─────────── Direktmeddelanden och grupper ───────────
const conversationName = z.string().trim().min(1, 'Ange ett namn').max(80);
const conversationDescription = z.string().trim().max(1024).nullable().optional();

export const peopleQuery = z.object({ q: z.string().trim().max(64).optional() }).strict();
export const createDmBody = z.object({ userId: z.uuid() }).strict();
/** Gruppbild: en symbol och en färg. Inga foton – rummets tillstånd är inte krypterat. */
export const GROUP_EMOJIS = ['🚗', '🏎️', '🚙', '🛻', '🏍️', '🔧', '🛠️', '⚙️', '🏁', '🚦', '⛽', '🔥', '⚡', '🌙', '🌃', '🎵', '📸', '🗺️', '🍔', '☕', '🎉', '💬', '⭐', '🛞'] as const;
export const GROUP_COLORS = ['natrium', 'brom', 'gront', 'bla', 'lila', 'gra'] as const;
export const groupVisibility = z.enum(['privat', 'offentlig']);
export const createGroupBody = z.object({
  name: conversationName,
  description: conversationDescription,
  visibility: groupVisibility.default('privat'),
  memberIds: z.array(z.uuid()).max(49),
}).strict().refine((b) => b.visibility === 'offentlig' || b.memberIds.length >= 1, { message: 'Välj minst en person', path: ['memberIds'] });
export const updateGroupBody = z.object({
  name: conversationName.optional(),
  description: conversationDescription,
  visibility: groupVisibility.optional(),
  avatarEmoji: z.enum(GROUP_EMOJIS).nullable().optional(),
  avatarColor: z.enum(GROUP_COLORS).nullable().optional(),
}).strict();
export const addMembersBody = z.object({ userIds: z.array(z.uuid()).min(1).max(49) }).strict();

// ─────────── Tävlingar ───────────
/** Belopp i hela kronor. Lagras som öre. */
const kronor = z.number().int('Ange hela kronor').min(1, 'Buy-in måste vara minst 1 kr').max(1_000_000);
/** Serviceavgift i procent med högst två decimaler, 0–50 %. */
const feePercent = z.number().min(0).max(50, 'Högst 50 %').refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Högst två decimaler');
const competitionName = z.string().trim().min(2, 'Ange ett namn').max(80);
const competitionDescription = z.string().trim().max(2000).nullable().optional();

export const competitionFormat = z.enum(['utslag', 'lottning']);
export const createCompetitionBody = z.object({
  name: competitionName,
  format: competitionFormat.default('utslag'),
  description: competitionDescription,
  buyIn: kronor,
  serviceFeePercent: feePercent,
  maxEntries: z.number().int().min(1).max(10000).nullable().optional(),
  /** Tävlingens info går även till publiken (Kvällslista och Säsongslista). Aldrig till förarna. */
  infoToPublic: z.boolean().default(false),
}).strict();
export const updateCompetitionBody = z.object({
  name: competitionName.optional(),
  description: competitionDescription,
  buyIn: kronor.optional(),
  serviceFeePercent: feePercent.optional(),
  maxEntries: z.number().int().min(1).max(10000).nullable().optional(),
  status: z.enum(['oppen', 'stangd', 'avslutad']).optional(),
  format: competitionFormat.optional(),
  infoToPublic: z.boolean().optional(),
}).strict();

/** Registreringsnummer: bokstäver och siffror, mellanslag och bindestreck tas bort. */
export const normalizePlate = (v: string) => v.toUpperCase().replace(/[\s-]/g, '');
export const joinCompetitionBody = z.object({
  carMake: z.string().trim().min(1, 'Ange bilmärke').max(40),
  carModel: z.string().trim().min(1, 'Ange bilmodell').max(40),
  regPlate: z.string().transform(normalizePlate).pipe(z.string().regex(/^[A-ZÅÄÖ0-9]{2,10}$/, 'Ange registreringsnumret med bokstäver och siffror')),
}).strict();

/** Poäng per vunnet heat, i tävlingens och årets leaderboard. */
export const POINTS_PER_WIN = 100;
const score = z.number().finite().min(-1000000).max(1000000).nullable().optional();
export const matchResultBody = z.object({
  /** null tar bort resultatet */
  winner: z.enum(['a', 'b']).nullable(),
  scoreA: score,
  scoreB: score,
}).strict();

export const scanPaymentBody = z.object({ code: z.string().min(10).max(200) }).strict();
export const paymentDecisionBody = z.object({ decision: z.enum(['godkann', 'neka']) }).strict();

// ─────────── Omröstningar ───────────
/** Frågan och alternativen skickas aldrig hit – de finns bara i det krypterade chattmeddelandet. */
export const POLL_MAX_OPTIONS = 10;
export const POLL_DURATIONS = [
  { minutes: 15, label: '15 minuter' },
  { minutes: 60, label: '1 timme' },
  { minutes: 24 * 60, label: '1 dygn' },
  { minutes: 3 * 24 * 60, label: '3 dygn' },
  { minutes: 7 * 24 * 60, label: '1 vecka' },
] as const;
const b64u = (min: number, max: number) => z.string().min(min).max(max).regex(/^[A-Za-z0-9_-]+$/, 'Ogiltigt format');
export const createPollBody = z.object({
  channelId: z.string().uuid(),
  optionCount: z.number().int().min(2).max(POLL_MAX_OPTIONS),
  durationMinutes: z.number().int().min(5).max(31 * 24 * 60),
}).strict();
export const pollTokenBody = z.object({ blinded: b64u(200, 700) }).strict();
export const pollBallotBody = z.object({
  token: b64u(40, 50),
  signature: b64u(200, 700),
  iv: b64u(10, 30),
  ciphertext: b64u(16, 400),
}).strict();

// ─────────── Listor (Fas 4) ───────────
export const EVENING_STATUS = { planerad: 'Planerad', bekraftad: 'Bekräftad', genomford: 'Genomförd', installd: 'Inställd' } as const;
export const EVENING_PART = { forare: 'Förare', deltagare: 'Deltagare' } as const;
export const EVENING_PARTICIPANT_STATUS = { anmald_av_admin: 'Anmäld', bekraftad: 'Bekräftad', reserv: 'Reserv', franvarande: 'Frånvarande' } as const;
export const SEASON_STATUS = { kommande: 'Kommande', aktiv: 'Aktiv', avslutad: 'Avslutad' } as const;
export const SEASON_PARTICIPANT_STATUS = { aktiv: 'Aktiv', inaktiv: 'Inaktiv' } as const;

const keys = <T extends Record<string, string>>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ange datum som ÅÅÅÅ-MM-DD')
  .refine((v) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v); }, 'Datumet finns inte');
/** Valfri text: saknas → ändras inte (undefined), tom → tas bort (null). */
const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v || null));

export const listPeopleQuery = z.object({ q: z.string().trim().max(64).optional(), role: z.enum(['forare']).optional() }).strict();

export const eveningQuery = z.object({
  from: isoDate.optional(), to: isoDate.optional(), status: z.enum(keys(EVENING_STATUS)).optional(),
}).strict();
export const createEveningBody = z.object({
  date: isoDate,
  title: z.string().trim().min(1, 'Ange en titel').max(100),
  description: optText(2000),
  internalNote: optText(2000),
}).strict();
export const updateEveningBody = z.object({
  date: isoDate.optional(),
  title: z.string().trim().min(1, 'Ange en titel').max(100).optional(),
  description: optText(2000),
  internalNote: optText(2000),
  status: z.enum(keys(EVENING_STATUS)).optional(),
}).strict();
export const addEveningParticipantBody = z.object({
  userId: z.uuid(),
  part: z.enum(keys(EVENING_PART)),
  status: z.enum(keys(EVENING_PARTICIPANT_STATUS)).default('anmald_av_admin'),
  note: optText(300),
}).strict();
export const updateEveningParticipantBody = z.object({
  part: z.enum(keys(EVENING_PART)).optional(),
  status: z.enum(keys(EVENING_PARTICIPANT_STATUS)).optional(),
  note: optText(300),
}).strict();

export const seasonQuery = z.object({ q: z.string().trim().max(64).optional(), status: z.enum(keys(SEASON_STATUS)).optional() }).strict();
export const createSeasonBody = z.object({
  name: z.string().trim().min(1, 'Ange ett namn').max(80),
  description: optText(2000),
  startsOn: isoDate,
  endsOn: isoDate,
}).strict().refine((b) => b.endsOn >= b.startsOn, { message: 'Slutdatum kan inte vara före startdatum', path: ['endsOn'] });
export const updateSeasonBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: optText(2000),
  startsOn: isoDate.optional(),
  endsOn: isoDate.optional(),
  status: z.enum(keys(SEASON_STATUS)).optional(),
}).strict();
export const addSeasonParticipantBody = z.object({
  userId: z.uuid(), status: z.enum(keys(SEASON_PARTICIPANT_STATUS)).default('aktiv'), note: optText(300),
}).strict();
export const updateSeasonParticipantBody = z.object({
  status: z.enum(keys(SEASON_PARTICIPANT_STATUS)).optional(), note: optText(300),
}).strict();

// ─────────── Race hub ───────────
/** Bara riktiga Google Maps-länkar, över https. Inga andra adresser kan smygas in som "karta". */
const MAPS_HOSTS = ['www.google.com', 'google.com', 'maps.google.com', 'www.google.se', 'google.se', 'maps.google.se', 'maps.app.goo.gl', 'goo.gl'];
export function isGoogleMapsUrl(v: string): boolean {
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  if (!MAPS_HOSTS.includes(host)) return false;
  if (host === 'maps.app.goo.gl' || host.startsWith('maps.google.')) return true;
  return u.pathname === '/maps' || u.pathname.startsWith('/maps/');
}
const mapsUrl = z.string().trim().max(2000).refine(isGoogleMapsUrl, 'Klistra in en Google Maps-länk (https://maps.app.goo.gl/… eller https://www.google.com/maps/…)');

export const raceLocationBody = z.object({
  name: z.string().trim().min(1, 'Skriv ett namn').max(60),
  mapsUrl,
  address: z.string().trim().min(1, 'Skriv adressen').max(300),
}).strict();

/** Fördröjningar för publiken i minuter. 0 = samtidigt som förarna. */
export const RACE_DELAY_MAX = 240;
export const raceReleaseBody = z.object({
  locationId: z.string().uuid(),
  delayMinutes: z.number().int().min(0).max(RACE_DELAY_MAX, `Högst ${RACE_DELAY_MAX} minuter`),
  /** Utskick från en tävling: visas bara i tävlingens infokanal. */
  competitionId: z.string().uuid().optional(),
  /** Bara Förarlista. Publiken får aldrig se platsen. Inte från en tävling. */
  driversOnly: z.boolean().optional(),
}).strict().refine((b) => !(b.driversOnly && b.competitionId), { message: 'En tävlings plats kan inte släppas för bara förare', path: ['driversOnly'] });
export const raceListQuery = z.union([
  z.object({ list: z.enum(['forare', 'kvall', 'sasong']) }).strict(),
  z.object({ competition: z.string().uuid() }).strict(),
]);
export const raceHistoryQuery = z.object({ competition: z.string().uuid().optional() }).strict();
/** Ett stoppat läckförsök. Bara vad för slags platsuppgift och var – aldrig texten. */
export const leakAttemptBody = z.object({
  kind: z.enum(['kartlank', 'koordinater', 'plats']),
  where: z.enum(['kanal', 'grupp', 'dm']),
  channelId: z.string().uuid().optional(),
}).strict();

// ─────────── Wipe ───────────
export const wipeBody = z.object({
  /** Kanalens namn, inskrivet för hand som bekräftelse. */
  confirm: z.string().max(80),
  /** Ny MFA-kod från administratörens app. */
  code: z.string().trim().min(6).max(32),
}).strict();

// ─────────── Pushnotiser ───────────
const b64url = z.string().regex(/^[A-Za-z0-9_-]+=*$/);
export const pushSubscribeBody = z.object({
  endpoint: z.string().url().max(1024),
  keys: z.object({ p256dh: b64url.min(40).max(200), auth: b64url.min(10).max(100) }).strict(),
  /** T.ex. "iPhone" eller "Android". Bara för listan över enheter. */
  device: z.string().trim().max(60).optional(),
}).strict();
export const pushUnsubscribeBody = z.object({ endpoint: z.string().url().max(1024) }).strict();
export const notificationSettingsBody = z.object({
  platser: z.boolean(), polis: z.boolean(), tavling: z.boolean(),
  dm: z.boolean(), grupper: z.boolean(), infokanaler: z.boolean(), kanaler: z.boolean(),
}).partial().strict();
