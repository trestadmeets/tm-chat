import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Kryptografiskt slumpmässig token i base64url. */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest();

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Fältkryptering i vila (AES-256-GCM). Format: version(1) | iv(12) | tag(16) | chiffertext.
 * Används för TOTP-hemligheter och senare känsliga förarfält.
 */
export class FieldCipher {
  private readonly key: Buffer;
  constructor(base64Key: string) {
    this.key = Buffer.from(base64Key, 'base64');
    if (this.key.length !== 32) throw new Error('Krypteringsnyckeln måste vara 32 byte');
  }
  encrypt(plain: string): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), ct]);
  }
  decrypt(blob: Buffer): string {
    if (blob[0] !== 1) throw new Error('Okänd krypteringsversion');
    const d = createDecipheriv('aes-256-gcm', this.key, blob.subarray(1, 13));
    d.setAuthTag(blob.subarray(13, 29));
    return Buffer.concat([d.update(blob.subarray(29)), d.final()]).toString('utf8');
  }
}

/** Avidentifierar IP-adress för loggning: /24 för IPv4, /48 för IPv6. */
export function ipPrefix(ip: string | undefined): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.split('.').slice(0, 3).join('.') + '.0/24';
  if (ip.includes(':')) {
    const parts = ip.split('::')[0]!.split(':').filter(Boolean);
    while (parts.length < 3) parts.push('0');
    return parts.slice(0, 3).join(':') + '::/48';
  }
  return null;
}

/**
 * Nyckel för gränsvärden (antal anrop per minut) i Redis. Adressen sparas aldrig i klartext där:
 * den ersätts av en HMAC med en nyckel som härleds ur appens krypteringsnyckel.
 */
export function ipRateKey(secret: string, ip: string | undefined): string {
  return createHmac('sha256', `rate-limit|${secret}`).update(ip ?? '').digest('base64url').slice(0, 22);
}
