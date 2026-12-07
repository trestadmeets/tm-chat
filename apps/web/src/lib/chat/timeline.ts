import { EventStatus, type MatrixEvent } from 'matrix-js-sdk';
import type { EncryptedFile } from './attachments';
import { parsePoll, type PollContent } from './polls';

/**
 * Bygger en enkel visningsmodell av rummets händelser:
 * meddelanden med svar, redigeringar och reaktioner, samt korta systemrader
 * när någon går med eller tas bort. Bara vanlig text visas – aldrig HTML från andra.
 */

export interface Attachment {
  kind: 'bild' | 'fil';
  name: string; size: number; mimetype: string; w?: number; h?: number;
  /** null: bilagan skickades okrypterad och visas inte. */
  file: EncryptedFile | null;
}

export interface Reaction { key: string; senders: string[]; myEventId: string | null }

export interface Message {
  kind: 'meddelande';
  id: string;
  sender: string;
  ts: number;
  body: string;
  state: 'ok' | 'dekrypterar' | 'kan_inte_lasas' | 'borttaget';
  edited: boolean;
  replyTo: string | null;
  attachment: Attachment | null;
  /** En omröstning. Innehållet tas alltid från originalet, aldrig från en redigering. */
  poll: PollContent | null;
  reactions: Reaction[];
  sending: boolean;
  failed: boolean;
  event: MatrixEvent;
}

export interface SystemLine { kind: 'system'; id: string; ts: number; text: string }

export type Item = Message | SystemLine;

type Rel = { rel_type?: string; event_id?: string; key?: string; 'm.in_reply_to'?: { event_id?: string } };

const rel = (ev: MatrixEvent): Rel => (ev.getWireContent()['m.relates_to'] ?? ev.getContent()['m.relates_to'] ?? {}) as Rel;

export function buildTimeline(events: MatrixEvent[], opts: { botUserId: string | null; name: (mxid: string) => string }): Item[] {
  const edits = new Map<string, MatrixEvent>();
  const reactions = new Map<string, Map<string, Reaction>>();

  for (const ev of events) {
    if (ev.isRedacted()) continue;
    const r = rel(ev);
    if (ev.getType() === 'm.room.message' && r.rel_type === 'm.replace' && r.event_id) {
      const prev = edits.get(r.event_id);
      if (!prev || prev.getTs() < ev.getTs()) edits.set(r.event_id, ev);
    } else if (ev.getType() === 'm.reaction' && r.rel_type === 'm.annotation' && r.event_id && r.key) {
      const byKey = reactions.get(r.event_id) ?? new Map<string, Reaction>();
      const entry = byKey.get(r.key) ?? { key: r.key, senders: [], myEventId: null };
      if (!entry.senders.includes(ev.getSender()!)) entry.senders.push(ev.getSender()!);
      byKey.set(r.key, entry);
      reactions.set(r.event_id, byKey);
    }
  }

  const items: Item[] = [];
  for (const ev of events) {
    const id = ev.getId() ?? ev.getTxnId() ?? '';
    const type = ev.getType();
    if (type === 'm.room.member') {
      const line = memberLine(ev, opts);
      if (line) items.push({ kind: 'system', id, ts: ev.getTs(), text: line });
      continue;
    }
    const isMessage = type === 'm.room.message' || type === 'm.room.encrypted';
    if (!isMessage) continue;
    const r = rel(ev);
    if (r.rel_type === 'm.replace') continue;

    let state: Message['state'] = 'ok';
    let body = '';
    let attachment: Attachment | null = null;
    let poll: PollContent | null = null;
    if (ev.isRedacted()) state = 'borttaget';
    else if (ev.isDecryptionFailure()) state = 'kan_inte_lasas';
    else if (type === 'm.room.encrypted') state = 'dekrypterar';
    else {
      const edit = edits.get(ev.getId() ?? '');
      const editSenderOk = edit && edit.getSender() === ev.getSender();
      const content = editSenderOk ? (edit!.getContent()['m.new_content'] as { body?: unknown } | undefined) ?? ev.getContent() : ev.getContent();
      body = typeof content.body === 'string' ? content.body : '';
      attachment = attachmentOf(ev.getContent());
      poll = parsePoll(ev.getContent());
    }
    const reacts = state === 'borttaget' ? [] : [...(reactions.get(ev.getId() ?? '')?.values() ?? [])];
    items.push({
      kind: 'meddelande',
      id,
      sender: ev.getSender()!,
      ts: ev.getTs(),
      body,
      state,
      edited: state === 'ok' && !!edits.get(ev.getId() ?? '') && edits.get(ev.getId() ?? '')!.getSender() === ev.getSender(),
      replyTo: r['m.in_reply_to']?.event_id ?? null,
      attachment,
      poll,
      reactions: reacts,
      sending: ev.status === EventStatus.SENDING || ev.status === EventStatus.ENCRYPTING || ev.status === EventStatus.QUEUED,
      failed: ev.status === EventStatus.NOT_SENT,
      event: ev,
    });
  }
  return items;
}

/** Min egen reaktion med en viss symbol, för att kunna ta bort den. */
export function myReactionEventId(events: MatrixEvent[], targetId: string, key: string, me: string): string | null {
  for (const ev of events) {
    if (ev.isRedacted() || ev.getType() !== 'm.reaction' || ev.getSender() !== me) continue;
    const r = rel(ev);
    if (r.event_id === targetId && r.key === key) return ev.getId() ?? null;
  }
  return null;
}

function memberLine(ev: MatrixEvent, opts: { botUserId: string | null; name: (mxid: string) => string }): string | null {
  const target = ev.getStateKey();
  if (!target || target === opts.botUserId) return null;
  const now = (ev.getContent().membership as string | undefined) ?? '';
  const before = (ev.getPrevContent().membership as string | undefined) ?? '';
  const who = opts.name(target);
  if (now === 'join' && before !== 'join') return `${who} gick med`;
  if (now === 'leave' && before === 'join') return ev.getSender() === target ? `${who} lämnade` : `${who} togs bort`;
  if (now === 'ban') return `${who} spärrades`;
  return null;
}

function attachmentOf(c: Record<string, unknown>): Attachment | null {
  if (c.msgtype !== 'm.image' && c.msgtype !== 'm.file' && c.msgtype !== 'm.video' && c.msgtype !== 'm.audio') return null;
  const info = (c.info ?? {}) as { mimetype?: unknown; size?: unknown; w?: unknown; h?: unknown };
  const file = c.file as EncryptedFile | undefined;
  const ok = !!file && typeof file.url === 'string' && file.url.startsWith('mxc://') && typeof file.key?.k === 'string';
  const name = typeof c.filename === 'string' ? c.filename : typeof c.body === 'string' ? c.body : 'fil';
  return {
    kind: c.msgtype === 'm.image' ? 'bild' : 'fil',
    name: name.slice(0, 200),
    size: typeof info.size === 'number' ? info.size : 0,
    mimetype: typeof info.mimetype === 'string' ? info.mimetype : 'application/octet-stream',
    w: typeof info.w === 'number' ? info.w : undefined,
    h: typeof info.h === 'number' ? info.h : undefined,
    file: ok ? file! : null,
  };
}

/** Kort text om ett meddelande, för svar och förhandsvisningar. */
export function summary(m: Message) {
  if (m.poll) return `Omröstning: ${m.poll.question}`;
  if (m.attachment) return m.attachment.kind === 'bild' ? `Bild: ${m.attachment.name}` : `Fil: ${m.attachment.name}`;
  return m.body;
}
