'use client';
import { POLL_MAX_OPTIONS, b64uToBytes, blindToken, bytesToB64u, tokenHash, unblind, type BlindKey } from '@tm/shared';
import { api, ApiError } from '@/lib/api';

/**
 * Anonyma, krypterade omröstningar.
 *
 * Frågan, alternativen och röstnyckeln skickas som ett krypterat chattmeddelande. Servern får bara
 * veta hur många alternativ det finns. Varje röst krypteras med röstnyckeln innan den skickas, så
 * bara de som kan läsa rummet kan räkna.
 *
 * Rösten skickas utan inloggning med en blindsignerad biljett (se @tm/shared/blind), och efter en
 * slumpad paus, så att servern inte kan koppla rösten till den som just hämtade en biljett.
 */

export const POLL_MSGTYPE = 'se.trestad.poll';
export const POLL_FIELD = 'se.trestad.poll';

export interface PollContent { id: string; question: string; options: string[]; key: string; closesAt: number }

export interface PollInfo {
  id: string; channelId: string; optionCount: number; closesAt: string; closedAt: string | null; open: boolean;
  key: BlindKey; creatorMatrixId: string | null; mine: boolean; ballotCount: number; tokenCount: number; hasToken: boolean;
}
export interface Ballot { tokenHash: string; iv: string; ciphertext: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Läser en omröstning ur ett meddelande. Allt som inte ser rätt ut ignoreras. */
export function parsePoll(c: Record<string, unknown>): PollContent | null {
  if (c.msgtype !== POLL_MSGTYPE) return null;
  const p = c[POLL_FIELD] as Partial<PollContent> | undefined;
  if (!p || typeof p !== 'object') return null;
  if (typeof p.id !== 'string' || !UUID_RE.test(p.id)) return null;
  if (typeof p.question !== 'string' || !p.question.trim() || p.question.length > 300) return null;
  if (!Array.isArray(p.options) || p.options.length < 2 || p.options.length > POLL_MAX_OPTIONS) return null;
  if (!p.options.every((o) => typeof o === 'string' && o.trim() && o.length <= 100)) return null;
  if (typeof p.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(p.key)) return null;
  if (typeof p.closesAt !== 'number') return null;
  return { id: p.id, question: p.question, options: p.options, key: p.key, closesAt: p.closesAt };
}

/** Skapar omröstningen på servern och ger innehållet till chattmeddelandet. */
export async function createPoll(channelId: string, question: string, options: string[], durationMinutes: number) {
  const { poll } = await api<{ poll: PollInfo }>('/polls', { method: 'POST', body: { channelId, optionCount: options.length, durationMinutes } });
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  const content: PollContent = { id: poll.id, question, options, key: bytesToB64u(raw), closesAt: new Date(poll.closesAt).getTime() };
  const body = `Omröstning: ${question}\n${options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`;
  return { msgtype: POLL_MSGTYPE, body, [POLL_FIELD]: content };
}

const aesKey = (k: string, usage: KeyUsage) => crypto.subtle.importKey('raw', b64uToBytes(k) as Uint8Array<ArrayBuffer>, 'AES-GCM', false, [usage]);
const enc = new TextEncoder();

// ─────────── Rösta ───────────
interface Pending { token: string; signature: string; iv: string; ciphertext: string }
const pendingKey = (id: string) => `tm-rost:${id}`;
const loadPending = (id: string): Pending | null => {
  try { return JSON.parse(localStorage.getItem(pendingKey(id)) ?? 'null') as Pending | null; } catch { return null; }
};
export const hasPendingVote = (id: string) => loadPending(id) !== null;

/**
 * 1. Hämtar en blindsignerad röstbiljett (inloggad – servern ser bara att jag har fått en).
 * 2. Krypterar valet med röstnyckeln. Biljettens fingeravtryck är med som AAD, så en röst inte kan flyttas.
 * 3. Sparar den färdiga rösten på enheten, så att den kan skickas även om sidan laddas om.
 * 4. Skickar den efter en slumpad paus, utan cookie.
 */
export async function castVote(poll: PollInfo, content: PollContent, option: number, onStage?: (s: 'biljett' | 'vantar' | 'skickar') => void) {
  let pending = loadPending(poll.id);
  if (!pending) {
    onStage?.('biljett');
    const { token, r, blinded } = await blindToken(poll.id, poll.key);
    const { signature: blindSig } = await api<{ signature: string }>(`/polls/${poll.id}/token`, { method: 'POST', body: { blinded } });
    const signature = await unblind(poll.id, poll.key, token, r, blindSig);
    const hash = await tokenHash(token);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new Uint8Array(16);
    plain[0] = option;
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(hash) }, await aesKey(content.key, 'encrypt'), plain));
    pending = { token: bytesToB64u(token), signature, iv: bytesToB64u(iv), ciphertext: bytesToB64u(ct) };
    localStorage.setItem(pendingKey(poll.id), JSON.stringify(pending));
  }
  await submitPending(poll.id, onStage);
}

export async function submitPending(pollId: string, onStage?: (s: 'vantar' | 'skickar') => void) {
  const pending = loadPending(pollId);
  if (!pending) return;
  onStage?.('vantar');
  await new Promise((r) => setTimeout(r, 1000 + Math.random() * 7000));
  onStage?.('skickar');
  // Utan cookie: rösten går inte att koppla till inloggningen.
  const res = await fetch(`/api/polls/${pollId}/ballots`, {
    method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pending),
  });
  if (res.ok || res.status === 409) {
    localStorage.removeItem(pendingKey(pollId));
    if (res.ok) return;
  }
  const data = await res.json().catch(() => null) as { error?: string; message?: string } | null;
  if (res.status === 409 && data?.error === 'redan_rostat') return;
  throw new ApiError(res.status, data?.error ?? 'okant', data?.message ?? 'Rösten kunde inte skickas. Försök igen.');
}

/** Räknar rösterna lokalt. Röster som inte går att dekryptera räknas som ogiltiga. */
export async function tally(content: PollContent, ballots: Ballot[]) {
  const key = await aesKey(content.key, 'decrypt');
  const counts = content.options.map(() => 0);
  let invalid = 0;
  for (const b of ballots) {
    try {
      const plain = new Uint8Array(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b64uToBytes(b.iv) as Uint8Array<ArrayBuffer>, additionalData: enc.encode(b.tokenHash) },
        key, b64uToBytes(b.ciphertext) as Uint8Array<ArrayBuffer>,
      ));
      const o = plain[0]!;
      if (plain.length !== 16 || o >= counts.length) invalid++;
      else counts[o]!++;
    } catch { invalid++; }
  }
  return { counts, invalid, total: ballots.length - invalid };
}
