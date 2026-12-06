import type { Redis } from 'ioredis';
import type { Permission, RoleKey } from '@tm/shared';
import type { Sql, Tx } from '../db';

/** verified: aktivt konto som en administratör har verifierat fysiskt. Utan det syns ingenting i appen. */
export interface Effective { permissions: Permission[]; roles: RoleKey[]; rank: number; verified: boolean }

/**
 * Effektiva behörigheter beräknas av databasfunktionen effective_permissions()
 * och cachas i Redis nycklat på users.perm_version. Varje ändring av roller,
 * undantag, verifiering eller kontostatus räknar upp versionen i databasen
 * (trigger), så en återkallad behörighet slutar gälla vid nästa anrop.
 */
export class PermissionService {
  constructor(private sql: Sql, private redis: Redis) {}

  async get(userId: string, permVersion: number): Promise<Effective> {
    const key = `perm2:${userId}:${permVersion}`;
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached) as Effective;
    const eff = await PermissionService.compute(this.sql, userId);
    await this.redis.set(key, JSON.stringify(eff), 'EX', 3600);
    return eff;
  }

  static async compute(sql: Sql | Tx, userId: string): Promise<Effective> {
    const perms = await sql<{ key: Permission }[]>`SELECT key FROM effective_permissions(${userId}) ORDER BY key`;
    const roles = await sql<{ key: RoleKey; rank: number }[]>`SELECT key, rank FROM effective_roles(${userId}) ORDER BY rank`;
    const [v] = await sql<{ ok: boolean }[]>`SELECT user_is_verified(${userId}) AS ok`;
    return {
      verified: v!.ok,
      permissions: perms.map((p) => p.key),
      roles: roles.map((r) => r.key),
      rank: roles.reduce((m, r) => Math.max(m, r.rank), 0),
    };
  }
}

/** MFA är obligatoriskt för konton som har rollen MODERATOR eller högre. */
export const MFA_REQUIRED_RANK = 50;
