import type { Tx, Sql } from '../db';
import { forbidden, notFound, HttpError } from '../errors';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidParam(v: string) {
  if (!UUID_RE.test(v)) throw notFound('Användaren hittades inte');
  return v;
}

export interface Target { id: string; username: string; status: 'aktiv' | 'inaktiverad' | 'raderad'; verification: string }

/** Låser målanvändaren och kontrollerar att administratören får hantera den. */
export async function lockTarget(tx: Tx, actorId: string, targetId: string): Promise<Target> {
  if (actorId === targetId) throw forbidden('Du kan inte ändra ditt eget konto, dina egna roller eller din egen verifiering.');
  const [t] = await tx<Target[]>`
    SELECT u.id, u.username, u.status, v.status AS verification
    FROM users u JOIN user_verifications v ON v.user_id = u.id WHERE u.id = ${targetId} FOR UPDATE OF u`;
  if (!t) throw notFound('Användaren hittades inte');
  const { ok } = (await tx<{ ok: boolean }[]>`SELECT can_manage(${actorId}, ${targetId}) AS ok`)[0]!;
  if (!ok) throw forbidden('Du kan bara hantera användare med lägre behörighetsnivå än din egen.');
  return t;
}

/** Den sista verksamma superadmin får inte låsas ute. */
export async function assertNotLastSuperadmin(tx: Tx | Sql, targetId: string) {
  const { isSuper, others } = (await tx<{ isSuper: boolean; others: number }[]>`
    SELECT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                   WHERE ur.user_id = ${targetId} AND r.key = 'superadmin' AND ur.revoked_at IS NULL) AS is_super,
           (SELECT count(*)::int FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id
            JOIN user_verifications v ON v.user_id = u.id
            WHERE r.key = 'superadmin' AND ur.revoked_at IS NULL AND u.status = 'aktiv' AND v.status = 'verifierad'
              AND ur.user_id <> ${targetId}) AS others`)[0]!;
  if (isSuper && others === 0) {
    throw new HttpError(409, 'sista_superadmin', 'Det måste alltid finnas minst en aktiv superadmin.');
  }
}

/** Escapar % och _ för ILIKE-sökning. */
export const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
