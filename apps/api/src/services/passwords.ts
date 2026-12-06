import { hash, verify } from '@node-rs/argon2';

// Argon2id enligt OWASP:s rekommendation (19 MiB, 2 iterationer, 1 tråd)
const OPTS = { algorithm: 2 /* Argon2id */, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (pw: string) => hash(pw, OPTS);

// Används när användaren inte finns, så att svarstiden inte avslöjar det.
let dummy: string | null = null;
export async function verifyPassword(stored: string | null, pw: string): Promise<boolean> {
  if (!stored) {
    dummy ??= await hashPassword('dummy-lösenord-för-jämn-tid');
    await verify(dummy, pw).catch(() => false);
    return false;
  }
  return verify(stored, pw).catch(() => false);
}

/** Läsbart engångslösenord för konton som skapas av en administratör. */
export function temporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
  return `${chars.slice(0, 5)}-${chars.slice(5, 10)}-${chars.slice(10, 15)}-${chars.slice(15, 20)}`;
}
