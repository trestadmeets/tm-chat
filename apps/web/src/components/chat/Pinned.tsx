'use client';
import { useEffect, useState } from 'react';
import { Pin, X } from 'lucide-react';
import { MatrixEvent, type MatrixClient, type Room } from 'matrix-js-sdk';
import { buildTimeline, summary, type Message } from '@/lib/chat/timeline';
import { cx } from '@/components/ui';

/**
 * Fästa meddelanden. Listan (bara händelse-id) ligger i rummets tillstånd `m.room.pinned_events`.
 * Vem som får ändra den bestäms av rummets behörighetsnivåer på servern: moderatorer i kanaler
 * och ägaren i grupper. Innehållet dekrypteras här, precis som vanliga meddelanden.
 */

export const MAX_PINNED = 20;

export function pinnedIds(room: Room): string[] {
  const ev = room.currentState.getStateEvents('m.room.pinned_events', '');
  const ids = (ev?.getContent().pinned ?? []) as unknown;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
}

export function canPin(room: Room, me: string) {
  return room.currentState.maySendStateEvent('m.room.pinned_events', me);
}

export async function setPinned(client: MatrixClient, room: Room, id: string, pinned: boolean) {
  const now = pinnedIds(room).filter((x) => x !== id);
  const next = pinned ? [id, ...now].slice(0, MAX_PINNED) : now;
  await client.sendStateEvent(room.roomId, 'm.room.pinned_events' as never, { pinned: next } as never, '');
}

type Resolved = { state: 'laddar' } | { state: 'saknas' } | { state: 'ok'; m: Message };

const fetched = new Map<string, Promise<Message | null>>();

/** Ett fäst meddelande som inte finns i den laddade tidslinjen hämtas och dekrypteras separat. */
function fetchMessage(client: MatrixClient, room: Room, id: string, name: (mxid: string) => string): Promise<Message | null> {
  const key = `${room.roomId}|${id}`;
  let p = fetched.get(key);
  if (!p) {
    p = (async () => {
      const raw = await client.fetchRoomEvent(room.roomId, id);
      const ev = new MatrixEvent(raw);
      await client.decryptEventIfNeeded(ev);
      const m = buildTimeline([ev], { botUserId: null, name }).find((x): x is Message => x.kind === 'meddelande');
      return m ?? null;
    })().catch(() => null);
    fetched.set(key, p);
  }
  return p;
}

function useResolved(client: MatrixClient, room: Room, id: string, byId: Map<string, Message>, name: (mxid: string) => string): Resolved {
  const local = byId.get(id);
  const [remote, setRemote] = useState<Resolved>({ state: 'laddar' });
  useEffect(() => {
    if (local) return;
    let live = true;
    void fetchMessage(client, room, id, name).then((m) => { if (live) setRemote(m ? { state: 'ok', m } : { state: 'saknas' }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, room, id, !!local]);
  return local ? { state: 'ok', m: local } : remote;
}

function previewText(r: Resolved) {
  if (r.state === 'laddar') return 'Dekrypterar …';
  if (r.state === 'saknas') return 'Meddelandet kan inte visas för dig (skickat innan du gick med eller borttaget)';
  if (r.m.state === 'borttaget') return 'Meddelandet togs bort';
  if (r.m.state !== 'ok') return 'Kan inte läsa meddelandet på den här enheten';
  return summary(r.m);
}

type BarProps = {
  client: MatrixClient; room: Room; ids: string[]; byId: Map<string, Message>; name: (mxid: string) => string;
  mayPin: boolean; onJump: (id: string) => boolean;
};

export function PinnedBar(props: BarProps) {
  return props.ids.length ? <Bar {...props} /> : null;
}

function Bar({ client, room, ids, byId, name, mayPin, onJump }: BarProps) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const current = ids[Math.min(index, ids.length - 1)]!;
  const resolved = useResolved(client, room, current, byId, name);
  return (
    <div className="relative border-b border-linje bg-panel/60" data-testid="fasta-meddelanden">
      <div className="flex items-center gap-2 px-3 py-1.5 sm:px-5">
        <Pin size={15} className="shrink-0 rotate-45 text-natrium" aria-hidden />
        <button
          className="min-w-0 flex-1 truncate text-left text-sm"
          onClick={() => {
            if (!onJump(current)) setOpen(true);
            // Nästa klick visar nästa fästa meddelande.
            setIndex((i) => (i + 1) % ids.length);
          }}
          title="Visa det fästa meddelandet"
        >
          <span className="font-medium">{resolved.state === 'ok' ? name(resolved.m.sender) : 'Fäst'}</span>
          <span className="ml-2 text-dampad">{previewText(resolved)}</span>
        </button>
        <button className="shrink-0 rounded px-2 py-0.5 text-xs text-dampad hover:bg-upphojd hover:text-text" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {ids.length === 1 ? '1 fäst' : `${ids.length} fästa`}
        </button>
      </div>
      {open ? (
        <div className="absolute inset-x-3 top-full z-20 mt-1 max-h-[50vh] overflow-y-auto rounded-md border border-linje bg-upphojd p-1 shadow-xl sm:inset-x-5" role="dialog" aria-label="Fästa meddelanden">
          <div className="flex items-center justify-between px-2 py-1">
            <p className="text-sm font-semibold">Fästa meddelanden</p>
            <button className="rounded p-1 text-dampad hover:bg-linje" aria-label="Stäng" onClick={() => setOpen(false)}><X size={15} /></button>
          </div>
          <ul>
            {ids.map((id) => (
              <PinnedItem key={id} client={client} room={room} id={id} byId={byId} name={name} mayPin={mayPin}
                onJump={() => { if (onJump(id)) setOpen(false); }} />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function PinnedItem({ client, room, id, byId, name, mayPin, onJump }: {
  client: MatrixClient; room: Room; id: string; byId: Map<string, Message>; name: (mxid: string) => string; mayPin: boolean; onJump: () => void;
}) {
  const r = useResolved(client, room, id, byId, name);
  const [busy, setBusy] = useState(false);
  return (
    <li className="group flex items-start gap-2 rounded px-2 py-1.5 hover:bg-linje/60">
      <button className="min-w-0 flex-1 text-left" onClick={onJump}>
        {r.state === 'ok' ? <p className="text-sm font-medium">{name(r.m.sender)} <span className="text-xs font-normal text-svag">{new Date(r.m.ts).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })}</span></p> : null}
        <p className={cx('line-clamp-3 whitespace-pre-wrap break-words text-sm', r.state === 'ok' && r.m.state === 'ok' ? 'text-text' : 'italic text-svag')}>{previewText(r)}</p>
      </button>
      {mayPin ? (
        <button className="shrink-0 rounded px-2 py-0.5 text-xs text-dampad hover:bg-linje hover:text-text" disabled={busy}
          onClick={async () => { setBusy(true); try { await setPinned(client, room, id, false); } finally { setBusy(false); } }}>
          Lossa
        </button>
      ) : null}
    </li>
  );
}
