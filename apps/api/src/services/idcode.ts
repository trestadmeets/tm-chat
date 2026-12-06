import { createHmac } from 'node:crypto';
import { safeEqual, sha256 } from '../crypto';

/**
 * Personlig QR-kod som en administratör skannar vid fysisk verifiering.
 *
 * Koden identifierar bara kontot – den verifierar ingenting själv och ger ingen behörighet.
 * Administratören ser personens namn och användarnamn, kontrollerar personen på plats och
 * verifierar sedan på vanligt sätt. Koden är signerad (HMAC-SHA256 med en nyckel härledd ur
 * APP_ENCRYPTION_KEY) och gäller i fem minuter, så en gammal skärmbild fungerar inte.
 *
 * Format: TM1.<användar-id>.<utgångstid i sekunder>.<signatur>
 */
export const ID_CODE_TTL_SECONDS = 300;
const PREFIX = 'TM1';

const keyOf = (appKey: string) => sha256(`trestad-id-qr:${appKey}`);
const sign = (appKey: string, payload: string) => createHmac('sha256', keyOf(appKey)).update(payload).digest().subarray(0, 16).toString('base64url');

export function issueIdCode(appKey: string, userId: string, now = Date.now()): { code: string; expiresAt: Date } {
  const exp = Math.floor(now / 1000) + ID_CODE_TTL_SECONDS;
  const payload = `${PREFIX}.${userId}.${exp}`;
  return { code: `${payload}.${sign(appKey, payload)}`, expiresAt: new Date(exp * 1000) };
}

/** Returnerar användar-id om koden är äkta och inte har gått ut, annars null. */
export function readIdCode(appKey: string, code: string, now = Date.now()): string | null {
  const parts = code.trim().split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX) return null;
  const [, userId, expRaw, sig] = parts as [string, string, string, string];
  if (!/^[0-9a-f-]{36}$/.test(userId) || !/^\d{1,12}$/.test(expRaw)) return null;
  if (!safeEqual(sig, sign(appKey, `${PREFIX}.${userId}.${expRaw}`))) return null;
  if (Number(expRaw) * 1000 < now) return null;
  return userId;
}
