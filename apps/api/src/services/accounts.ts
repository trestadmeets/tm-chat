import type { FastifyRequest } from 'fastify';
import type { SessionInfo } from '@tm/shared';
import type { Sql, Tx } from '../db';
import { MFA_REQUIRED_RANK } from './permissions';
import { mfaStatus } from './mfa';
import { requireAuth } from '../plugins/auth';

/**
 * Skapar ett konto. Det ENDA sättet konton skapas på.
 * Resultatet är alltid: rollen BAS (tilldelad av systemet) + status "ej_verifierad".
 * Det finns ingen parameter för roller eller verifiering – medvetet.
 */
export async function createAccount(tx: Tx, a: {
  username: string; displayName: string; email?: string | null; passwordHash: string; mustChangePassword?: boolean;
}) {
  const [user] = await tx<{ id: string }[]>`
    INSERT INTO users (username, email, must_change_password)
    VALUES (${a.username}, ${a.email ?? null}, ${a.mustChangePassword ?? false}) RETURNING id`;
  const id = user!.id;
  await tx`INSERT INTO user_profiles (user_id, display_name) VALUES (${id}, ${a.displayName})`;
  await tx`INSERT INTO credentials (user_id, password_hash) VALUES (${id}, ${a.passwordHash})`;
  await tx`INSERT INTO user_verifications (user_id) VALUES (${id})`;
  await tx`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${id}, id, NULL FROM roles WHERE key = 'bas'`;
  return id;
}

export async function sessionInfo(sql: Sql, req: FastifyRequest): Promise<SessionInfo> {
  const { session, eff } = requireAuth(req);
  const [p] = await sql<{ displayName: string; statusText: string | null; theme: 'mork' | 'ljus' | 'system'; verification: SessionInfo['verification'] }[]>`
    SELECT p.display_name, p.status_text, p.theme, v.status AS verification
    FROM user_profiles p JOIN user_verifications v ON v.user_id = p.user_id WHERE p.user_id = ${session.userId}`;
  const mfa = await mfaStatus(sql, session.userId);
  return {
    user: {
      id: session.userId,
      username: session.username,
      displayName: p!.displayName,
      email: session.email,
      statusText: p!.statusText,
      theme: p!.theme,
      status: session.status,
      mustChangePassword: session.mustChangePassword,
    },
    roles: eff.roles,
    permissions: eff.permissions,
    verification: p!.verification,
    mfa: { enabled: mfa.enabled, requiredForRole: eff.rank >= MFA_REQUIRED_RANK, verifiedThisSession: session.mfaVerified },
    csrfToken: session.csrfToken,
  };
}
