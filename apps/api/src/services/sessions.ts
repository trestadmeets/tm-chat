import type { Sql, Tx } from '../db';
import { randomToken, sha256 } from '../crypto';

export const SESSION_TTL_DAYS = 30;
export const SESSION_IDLE_DAYS = 7;

export interface SessionRow {
  id: string;
  userId: string;
  csrfToken: string;
  mfaVerified: boolean;
  lastUsedAt: Date;
  username: string;
  email: string | null;
  status: 'aktiv' | 'inaktiverad' | 'raderad';
  mustChangePassword: boolean;
  permVersion: number;
}

export async function createSession(sql: Sql | Tx, userId: string, opts: { mfaVerified: boolean; userAgent?: string; ip: string | null }) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO sessions (user_id, token_hash, csrf_token, mfa_verified, user_agent, ip_prefix, expires_at)
    VALUES (${userId}, ${sha256(token)}, ${csrf}, ${opts.mfaVerified}, ${opts.userAgent?.slice(0, 256) ?? null}, ${opts.ip},
            now() + make_interval(days => ${SESSION_TTL_DAYS}))
    RETURNING id`;
  await sql`UPDATE users SET last_seen_at = now() WHERE id = ${userId}`;
  return { token, id: row!.id };
}

/** Hämtar en giltig session. Utgångna, återkallade och inaktiva sessioner ger null. */
export async function findSession(sql: Sql, token: string): Promise<SessionRow | null> {
  const rows = await sql<SessionRow[]>`
    SELECT s.id, s.user_id, s.csrf_token, s.mfa_verified, s.last_used_at,
           u.username, u.email, u.status, u.must_change_password, u.perm_version
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)}
      AND s.revoked_at IS NULL
      AND s.expires_at > now()
      AND s.last_used_at > now() - make_interval(days => ${SESSION_IDLE_DAYS})`;
  return rows[0] ?? null;
}

export async function touchSession(sql: Sql, s: SessionRow) {
  if (Date.now() - s.lastUsedAt.getTime() < 5 * 60_000) return;
  await sql`UPDATE sessions SET last_used_at = now() WHERE id = ${s.id}`;
  await sql`UPDATE users SET last_seen_at = now() WHERE id = ${s.userId}`;
}

export async function revokeAllSessions(sql: Sql | Tx, userId: string, exceptId?: string) {
  return sql`UPDATE sessions SET revoked_at = now()
    WHERE user_id = ${userId} AND revoked_at IS NULL ${exceptId ? sql`AND id <> ${exceptId}` : sql``}`;
}
