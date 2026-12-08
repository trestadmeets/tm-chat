'use client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CornerUpLeft, Pencil, SmilePlus, Trash2, X, Lock, ShieldAlert, SendHorizontal, AlertCircle, Paperclip, FileText, Pin, PinOff, Clock } from 'lucide-react';
import { Direction, type MatrixClient, type Room } from 'matrix-js-sdk';
import { EventShieldColour, EventShieldReason } from 'matrix-js-sdk/lib/crypto-api';
import { useChatClient, useChatManager, useIdentityChanges, useMembers, useOutbox, useRecipientReady, useRoomVersion } from '@/lib/chat/context';
import { buildTimeline, myReactionEventId, summary, type Item, type Message } from '@/lib/chat/timeline';
import { MAX_UPLOAD_BYTES, formatSize, sendAttachment } from '@/lib/chat/attachments';
import { Avatar, Button, Dialog, ErrorBox, cx } from '@/components/ui';
import { AttachmentView } from './AttachmentView';
import { CreatePollDialog, PollView } from './Poll';
import { SearchPanel } from './Search';
import { PinnedBar, canPin, pinnedIds, setPinned, MAX_PINNED } from './Pinned';
import { ROLES_FIELD, groupLabels, groupMentionables, insertMention, mentionCandidates, mentionContent, mentionQuery, pingsMe, splitMentions, type Mentionable, type PingContext } from '@/lib/chat/mentions';
import { usePingContext } from '@/lib/chat/context';
import { LEAK_TEXT, useLeakGuard, type LeakKind, type LeakWhere } from '@/lib/chat/leakGuard';
import { useCan } from '@/lib/session';
import { AtSign, BarChart3 } from 'lucide-react';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '🎉', '👀'];
const GROUP_MS = 5 * 60_000;

const time = (ts: number) => new Date(ts).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
function dayLabel(ts: number) {
  const d = new Date(ts); const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86_400_000);
  if (diff === 0) return 'Idag';
  if (diff === 1) return 'Igår';
  return d.toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export function RoomView({ room, channelId, canWrite, canModerate, emptyText, searchOpen = false, onSearchClose, readReceipts = true, footer, notice, dmTo = null, leakGuard = null }: {
  room: Room; channelId: string; canWrite: boolean; canModerate: boolean; emptyText: string; searchOpen?: boolean; onSearchClose?: () => void;
  /** Av för en obesvarad meddelandeförfrågan: avsändaren ska inte se att den har lästs. */
  readReceipts?: boolean;
  /** Ersätter skrivfältet, t.ex. godkänn/avböj för en förfrågan. */
  footer?: ReactNode;
  /** Visas ovanför skrivfältet. */
  notice?: ReactNode;
  /** Direktmeddelande: den andra personen. Det man skriver väntar tills hen kan läsa det. */
  dmTo?: { mxid: string; name: string } | null;
  /** Läckskydd för platser: allmänna kanaler, grupper och direktmeddelanden. Null i infokanalerna. */
  leakGuard?: LeakWhere | null;
}) {
  const client = useChatClient()!;
  const members = useMembers();
  const version = useRoomVersion(room);
  const me = client.getSafeUserId();
  const events = room.getLiveTimeline().getEvents();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const items = useMemo(() => buildTimeline(events, { botUserId: members.botUserId, name: members.name }), [version, events.length, members]);
  const byId = useMemo(() => new Map(items.filter((i): i is Message => i.kind === 'meddelande').map((m) => [m.id, m])), [items]);

  // Rummets deltagare med alias, för @-förslag och för att markera omnämnanden.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const people = useMemo<Mentionable[]>(() => room.getJoinedMembers()
    .filter((mm) => mm.userId !== members.botUserId && members.get(mm.userId))
    .map((mm) => ({ userId: mm.userId, name: members.name(mm.userId) })), [version, members]);
  const names = useMemo(() => people.map((p) => p.name), [people]);
  const ping = usePingContext();
  const can = useCan();
  const mayPingGroups = can('mention.everyone');
  const pinned = pinnedIds(room);
  const mayPin = canPin(room, me);
  const [flash, setFlash] = useState<string | null>(null);
  function jumpTo(id: string): boolean {
    const el = scroller.current?.querySelector(`[data-event-id="${CSS.escape(id)}"]`);
    if (!el) return false;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlash(id);
    setTimeout(() => setFlash((f) => (f === id ? null : f)), 1600);
    return true;
  }

  const identity = useIdentityChanges(room);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [removing, setRemoving] = useState<Message | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Nya medlemmar ser inte historik från före de gick med. Har vi redan nått den punkten finns inget äldre att visa.
  const first = events[0];
  const reachedOwnJoin = !!first && ((first.getType() === 'm.room.member' && first.getStateKey() === me && ['invite', 'join'].includes(first.getContent().membership as string)) || first.getType() === 'm.room.create');
  const canLoadOlder = !reachedOwnJoin && !!room.getLiveTimeline().getPaginationToken(Direction.Backward);

  // Rulla till botten när nya meddelanden kommer, om man redan var längst ner.
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [items.length]);
  const onScroll = () => {
    const el = scroller.current;
    if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // Läskvitto: markerar rummet som läst när man ser det.
  const last = events[events.length - 1];
  useEffect(() => {
    if (!readReceipts || !last || last.getSender() === me || !last.getId() || last.getId()!.startsWith('~')) return;
    if (document.visibilityState !== 'visible') return;
    void client.sendReadReceipt(last).catch(() => {});
  }, [client, last, me, readReceipts]);

  async function loadOlder() {
    setLoadingOlder(true);
    const el = scroller.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    try { await client.scrollback(room, 30); } finally { setLoadingOlder(false); }
    requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
  }

  async function toggleReaction(m: Message, key: string) {
    const mine = myReactionEventId(events, m.id, key, me);
    if (mine) await client.redactEvent(room.roomId, mine);
    else await client.sendEvent(room.roomId, 'm.reaction' as never, { 'm.relates_to': { rel_type: 'm.annotation', event_id: m.id, key } } as never);
  }

  // Ett meddelande kan bara läsas av enheter som fanns när det skickades. Har mottagaren ingen
  // verifierad enhet än väntar det här (och skickas av chatten) tills hen har det.
  const manager = useChatManager();
  const recipientReady = useRecipientReady(dmTo?.mxid);
  const hold = dmTo && recipientReady !== true ? dmTo : null;
  const queued = useOutbox(room.roomId);
  useEffect(() => { if (recipientReady) void manager?.flushOutbox(); }, [recipientReady, manager]);

  const typing = room.getMembers().filter((mm) => mm.typing && mm.userId !== me).map((mm) => members.name(mm.userId));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {searchOpen ? (
        <SearchPanel
          messages={items.filter((i): i is Message => i.kind === 'meddelande')} name={members.name}
          canLoadOlder={canLoadOlder} loadOlder={async () => { await client.scrollback(room, 100); }}
          onJump={(id) => { atBottom.current = false; jumpTo(id); }} onClose={() => onSearchClose?.()}
        />
      ) : null}
      <PinnedBar client={client} room={room} ids={pinned} byId={byId} name={members.name} mayPin={mayPin} onJump={jumpTo} />
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-3 pb-2 pt-4 sm:px-5" role="log" aria-live="polite" aria-label="Meddelanden">
        {canLoadOlder ? (
          <div className="mb-3 text-center"><Button size="sm" variant="spok" busy={loadingOlder} onClick={loadOlder}>Visa äldre meddelanden</Button></div>
        ) : null}
        {items.length === 0 ? <p className="px-2 py-10 text-center text-dampad">{emptyText}</p> : null}
        <ol className="grid">
          {items.map((it, i) => {
            const prev = items[i - 1];
            const newDay = !prev || new Date(prev.ts).toDateString() !== new Date(it.ts).toDateString();
            const grouped = !newDay && it.kind === 'meddelande' && prev?.kind === 'meddelande' && prev.sender === it.sender && it.ts - prev.ts < GROUP_MS && !it.replyTo;
            return (
              <li key={it.id || i}>
                {newDay ? <DayDivider label={dayLabel(it.ts)} /> : null}
                {it.kind === 'system' ? (
                  <p className="py-1 pl-12 text-sm text-svag">{it.text} · {time(it.ts)}</p>
                ) : (
                  <MessageRow
                    m={it} grouped={grouped} me={me} name={members.name} replied={it.replyTo ? byId.get(it.replyTo) ?? null : null}
                    canWrite={canWrite} canRemove={it.sender === me || canModerate} client={client} names={names} ping={ping}
                    pinned={pinned.includes(it.id)} flash={flash === it.id}
                    onPin={mayPin && (pinned.includes(it.id) || pinned.length < MAX_PINNED) ? () => void setPinned(client, room, it.id, !pinned.includes(it.id)) : null}
                    onReply={() => { setEditing(null); setReplyTo(it); }}
                    onEdit={() => { setReplyTo(null); setEditing(it); }}
                    onRemove={() => setRemoving(it)}
                    onReact={(k) => void toggleReaction(it, k)}
                  />
                )}
              </li>
            );
          })}
        </ol>
        {queued.length ? (
          <ol className="mt-1 grid gap-1" aria-label="Väntar på att skickas">
            {queued.map((q) => (
              <li key={q.id} data-testid="vantande" className="ml-12 flex items-start gap-2 rounded-md border border-dashed border-linje px-3 py-2">
                <Clock size={15} className="mt-1 shrink-0 text-svag" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-wrap break-words text-dampad">{q.body}</p>
                  <p className="text-xs text-svag">Väntar. Skickas när {dmTo?.name ?? 'mottagaren'} kan läsa det.</p>
                </div>
                <button className="text-xs text-svag underline-offset-2 hover:underline" onClick={() => manager?.removeQueued(q.id)}>Ta bort</button>
              </li>
            ))}
          </ol>
        ) : null}
      </div>
      <p className="h-5 px-5 text-xs text-dampad" aria-live="polite">
        {typing.length ? <span className="skriver-prickar mr-1.5" aria-hidden><i /><i /><i /></span> : null}
        {typing.length === 1 ? `${typing[0]} skriver …` : typing.length > 1 ? `${typing.slice(0, 2).join(' och ')}${typing.length > 2 ? ' med flera' : ''} skriver …` : ''}
      </p>
      {identity.userIds.length ? (
        <div className="mx-3 mb-3 rounded-md border border-natrium/50 bg-natrium/10 px-4 py-3 text-sm sm:mx-5" role="alert">
          {identity.userIds.map((id) => (
            <div key={id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-1">
              <ShieldAlert size={16} className="shrink-0 text-natrium" aria-hidden />
              <p className="min-w-0 flex-1">
                <strong>{members.name(id)}</strong> har en ny krypteringsidentitet. Det händer när någon börjar om utan
                återställningsnyckel. Är du osäker, fråga personen på annat sätt innan du skriver.
              </p>
              <Button size="sm" onClick={() => void identity.accept(id)}>Jag förstår</Button>
            </div>
          ))}
        </div>
      ) : footer ? footer : canWrite ? (
        <>
        {notice}
        {hold && recipientReady === false ? (
          <p className="mx-3 mb-2 flex items-start gap-2 rounded-md border border-linje bg-panel px-3 py-2 text-sm text-dampad sm:mx-5" data-testid="vantar-pa-mottagaren">
            <Clock size={15} className="mt-0.5 shrink-0 text-natrium" aria-hidden />
            <span>{hold.name} har inte aktiverat krypterad chatt än. Det du skriver sparas på den här enheten och skickas automatiskt när hen har gjort det, nästa gång du har Trestad Meets öppet.</span>
          </p>
        ) : null}
        <Composer hold={hold} leakGuard={leakGuard} channelId={channelId}
          key={editing?.id ?? 'ny'} client={client} room={room} name={members.name} people={mayPingGroups ? [...groupMentionables, ...people.filter((p) => p.userId !== me)] : people.filter((p) => p.userId !== me)} mayPingGroups={mayPingGroups}
          replyTo={replyTo} editing={editing} pollChannelId={can('poll.create') ? channelId : null}
          onDone={() => { setReplyTo(null); setEditing(null); atBottom.current = true; }}
          onCancel={() => { setReplyTo(null); setEditing(null); }}
        />
        </>
      ) : (
        <p className="mx-3 mb-3 flex items-center gap-2 rounded-md border border-linje bg-panel px-4 py-3 text-sm text-dampad sm:mx-5"><Lock size={15} />Du kan läsa men inte skriva här.</p>
      )}
      <Dialog open={!!removing} onOpenChange={(v) => { if (!v) setRemoving(null); }} title="Ta bort meddelandet?" description="Meddelandet tas bort för alla. Det går inte att ångra.">
        <div className="flex justify-end gap-2">
          <Button variant="spok" onClick={() => setRemoving(null)}>Avbryt</Button>
          <Button variant="fara" onClick={async () => { const m = removing!; setRemoving(null); await client.redactEvent(room.roomId, m.id); }}>Ta bort</Button>
        </div>
      </Dialog>
    </div>
  );
}

function DayDivider({ label }: { label: string }) {
  return (
    <div className="my-3 flex items-center gap-3 text-xs font-medium text-svag" role="separator">
      <span className="h-px flex-1 bg-linje" /><span className="first-letter:uppercase">{label}</span><span className="h-px flex-1 bg-linje" />
    </div>
  );
}

function MessageRow({ m, grouped, me, name, replied, canWrite, canRemove, client, names, ping, pinned, flash, onPin, onReply, onEdit, onRemove, onReact }: {
  m: Message; grouped: boolean; me: string; name: (id: string) => string; replied: Message | null;
  canWrite: boolean; canRemove: boolean; client: MatrixClient; names: string[]; ping: PingContext;
  pinned: boolean; flash: boolean; onPin: (() => void) | null;
  onReply: () => void; onEdit: () => void; onRemove: () => void; onReact: (key: string) => void;
}) {
  const [picker, setPicker] = useState(false);
  // Bara meddelanden som kommer medan man tittar glider in, inte hela historiken.
  const [fresh] = useState(() => Date.now() - m.ts < 15_000);
  const unverified = useUnverifiedSender(client, m);
  const mine = m.sender === me;
  // Pingar kontrolleras här: @alla och roller räknas bara om servern intygar att avsändaren får pinga dem.
  const mentionsMe = m.state === 'ok' && !mine && pingsMe(m.event.getContent(), m.sender, ping);
  const shown = ping.canPingAll(m.sender) ? [...names, ...groupLabels] : names;
  return (
    <div data-event-id={m.id} className={cx(fresh && 'meddelande-in', 'group relative flex gap-3 rounded-md px-2 py-0.5 transition-colors hover:bg-panel focus-within:bg-panel', grouped ? '' : 'mt-2 pt-1.5', mentionsMe && 'bg-natrium/8 hover:bg-natrium/12', flash && 'bg-natrium/20')}>
      <div className="w-8 shrink-0">{grouped ? <span className="invisible block pt-0.5 text-[0.68rem] text-svag group-hover:visible">{time(m.ts)}</span> : <Avatar name={name(m.sender)} />}</div>
      <div className="min-w-0 flex-1">
        {!grouped ? (
          <p className="flex items-baseline gap-2">
            <span className="font-semibold">{name(m.sender)}</span>
            <time className="text-xs text-svag" dateTime={new Date(m.ts).toISOString()}>{time(m.ts)}</time>
            {pinned ? <span className="inline-flex items-center gap-0.5 text-xs text-natrium"><Pin size={11} className="rotate-45" aria-hidden />Fäst</span> : null}
          </p>
        ) : null}
        {replied || m.replyTo ? (
          <p className="mb-0.5 flex items-center gap-1.5 truncate border-l-2 border-linje pl-2 text-sm text-dampad">
            <CornerUpLeft size={13} className="shrink-0" aria-hidden />
            {replied ? <><span className="font-medium">{name(replied.sender)}</span><span className="truncate">{replied.state === 'ok' ? summary(replied) : 'Meddelandet kan inte visas'}</span></> : 'Svar på ett äldre meddelande'}
          </p>
        ) : null}
        {grouped && pinned ? <span className="inline-flex items-center gap-0.5 text-xs text-natrium"><Pin size={11} className="rotate-45" aria-hidden />Fäst</span> : null}
        <Body m={m} client={client} names={shown} me={name(me)} pinged={mentionsMe} />
        {unverified ? (
          <p className={cx('mt-0.5 flex items-center gap-1 text-xs', unverified.red ? 'text-brom' : unverified.grey ? 'text-svag' : 'text-varning')}>
            <ShieldAlert size={13} />{unverified.text}
          </p>
        ) : null}
        {m.failed ? (
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-brom">
            <AlertCircle size={13} />Kunde inte skickas.
            <button className="underline" onClick={() => void client.resendEvent(m.event, client.getRoom(m.event.getRoomId()!)!)}>Försök igen</button>
            <button className="underline" onClick={() => client.cancelPendingEvent(m.event)}>Ta bort</button>
          </p>
        ) : null}
        {m.reactions.length ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {m.reactions.map((r) => {
              const minePick = r.senders.includes(me);
              return (
                <button
                  key={r.key} onClick={() => canWrite && onReact(r.key)} disabled={!canWrite}
                  title={r.senders.map(name).join(', ')}
                  aria-pressed={minePick}
                  className={cx('inline-flex h-6 items-center gap-1 rounded-full border px-2 text-sm', minePick ? 'border-natrium/60 bg-natrium/12' : 'border-linje bg-upphojd')}
                >
                  <span>{r.key}</span><span className="text-xs text-dampad">{r.senders.length}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      {m.state === 'ok' && !m.sending && !m.failed ? (
        <div className="absolute -top-3 right-2 hidden items-center gap-0.5 rounded-md border border-linje bg-upphojd p-0.5 shadow-lg group-hover:flex group-focus-within:flex">
          {canWrite ? <IconButton label="Reagera" onClick={() => setPicker((v) => !v)}><SmilePlus size={16} /></IconButton> : null}
          {canWrite ? <IconButton label="Svara" onClick={onReply}><CornerUpLeft size={16} /></IconButton> : null}
          {onPin ? <IconButton label={pinned ? 'Lossa' : 'Fäst'} onClick={onPin}>{pinned ? <PinOff size={15} /> : <Pin size={15} />}</IconButton> : null}
          {mine && canWrite && !m.attachment && !m.poll ? <IconButton label="Redigera" onClick={onEdit}><Pencil size={15} /></IconButton> : null}
          {canRemove ? <IconButton label="Ta bort" onClick={onRemove}><Trash2 size={15} /></IconButton> : null}
          {picker ? (
            <div className="absolute right-0 top-8 z-10 flex gap-0.5 rounded-md border border-linje bg-upphojd p-1 shadow-xl">
              {QUICK_REACTIONS.map((k) => <button key={k} className="rounded p-1 text-lg hover:bg-linje" aria-label={`Reagera med ${k}`} onClick={() => { setPicker(false); onReact(k); }}>{k}</button>)}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Body({ m, client, names, me, pinged = false }: { m: Message; client: MatrixClient; names: string[]; me: string; pinged?: boolean }) {
  if (m.state === 'borttaget') return <p className="italic text-svag">Meddelandet togs bort</p>;
  if (m.state === 'dekrypterar') return <p className="italic text-svag">Dekrypterar …</p>;
  if (m.state === 'kan_inte_lasas') {
    return <p className="italic text-svag" title="Nyckeln till meddelandet finns inte på den här enheten. Det kan bero på att meddelandet skickades innan du gick med eller innan enheten verifierades.">Kan inte läsa meddelandet på den här enheten</p>;
  }
  if (m.poll) return <PollView content={m.poll} sender={m.sender} />;
  if (m.attachment) {
    return (
      <div className={cx(m.sending && 'opacity-60')}>
        <AttachmentView client={client} a={m.attachment} />
      </div>
    );
  }
  return (
    <p className={cx('whitespace-pre-wrap break-words', m.sending && 'text-dampad')}>
      {splitMentions(m.body, names).map((part, i) => part.mention
        ? <span key={i} className={cx('rounded px-0.5 font-medium', part.text.slice(1).toLocaleLowerCase('sv') === me.toLocaleLowerCase('sv') || (pinged && groupLabels.some((g) => part.text.slice(1).toLocaleLowerCase('sv') === g.toLocaleLowerCase('sv'))) ? 'bg-natrium/25 text-natrium' : 'bg-upphojd text-text')}>{part.text}</span>
        : part.text)}
      {m.edited ? <span className="ml-1.5 text-xs text-svag">(redigerat)</span> : null}
    </p>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return <button onClick={onClick} aria-label={label} title={label} className="grid size-7 place-items-center rounded text-dampad hover:bg-linje hover:text-text">{children}</button>;
}

const SHIELD_TEXT: Partial<Record<EventShieldReason, string>> = {
  [EventShieldReason.UNSIGNED_DEVICE]: 'Skickat från en enhet som avsändaren inte har verifierat',
  [EventShieldReason.UNKNOWN_DEVICE]: 'Skickat från en okänd eller borttagen enhet',
  [EventShieldReason.AUTHENTICITY_NOT_GUARANTEED]: 'Hämtat från säkerhetskopian – avsändaren kan inte bekräftas på den här enheten',
  [EventShieldReason.UNVERIFIED_IDENTITY]: 'Avsändarens identitet är inte verifierad',
  [EventShieldReason.VERIFICATION_VIOLATION]: 'Avsändarens identitet har ändrats',
  [EventShieldReason.MISMATCHED_SENDER_KEY]: 'Varning: meddelandet kan vara förfalskat',
  [EventShieldReason.MISMATCHED_SENDER]: 'Varning: meddelandet kan vara förfalskat',
  [EventShieldReason.SENT_IN_CLEAR]: 'Skickat okrypterat',
};

/** Varnar när krypteringen inte kan bekräfta vem som skickat meddelandet, och förklarar varför. */
function useUnverifiedSender(client: MatrixClient, m: Message) {
  const [warn, setWarn] = useState<{ text: string; red: boolean; grey: boolean } | null>(null);
  useEffect(() => {
    if (m.state !== 'ok' || !m.event.isEncrypted() || m.sending) return;
    let live = true;
    void client.getCrypto()?.getEncryptionInfoForEvent(m.event).then((info) => {
      if (!live || !info || info.shieldColour === EventShieldColour.NONE) return;
      setWarn({
        text: (info.shieldReason !== null ? SHIELD_TEXT[info.shieldReason] : undefined) ?? 'Krypteringen kan inte bekräfta avsändaren',
        red: info.shieldColour === EventShieldColour.RED,
        grey: info.shieldColour === EventShieldColour.GREY,
      });
    });
    return () => { live = false; };
  }, [client, m.event, m.state, m.sending]);
  return warn;
}

function Composer({ client, room, name, people, mayPingGroups, pollChannelId, replyTo, editing, onDone, onCancel, hold, leakGuard, channelId }: {
  client: MatrixClient; room: Room; name: (id: string) => string; people: Mentionable[]; mayPingGroups: boolean; pollChannelId: string | null;
  hold: { mxid: string; name: string } | null; leakGuard: LeakWhere | null; channelId: string;
  replyTo: Message | null; editing: Message | null; onDone: () => void; onCancel: () => void;
}) {
  const [text, setText] = useState(editing?.body ?? '');
  const manager = useChatManager();
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [fileError, setFileError] = useState<unknown>(null);
  const [pollOpen, setPollOpen] = useState(false);
  const checkLeak = useLeakGuard(leakGuard);
  const [leak, setLeak] = useState<LeakKind | null>(null);

  function pick(f: File | null | undefined) {
    if (!f || editing) return;
    setFileError(null);
    if (f.size > MAX_UPLOAD_BYTES) { setFileError(new Error('Filen är större än 50 MB.')); return; }
    setPending(f);
  }
  useEffect(() => {
    if (!pending || !pending.type.startsWith('image/') || pending.type === 'image/svg+xml') { setPreview(null); return; }
    const u = URL.createObjectURL(pending);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [pending]);
  // Bilder kan klistras in direkt i meddelandefältet.
  function onPaste(e: React.ClipboardEvent) {
    const f = [...e.clipboardData.files][0];
    if (f) { e.preventDefault(); pick(f); }
  }
  async function sendFile() {
    if (!pending) return;
    // Filnamnet syns för mottagaren, så det får inte heller nämna en plats.
    const found = await checkLeak(pending.name.replace(/\.[a-z0-9]{1,5}$/i, ''), channelId);
    if (found) { setLeak(found); return; }
    setLeak(null);
    setFileError(null); setProgress(0);
    try {
      await sendAttachment(client, room.roomId, pending, setProgress, replyTo?.id ?? null);
      setPending(null);
      onDone();
    } catch (e) { setFileError(e); } finally { setProgress(null); }
  }
  const typingSent = useRef(0);

  // @-förslag: visas när markören står efter ett @.
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [mentionClosed, setMentionClosed] = useState<number | null>(null);
  const query = mentionQuery(text, caret);
  const suggestions = query && mentionClosed !== query.start ? mentionCandidates(people, query.query) : [];
  const showSuggestions = suggestions.length > 0;
  useEffect(() => { setActive(0); }, [query?.query, query?.start]);
  function choose(p: Mentionable) {
    if (!query) return;
    const next = insertMention(text, query.start, caret, p.name);
    pendingCaret.current = next.caret;
    onChange(next.text);
    setCaret(next.caret);
  }
  // Markören flyttas direkt när den nya texten har ritats, så att det man skriver härnäst hamnar rätt.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pendingCaret.current !== null) { el.focus(); el.setSelectionRange(pendingCaret.current, pendingCaret.current); pendingCaret.current = null; }
  }, [text]);

  useEffect(() => { if (replyTo || editing) ref.current?.focus(); }, [replyTo, editing]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);
  useEffect(() => () => { void client.sendTyping(room.roomId, false, 0).catch(() => {}); }, [client, room.roomId]);

  function onChange(v: string) {
    setText(v);
    const now = Date.now();
    if (v && now - typingSent.current > 3000) {
      typingSent.current = now;
      void client.sendTyping(room.roomId, true, 5000).catch(() => {});
    } else if (!v) {
      typingSent.current = 0;
      void client.sendTyping(room.roomId, false, 0).catch(() => {});
    }
  }

  const checking = useRef(false);
  async function send() {
    const body = text.trim();
    if (!body || checking.current) return;
    // Platser delas bara i infokanalerna. Meddelandet stannar i rutan så att det kan skrivas om.
    checking.current = true;
    let found: LeakKind | null;
    try { found = await checkLeak(body, channelId); } finally { checking.current = false; }
    if (found) { setLeak(found); return; }
    setLeak(null);
    setText('');
    typingSent.current = 0;
    void client.sendTyping(room.roomId, false, 0).catch(() => {});
    onDone();
    if (hold && !editing) { manager?.queueMessage(room.roomId, hold.mxid, body); return; }
    const { mentions, roles } = mentionContent(body, people, mayPingGroups);
    const roleField = roles.length ? { [ROLES_FIELD]: roles } : {};
    if (editing) {
      if (body === editing.body) return;
      await client.sendMessage(room.roomId, {
        msgtype: 'm.text', body: `* ${body}`, 'm.mentions': mentions, ...roleField,
        'm.new_content': { msgtype: 'm.text', body, 'm.mentions': mentions, ...roleField },
        'm.relates_to': { rel_type: 'm.replace', event_id: editing.id },
      } as never);
    } else {
      await client.sendMessage(room.roomId, {
        msgtype: 'm.text', body, 'm.mentions': mentions, ...roleField,
        ...(replyTo ? { 'm.relates_to': { 'm.in_reply_to': { event_id: replyTo.id } } } : {}),
      } as never);
    }
  }

  return (
    <div className="px-3 pb-3 sm:px-5">
      {replyTo || editing ? (
        <div className="flex items-center gap-2 rounded-t-md border border-b-0 border-linje bg-panel px-3 py-1.5 text-sm text-dampad">
          {editing ? <><Pencil size={14} />Redigerar meddelande</> : <><CornerUpLeft size={14} />Svarar <span className="font-medium text-text">{name(replyTo!.sender)}</span><span className="truncate">{summary(replyTo!)}</span></>}
          <button className="ml-auto rounded p-0.5 hover:bg-upphojd" aria-label="Avbryt" onClick={() => { setText(''); onCancel(); }}><X size={15} /></button>
        </div>
      ) : null}
      {pending ? (
        <div className="mb-2 flex items-center gap-3 rounded-md border border-linje bg-panel p-2" data-testid="vald-fil">
          {preview ? <img src={preview} alt="" className="size-14 rounded object-cover" /> : <FileText size={28} className="m-2 text-dampad" aria-hidden />}
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{pending.name}</p>
            <p className="text-xs text-svag">
              {progress !== null ? `Krypterar och skickar … ${Math.round(progress * 100)} %` : `${formatSize(pending.size)}. ${preview ? 'Platsdata och annan metadata tas bort innan bilden krypteras.' : 'Krypteras innan den skickas.'}`}
            </p>
          </div>
          <Button variant="primar" size="sm" onClick={() => void sendFile()} busy={progress !== null}>Skicka fil</Button>
          <button type="button" className="rounded p-1 text-dampad hover:bg-upphojd" aria-label="Ta bort filen" disabled={progress !== null} onClick={() => setPending(null)}><X size={16} /></button>
        </div>
      ) : null}
      {fileError ? <div className="mb-2"><ErrorBox error={fileError} /></div> : null}
      {leak ? (
        <div role="alert" data-testid="platslacka" className="skaka mb-2 flex items-start gap-2 rounded-md border border-brom/60 bg-brom/10 px-3 py-2 text-sm">
          <ShieldAlert size={16} className="mt-0.5 shrink-0 text-brom" aria-hidden />
          <p className="flex-1">
            <strong>Skickades inte.</strong> {LEAK_TEXT[leak]} Platser delas bara i Förarlista, Kvällslista, Säsongslista och tävlingarnas kanaler.
            Ta bort platsuppgiften och skicka igen. Försöket har loggats.
          </p>
          <button type="button" className="rounded p-0.5 hover:bg-upphojd" aria-label="Stäng" onClick={() => setLeak(null)}><X size={15} /></button>
        </div>
      ) : null}
      <form
        method="post"
        onSubmit={(e) => { e.preventDefault(); void send(); }}
        onDragOver={(e) => { if (!editing && e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); pick(e.dataTransfer.files[0]); } }}
        className={cx('flex items-end gap-2 border border-linje bg-panel p-1.5 focus-within:border-natrium', replyTo || editing ? 'rounded-b-md' : 'rounded-md')}
      >
        {!editing && !hold ? (
          <>
            <input ref={fileInput} type="file" className="sr-only" tabIndex={-1} aria-hidden data-testid="filval"
              onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
            <button type="button" onClick={() => fileInput.current?.click()} aria-label="Bifoga fil" title="Bifoga fil (krypteras)"
              className="grid size-9 shrink-0 place-items-center rounded-md text-dampad hover:bg-upphojd hover:text-text">
              <Paperclip size={18} />
            </button>
            {pollChannelId ? (
              <button type="button" onClick={() => setPollOpen(true)} aria-label="Skapa omröstning" title="Skapa omröstning (anonym och krypterad)"
                className="grid size-9 shrink-0 place-items-center rounded-md text-dampad hover:bg-upphojd hover:text-text">
                <BarChart3 size={18} />
              </button>
            ) : null}
          </>
        ) : null}
        <label htmlFor="meddelande" className="sr-only">Meddelande</label>
        <div className="relative flex min-w-0 flex-1">
        {showSuggestions ? (
          <ul id="omnamnanden" role="listbox" aria-label="Nämn någon" className="absolute bottom-full left-0 z-20 mb-2 w-64 max-w-[80vw] rounded-md border border-linje bg-upphojd p-1 shadow-xl">
            {suggestions.map((p, i) => (
              <li key={p.userId} id={`omnamnande-${i}`} role="option" aria-selected={i === active}
                onMouseDown={(e) => { e.preventDefault(); choose(p); }} onMouseEnter={() => setActive(i)}
                className={cx('flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm', i === active && 'bg-linje')}>
                {p.group ? (
                  <>
                    <span className="grid size-[22px] shrink-0 place-items-center rounded-full bg-natrium/20 text-natrium" aria-hidden><AtSign size={13} /></span>
                    <span className="truncate font-medium">{p.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-svag">{p.group === 'alla' ? 'Alla i rummet' : 'Roll'}</span>
                  </>
                ) : <><Avatar name={p.name} size={22} /><span className="truncate">{p.name}</span></>}
              </li>
            ))}
          </ul>
        ) : null}
        <textarea
          id="meddelande" ref={ref} rows={1} value={text} maxLength={8000}
          role="combobox" aria-autocomplete="list" aria-expanded={showSuggestions} aria-controls={showSuggestions ? 'omnamnanden' : undefined}
          aria-activedescendant={showSuggestions ? `omnamnande-${active}` : undefined}
          onChange={(e) => { onChange(e.target.value); setCaret(e.target.selectionStart); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (showSuggestions) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % suggestions.length); return; }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + suggestions.length) % suggestions.length); return; }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); choose(suggestions[active] ?? suggestions[0]!); return; }
              if (e.key === 'Escape') { e.preventDefault(); setMentionClosed(query!.start); return; }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            if (e.key === 'Escape' && (replyTo || editing)) { setText(''); onCancel(); }
          }}
          placeholder={editing ? 'Redigera meddelandet' : `Skriv ett meddelande`}
          className="max-h-[200px] min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-text placeholder:text-svag focus:outline-none"
        />
        </div>
        <Button type="submit" variant="primar" size="md" disabled={!text.trim()} aria-label={editing ? 'Spara' : 'Skicka'}>
          <SendHorizontal size={17} />
        </Button>
      </form>
      {pollChannelId ? <CreatePollDialog open={pollOpen} onOpenChange={setPollOpen} client={client} roomId={room.roomId} channelId={pollChannelId} /> : null}
      <p className="mt-1 hidden px-1 text-xs text-svag sm:block">Krypterat från din enhet. Enter skickar, Shift+Enter ger ny rad, @ nämner någon.</p>
    </div>
  );
}
