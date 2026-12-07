import type { Sql, Tx } from '../db';

export interface AuditEntry {
  actorId: string | null;
  action: string;
  targetUserId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Krypterat IP-nät (req.ipSealed). */
  ip?: Buffer | null;
}

/** Skriver till den hashkedjade revisionsloggen. Rolländringar loggas automatiskt av databasen. */
export async function audit(sql: Sql | Tx, e: AuditEntry) {
  await sql`INSERT INTO audit_log (actor_id, action, target_user_id, target_type, target_id, before, after, ip_enc)
    VALUES (${e.actorId}, ${e.action}, ${e.targetUserId ?? null}, ${e.targetType ?? null}, ${e.targetId ?? null},
            ${e.before === undefined ? null : sql.json(e.before as never)}, ${e.after === undefined ? null : sql.json(e.after as never)},
            ${e.ip ?? null})`;
}

export async function securityLog(sql: Sql | Tx, userId: string | null, event: string, ip: Buffer | null, details?: unknown) {
  await sql`INSERT INTO security_log (user_id, event, ip_enc, details)
    VALUES (${userId}, ${event}, ${ip}, ${details === undefined ? null : sql.json(details as never)})`;
}
