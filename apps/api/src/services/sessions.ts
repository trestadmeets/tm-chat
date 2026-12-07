import type { Sql, Tx } from '../db';
import { randomToken, sha256 } from '../crypto';

/** "Kom ihåg mig": sessionen förlängs till 30 dagar varje gång den används. */
export const SESSION_TTL_DAYS = 30;
/** Utan "kom ihåg mig": 12 timmar, och kakan försvinner när webbläsaren stängs. */
export const SESSION_SHORT_HOURS = 12;

export interface SessionRow {
  id: string;
  userId: string;
  csrfToken: string;
  mfaVerified: boolean;
  lastUsedAt: Date;
  remember: boolean;
  username: string;
  email: string | null;
  status: 'aktiv' | 'inaktiverad' | 'raderad';
  mustChangePassword: boolean;
  permVersion: number;
}

export async function createSession(sql: Sql | Tx, userId: string, opts: { mfaVerified: boolean; userAgent?: string; ip: Buffer | null; remember: boolean }) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO sessions (user_id, token_hash, csrf_token, mfa_verified, user_agent, ip_enc, remember, expires_at)
    VALUES (${userId}, ${sha256(token)}, ${csrf}, ${opts.mfaVerified}, ${opts.userAgent?.slice(0, 256) ?? null}, ${opts.ip}, ${opts.remember},
            now() + ${opts.remember ? sql`make_interval(days => ${SESSION_TTL_DAYS})` : sql`make_interval(hours => ${SESSION_SHORT_HOURS})`})
    RETURNING id`;
  await sql`UPDATE users SET last_seen_at = now() WHERE id = ${userId}`;
  return { token, id: row!.id };
}

/** Hämtar en giltig session. Utgångna, återkallade och inaktiva sessioner ger null. */
export async function findSession(sql: Sql, token: string): Promise<SessionRow | null> {
  const rows = await sql<SessionRow[]>`
    SELECT s.id, s.user_id, s.csrf_token, s.mfa_verified, s.last_used_at, s.remember,
           u.username, u.email, u.status, u.must_change_password, u.perm_version
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)}
      AND s.revoked_at IS NULL
      AND s.expires_at > now()`;
  return rows[0] ?? null;
}

/** Markerar sessionen som använd. En ihågkommen session förlängs. Svarar true om den förlängdes. */
export async function touchSession(sql: Sql, s: SessionRow): Promise<boolean> {
  if (Date.now() - s.lastUsedAt.getTime() < 5 * 60_000) return false;
  await sql`UPDATE sessions SET last_used_at = now(),
      expires_at = ${s.remember ? sql`now() + make_interval(days => ${SESSION_TTL_DAYS})` : sql`expires_at`}
    WHERE id = ${s.id}`;
  await sql`UPDATE users SET last_seen_at = now() WHERE id = ${s.userId}`;
  return s.remember;
}

/** Kakans inställningar. Med "kom ihåg mig" överlever den att webbläsaren stängs. */
export function sessionCookieOptions(secure: boolean, remember: boolean) {
  return { httpOnly: true, secure, sameSite: 'lax' as const, path: '/', ...(remember ? { maxAge: SESSION_TTL_DAYS * 86400 } : {}) };
}

export async function revokeAllSessions(sql: Sql | Tx, userId: string, exceptId?: string) {
  return sql`UPDATE sessions SET revoked_at = now()
    WHERE user_id = ${userId} AND revoked_at IS NULL ${exceptId ? sql`AND id <> ${exceptId}` : sql``}`;
}
