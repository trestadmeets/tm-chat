import { Secret, TOTP } from 'otpauth';
import { randomBytes } from 'node:crypto';
import type { Sql, Tx } from '../db';
import type { FieldCipher } from '../crypto';
import { sha256 } from '../crypto';

const ISSUER = 'Trestad Meets';
const totpFor = (secret: string, label: string) =>
  new TOTP({ issuer: ISSUER, label, algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) });

export async function mfaStatus(sql: Sql | Tx, userId: string) {
  const [row] = await sql<{ enabledAt: Date | null }[]>`SELECT enabled_at FROM mfa_totp WHERE user_id = ${userId}`;
  return { enabled: !!row?.enabledAt };
}

export async function beginEnrollment(sql: Sql, cipher: FieldCipher, userId: string, username: string) {
  const secret = new Secret({ size: 20 }).base32;
  await sql`INSERT INTO mfa_totp (user_id, pending_secret_enc) VALUES (${userId}, ${cipher.encrypt(secret)})
    ON CONFLICT (user_id) DO UPDATE SET pending_secret_enc = EXCLUDED.pending_secret_enc`;
  return { secret, uri: totpFor(secret, username).toString() };
}

/** Verifierar kod mot en hemlighet. Samma tidssteg kan inte användas två gånger. */
function check(secret: string, code: string, lastStep: number | null): number | null {
  const totp = totpFor(secret, 'x');
  const delta = totp.validate({ token: code, window: 1 });
  if (delta === null) return null;
  const step = Math.floor(Date.now() / 1000 / 30) + delta;
  if (lastStep !== null && step <= lastStep) return null;
  return step;
}

export async function confirmEnrollment(tx: Tx, cipher: FieldCipher, userId: string, code: string): Promise<string[] | null> {
  const [row] = await tx<{ pendingSecretEnc: Buffer | null }[]>`SELECT pending_secret_enc FROM mfa_totp WHERE user_id = ${userId} FOR UPDATE`;
  if (!row?.pendingSecretEnc) return null;
  const step = check(cipher.decrypt(row.pendingSecretEnc), code, null);
  if (step === null) return null;
  await tx`UPDATE mfa_totp SET secret_enc = pending_secret_enc, pending_secret_enc = NULL, enabled_at = now(), last_used_step = ${step}
    WHERE user_id = ${userId}`;
  await tx`DELETE FROM mfa_recovery_codes WHERE user_id = ${userId}`;
  const codes = Array.from({ length: 10 }, () => {
    const s = randomBytes(8).toString('hex').slice(0, 10);
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
  for (const c of codes) await tx`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (${userId}, ${sha256(c)})`;
  return codes;
}

/** Kontrollerar TOTP-kod eller engångs-återställningskod vid inloggning. */
export async function verifySecondFactor(tx: Tx, cipher: FieldCipher, userId: string, code: string): Promise<'totp' | 'recovery' | null> {
  if (/^\d{6}$/.test(code)) {
    const [row] = await tx<{ secretEnc: Buffer | null; lastUsedStep: number | null }[]>`
      SELECT secret_enc, last_used_step FROM mfa_totp WHERE user_id = ${userId} AND enabled_at IS NOT NULL FOR UPDATE`;
    if (!row?.secretEnc) return null;
    const step = check(cipher.decrypt(row.secretEnc), code, row.lastUsedStep);
    if (step === null) return null;
    await tx`UPDATE mfa_totp SET last_used_step = ${step} WHERE user_id = ${userId}`;
    return 'totp';
  }
  const used = await tx`UPDATE mfa_recovery_codes SET used_at = now()
    WHERE user_id = ${userId} AND used_at IS NULL AND code_hash = ${sha256(code.toLowerCase())} RETURNING id`;
  return used.length ? 'recovery' : null;
}

export async function disableMfa(tx: Tx, userId: string) {
  await tx`DELETE FROM mfa_recovery_codes WHERE user_id = ${userId}`;
  await tx`UPDATE mfa_totp SET secret_enc = NULL, pending_secret_enc = NULL, enabled_at = NULL, last_used_step = NULL WHERE user_id = ${userId}`;
}
