/**
 * Blinda signaturer (Chaum, RSA med full-domain hash) för anonyma omröstningar.
 *
 * 1. Väljaren slumpar en röstbiljett och "blindar" den med ett slumptal r: b = H(biljett) · rᵉ mod n.
 * 2. Servern signerar b (en gång per person och omröstning) utan att kunna se biljetten.
 * 3. Väljaren tar bort blindningen: s = s' · r⁻¹ mod n, vilket är en giltig signatur på H(biljett).
 * 4. Rösten skickas utan inloggning tillsammans med biljett och signatur. Servern ser att biljetten
 *    är giltig och oanvänd, men kan inte koppla den till personen som fick den signerad.
 *
 * Fungerar både i webbläsaren och i Node (Web Crypto + BigInt).
 */

const enc = new TextEncoder();

export function b64uToBytes(s: string): Uint8Array {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(norm + '==='.slice((norm.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export function bytesToB64u(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function bytesToBig(b: Uint8Array): bigint {
  let hex = '';
  for (const x of b) hex += x.toString(16).padStart(2, '0');
  return hex ? BigInt('0x' + hex) : 0n;
}
export function bigToBytes(v: bigint, length: number): Uint8Array {
  const hex = v.toString(16).padStart(length * 2, '0');
  if (hex.length > length * 2) throw new Error('Talet är för stort');
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export const b64uToBig = (s: string) => bytesToBig(b64uToBytes(s));
export const bigToB64u = (v: bigint, length: number) => bytesToB64u(bigToBytes(v, length));

export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}
export function modInverse(a: bigint, m: bigint): bigint {
  let [oldR, r] = [((a % m) + m) % m, m];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  if (oldR !== 1n) throw new Error('Inget inverst element');
  return ((oldS % m) + m) % m;
}
function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a;
}

export interface BlindKey { n: string; e: string } // base64url
export const modulusBytes = (n: bigint) => Math.ceil(n.toString(16).length / 2);

async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

/** Full-domain hash: biljetten utökas med SHA-256 till modulens längd. Omröstningens id ingår, så en biljett gäller bara där. */
export async function fdh(pollId: string, token: Uint8Array, n: bigint): Promise<bigint> {
  const len = modulusBytes(n);
  const out = new Uint8Array(Math.ceil(len / 32) * 32);
  for (let i = 0; i * 32 < len; i++) {
    const input = new Uint8Array([...enc.encode(`trestad-rost-v1|${pollId}|`), ...token, (i >> 8) & 0xff, i & 0xff]);
    out.set(await sha256(input), i * 32);
  }
  return bytesToBig(out.subarray(0, len)) % n;
}

function randomBelow(n: bigint): bigint {
  const len = modulusBytes(n) + 16;
  for (;;) {
    const r = bytesToBig(crypto.getRandomValues(new Uint8Array(len))) % n;
    if (r > 1n && gcd(r, n) === 1n) return r;
  }
}

/** Väljaren: ny biljett, blindad för servern att signera. */
export async function blindToken(pollId: string, key: BlindKey) {
  const n = b64uToBig(key.n);
  const e = b64uToBig(key.e);
  const token = crypto.getRandomValues(new Uint8Array(32));
  const m = await fdh(pollId, token, n);
  const r = randomBelow(n);
  const blinded = (m * modPow(r, e, n)) % n;
  return { token, r, blinded: bigToB64u(blinded, modulusBytes(n)) };
}

/** Väljaren: tar bort blindningen och kontrollerar att signaturen stämmer. */
export async function unblind(pollId: string, key: BlindKey, token: Uint8Array, r: bigint, blindSignature: string): Promise<string> {
  const n = b64uToBig(key.n);
  const s = (b64uToBig(blindSignature) * modInverse(r, n)) % n;
  if (!(await verifyToken(pollId, key, token, bigToB64u(s, modulusBytes(n))))) throw new Error('Servern gav en ogiltig signatur');
  return bigToB64u(s, modulusBytes(n));
}

/** Servern (och vem som helst): är signaturen giltig för biljetten? */
export async function verifyToken(pollId: string, key: BlindKey, token: Uint8Array, signature: string): Promise<boolean> {
  const n = b64uToBig(key.n);
  const e = b64uToBig(key.e);
  const s = b64uToBig(signature);
  if (s <= 0n || s >= n) return false;
  return modPow(s, e, n) === (await fdh(pollId, token, n));
}

/** Biljettens fingeravtryck: det enda servern sparar om biljetten. Används också som AAD för rösten. */
export async function tokenHash(token: Uint8Array): Promise<string> {
  return bytesToB64u(await sha256(new Uint8Array(token)));
}
