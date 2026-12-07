import type { Sql } from '../db';
import type { FieldCipher } from '../crypto';

/**
 * Äldre poster (före migrering 0017) har IP-nätet i klartext. Det här jobbet krypterar dem en gång.
 * Revisions- och säkerhetsloggen går bara att ändra på just det sättet, genom databasfunktionen
 * log_seal_ip; allt annat i posterna är orört och hashkedjan påverkas inte.
 */
export async function sealLegacyIps(sql: Sql, cipher: FieldCipher): Promise<number> {
  let total = 0;
  for (const table of ['audit_log', 'security_log'] as const) {
    for (;;) {
      const rows = await sql<{ id: string; ip: string }[]>`
        SELECT id::text, ip_prefix::text AS ip FROM ${sql(table)} WHERE ip_prefix IS NOT NULL AND ip_enc IS NULL ORDER BY id LIMIT 500`;
      if (!rows.length) break;
      for (const r of rows) await sql`SELECT log_seal_ip(${table}, ${r.id}::bigint, ${cipher.encrypt(r.ip)})`;
      total += rows.length;
    }
  }
  return total;
}

/** Dekrypterar ett IP-nät för visning. Okänt eller trasigt värde blir null. */
export function openIp(cipher: FieldCipher, enc: Buffer | null): string | null {
  if (!enc) return null;
  try { return cipher.decrypt(enc); } catch { return null; }
}
