'use client';
import type { MatrixClient } from 'matrix-js-sdk';

/**
 * Krypterade bilagor enligt Matrix-standarden (AES-256-CTR, v2):
 * filen krypteras i webbläsaren med en ny nyckel per fil, servern lagrar bara chiffertext,
 * och nyckeln skickas i det krypterade meddelandet. Mottagaren kontrollerar SHA-256 innan
 * filen visas.
 *
 * Bilder ritas om innan de skickas, så att metadata (GPS-position, kameramodell, datum)
 * försvinner – annars kan en bild avslöja vem och var man är trots alias.
 */

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
/** Bara dessa visas direkt i chatten. Allt annat (t.ex. SVG och HTML) laddas ner som fil. */
export const INLINE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
const REENCODE: Record<string, string> = { 'image/jpeg': 'image/jpeg', 'image/png': 'image/png', 'image/webp': 'image/webp' };
const MAX_IMAGE_SIDE = 2560;

export interface EncryptedFile {
  v: 'v2'; url: string; iv: string; hashes: { sha256: string };
  key: { kty: 'oct'; key_ops: string[]; alg: 'A256CTR'; k: string; ext: true };
}
export interface AttachmentContent {
  msgtype: 'm.image' | 'm.file';
  body: string;
  filename: string;
  info: { mimetype: string; size: number; w?: number; h?: number };
  file: EncryptedFile;
}

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/=+$/, '');
};
const unb64 = (s: string) => {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(norm + '==='.slice((norm.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

export async function encryptAttachment(plain: ArrayBuffer) {
  const key = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, true, ['encrypt', 'decrypt']);
  // 64 bitar slump + 64 bitars räknare som börjar på noll (enligt standarden).
  const iv = new Uint8Array(16);
  crypto.getRandomValues(iv.subarray(0, 8));
  const data = await crypto.subtle.encrypt({ name: 'AES-CTR', counter: iv, length: 64 }, key, plain);
  const jwk = await crypto.subtle.exportKey('jwk', key);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return {
    data,
    info: {
      v: 'v2' as const, iv: b64(iv), hashes: { sha256: b64(hash) },
      key: { kty: 'oct' as const, key_ops: ['encrypt', 'decrypt'], alg: 'A256CTR' as const, k: jwk.k!, ext: true as const },
    },
  };
}

export async function decryptAttachment(cipher: ArrayBuffer, file: EncryptedFile): Promise<ArrayBuffer> {
  if (file.v !== 'v2' || file.key?.alg !== 'A256CTR' || !file.hashes?.sha256 || !file.iv) throw new Error('Okänt format på bilagan');
  const hash = b64(await crypto.subtle.digest('SHA-256', cipher));
  if (hash !== file.hashes.sha256.replace(/=+$/, '')) throw new Error('Bilagan har ändrats och visas inte');
  const key = await crypto.subtle.importKey('jwk', { kty: 'oct', k: file.key.k, alg: 'A256CTR', ext: true, key_ops: ['decrypt'] }, { name: 'AES-CTR' }, false, ['decrypt']);
  return crypto.subtle.decrypt({ name: 'AES-CTR', counter: unb64(file.iv), length: 64 }, key, cipher);
}

/** Ritar om bilden utan metadata och skalar ner stora bilder. Andra filer skickas som de är. */
export async function prepareFile(file: File): Promise<{ blob: Blob; mimetype: string; w?: number; h?: number; image: boolean }> {
  const target = REENCODE[file.type];
  if (target) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob = await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('Bilden kunde inte läsas'))), target, 0.9));
    return { blob, mimetype: target, w, h, image: true };
  }
  if (file.type === 'image/gif') {
    const bmp = await createImageBitmap(file).catch(() => null);
    const out = { blob: file as Blob, mimetype: 'image/gif', w: bmp?.width, h: bmp?.height, image: true };
    bmp?.close();
    return out;
  }
  return { blob: file, mimetype: file.type || 'application/octet-stream', image: false };
}

/** Filnamn utan sökväg och styrtecken. */
export function safeName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? 'fil';
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().slice(0, 120);
  return clean || 'fil';
}

export async function sendAttachment(client: MatrixClient, roomId: string, file: File, onProgress?: (fraction: number) => void, replyTo?: string | null) {
  const content = await uploadAttachment(client, file, onProgress);
  await client.sendMessage(roomId, { ...content, ...(replyTo ? { 'm.relates_to': { 'm.in_reply_to': { event_id: replyTo } } } : {}) } as never);
}

/**
 * Krypterar och laddar upp en fil en gång. Svaret är meddelandets innehåll, som kan skickas till ett
 * eller flera rum. Nyckeln till filen ligger i meddelandet, som krypteras för varje rum för sig.
 */
export async function uploadAttachment(client: MatrixClient, file: File, onProgress?: (fraction: number) => void): Promise<AttachmentContent & Record<string, unknown>> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('Filen är större än 50 MB.');
  const prepared = await prepareFile(file);
  if (prepared.blob.size > MAX_UPLOAD_BYTES) throw new Error('Filen är större än 50 MB.');
  const { data, info } = await encryptAttachment(await prepared.blob.arrayBuffer());
  // Servern får varken filnamn eller filtyp – bara krypterade byte.
  const upload = await client.uploadContent(new Blob([data], { type: 'application/octet-stream' }), {
    type: 'application/octet-stream', includeFilename: false,
    progressHandler: ({ loaded, total }) => onProgress?.(total ? loaded / total : 0),
  });
  let name = safeName(file.name);
  // En omkodad bild får rätt filändelse.
  if (prepared.image && prepared.mimetype !== file.type) name = name.replace(/\.[^.]*$/, '') + '.' + prepared.mimetype.split('/')[1];
  const content: AttachmentContent & Record<string, unknown> = {
    msgtype: prepared.image ? 'm.image' : 'm.file',
    body: name, filename: name,
    info: { mimetype: prepared.mimetype, size: prepared.blob.size, ...(prepared.w ? { w: prepared.w, h: prepared.h } : {}) },
    file: { ...info, url: upload.content_uri },
  };
  return content;
}

// Dekrypterade filer sparas i minnet medan sidan är öppen (aldrig på disk).
const cache = new Map<string, Promise<Blob>>();

/** Hämtar och dekrypterar en bilaga. Bilder i tillåtna format får sin typ; allt annat blir en anonym fil. */
export function loadAttachment(client: MatrixClient, file: EncryptedFile, mimetype: string): Promise<Blob> {
  const cacheKey = `${file.url}|${file.hashes?.sha256}`;
  let p = cache.get(cacheKey);
  if (!p) {
    p = (async () => {
      const http = client.mxcUrlToHttp(file.url, undefined, undefined, undefined, false, true, true);
      if (!http) throw new Error('Bilagan saknas');
      const res = await fetch(http, { headers: { Authorization: `Bearer ${client.getAccessToken()}` } });
      if (!res.ok) throw new Error('Bilagan kunde inte hämtas');
      const plain = await decryptAttachment(await res.arrayBuffer(), file);
      const type = (INLINE_IMAGE_TYPES as readonly string[]).includes(mimetype) ? mimetype : 'application/octet-stream';
      return new Blob([plain], { type });
    })();
    p.catch(() => cache.delete(cacheKey));
    cache.set(cacheKey, p);
  }
  return p;
}

const urls = new Map<string, Promise<string>>();
/** En adress (blob:) per bilaga, som lever tills chatten stängs. */
export function attachmentUrl(client: MatrixClient, file: EncryptedFile, mimetype: string): Promise<string> {
  const cacheKey = `${file.url}|${file.hashes?.sha256}|${mimetype}`;
  let p = urls.get(cacheKey);
  if (!p) {
    p = loadAttachment(client, file, mimetype).then((blob) => URL.createObjectURL(blob));
    p.catch(() => urls.delete(cacheKey));
    urls.set(cacheKey, p);
  }
  return p;
}

export function clearAttachmentCache() {
  for (const p of urls.values()) void p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
  urls.clear();
  cache.clear();
}

export const formatSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} kB` : `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
