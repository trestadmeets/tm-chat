'use client';
import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search, X, Check, Globe, Lock } from 'lucide-react';
import { api } from '@/lib/api';
import { useCan } from '@/lib/session';
import { useUnread } from '@/lib/chat/context';
import { Avatar, Button, Dialog, ErrorBox, Field, Input, Textarea, cx } from '@/components/ui';
import { GroupAvatar } from './GroupAvatar';

export interface ConversationMember { userId: string; displayName: string; username: string; matrixUserId: string | null; isOwner: boolean }
export interface Conversation {
  id: string; kind: 'dm' | 'privat_grupp' | 'offentlig_grupp'; title: string; name: string; description: string | null;
  avatarEmoji: string | null; avatarColor: string | null;
  matrixRoomId: string | null; isOwner: boolean; members: ConversationMember[];
  /** Ett direktmeddelande som jag har fått och inte svarat på (godkänn eller avböj). */
  request: boolean;
  /** Ett direktmeddelande där den andra inte har godkänt min förfrågan än. */
  awaitingReply: boolean;
}
export interface PublicGroup { id: string; name: string; description: string | null; avatarEmoji: string | null; avatarColor: string | null; memberCount: number; joined: boolean }
export const isGroup = (c: Pick<Conversation, 'kind'>) => c.kind === 'privat_grupp' || c.kind === 'offentlig_grupp';
export interface Person { id: string; displayName: string; username: string }

export function useConversations(enabled = true) {
  return useQuery({ queryKey: ['samtal'], queryFn: () => api<{ conversations: Conversation[] }>('/conversations'), enabled });
}

/** Direktmeddelanden och grupper i sidomenyn. */
export function ConversationList({ onNavigate }: { onNavigate?: () => void }) {
  const can = useCan();
  const { data } = useConversations();
  const path = usePathname();
  const [creating, setCreating] = useState(false);
  const mayStart = can('dm.send') || can('group.create_private');
  const list = data?.conversations ?? [];
  const requests = list.filter((c) => c.request);
  if (!mayStart && list.length === 0) return null;
  return (
    <section className="mb-5">
      <div className="mb-1 flex items-center justify-between px-2">
        <h2 className="text-[0.78rem] font-semibold text-svag">MEDDELANDEN</h2>
        {mayStart ? (
          <button onClick={() => setCreating(true)} className="rounded p-0.5 text-svag hover:bg-upphojd hover:text-text" aria-label="Nytt meddelande" title="Nytt meddelande">
            <Plus size={16} />
          </button>
        ) : null}
      </div>
      {list.length === 0 ? <p className="px-2 text-sm text-svag">Inga samtal än.</p> : null}
      {requests.length ? (
        <>
          <h3 className="mb-0.5 mt-1 px-2 text-xs font-medium text-natrium">Förfrågningar ({requests.length})</h3>
          <ul className="mb-2 grid gap-px" aria-label="Meddelandeförfrågningar">
            {requests.map((c) => <Row key={c.id} c={c} path={path} onNavigate={onNavigate} />)}
          </ul>
        </>
      ) : null}
      <ul className="grid gap-px">
        {list.filter((c) => !c.request).map((c) => <Row key={c.id} c={c} path={path} onNavigate={onNavigate} />)}
      </ul>
      <NewConversationDialog open={creating} onOpenChange={setCreating} onDone={onNavigate} />
    </section>
  );
}

function Row({ c, path, onNavigate }: { c: Conversation; path: string; onNavigate?: () => void }) {
  const active = path === `/samtal/${c.id}`;
  return (
    <li>
      <Link
        href={`/samtal/${c.id}`} onClick={onNavigate} aria-current={active ? 'page' : undefined}
        className={cx('flex h-8 items-center gap-2 rounded-md px-2 text-[0.95rem]', active ? 'aktiv-kanal' : 'text-dampad hover:bg-upphojd/60 hover:text-text')}
      >
        {c.kind === 'dm' ? <Avatar name={c.title} size={20} /> : <GroupAvatar emoji={c.avatarEmoji} color={c.avatarColor} />}
        <span className="truncate">{c.title}</span>
        {c.request ? <span className="ml-auto size-2 shrink-0 rounded-full bg-natrium" aria-label="Ny förfrågan" /> : <Unread roomId={c.matrixRoomId} active={active} />}
      </Link>
    </li>
  );
}

function Unread({ roomId, active }: { roomId: string | null; active: boolean }) {
  const { count, highlight } = useUnread(roomId);
  if (active || count === 0) return null;
  return (
    <span className={cx('ml-auto min-w-5 rounded-full px-1.5 text-center text-xs font-semibold leading-5', highlight ? 'bg-natrium text-natrium-text' : 'bg-upphojd text-text')} aria-label={`${count} olästa`}>
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** Sök bland aktiva medlemmar. */
export function PersonSearch({ onPick, exclude = [], picked = [] }: { onPick: (p: Person) => void; exclude?: string[]; picked?: string[] }) {
  const [q, setQ] = useState('');
  const { data, isLoading } = useQuery({
    queryKey: ['personer', q],
    queryFn: () => api<{ people: Person[] }>(`/conversations/people${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    placeholderData: (p) => p,
  });
  const people = (data?.people ?? []).filter((p) => !exclude.includes(p.id));
  return (
    <div className="grid gap-2">
      <label className="relative">
        <span className="sr-only">Sök person</span>
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-svag" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Sök på namn eller användarnamn" className="pl-9" autoFocus />
      </label>
      <ul className="max-h-64 overflow-y-auto rounded-md border border-linje" aria-label="Personer">
        {isLoading ? <li className="px-3 py-2 text-sm text-dampad">Söker …</li> : null}
        {!isLoading && people.length === 0 ? <li className="px-3 py-2 text-sm text-dampad">Ingen träff.</li> : null}
        {people.map((p) => {
          const on = picked.includes(p.id);
          return (
            <li key={p.id}>
              <button type="button" onClick={() => onPick(p)} aria-pressed={picked.length ? on : undefined}
                className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-upphojd">
                <Avatar name={p.displayName} size={28} />
                <span className="min-w-0 flex-1"><span className="block truncate">{p.displayName}</span><span className="block truncate text-sm text-dampad">@{p.username}</span></span>
                {on ? <Check size={16} className="text-natrium" aria-hidden /> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function NewConversationDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; onDone?: () => void }) {
  const can = useCan();
  const router = useRouter();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'dm' | 'grupp' | 'hitta'>(can('dm.send') ? 'dm' : can('group.create_private') ? 'grupp' : 'hitta');
  const [visibility, setVisibility] = useState<'privat' | 'offentlig'>('privat');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [members, setMembers] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const close = () => { onOpenChange(false); setName(''); setDescription(''); setMembers([]); setVisibility('privat'); setError(null); };
  async function go(id: string) {
    await qc.invalidateQueries({ queryKey: ['samtal'] });
    close(); onDone?.();
    router.push(`/samtal/${id}`);
  }
  async function startDm(p: Person) {
    setBusy(true); setError(null);
    try { const r = await api<{ id: string }>('/conversations/dm', { method: 'POST', body: { userId: p.id } }); await go(r.id); }
    catch (e) { setError(e); } finally { setBusy(false); }
  }
  async function createGroup(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api<{ id: string }>('/conversations/groups', { method: 'POST', body: { name, description: description || null, visibility, memberIds: members.map((m) => m.id) } });
      await go(r.id);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  const toggle = (p: Person) => setMembers((m) => (m.some((x) => x.id === p.id) ? m.filter((x) => x.id !== p.id) : [...m, p]));

  return (
    <Dialog open={open} onOpenChange={(v) => (v ? onOpenChange(true) : close())} title="Nytt meddelande" description="Allt du skriver krypteras på din enhet.">
      <div className="mb-4 flex gap-1 rounded-md bg-asfalt p-1" role="tablist">
        {([['dm', 'Direktmeddelande', can('dm.send')], ['grupp', 'Ny grupp', can('group.create_private')], ['hitta', 'Hitta grupper', true]] as const)
          .filter(([, , ok]) => ok).map(([m, label]) => (
            <button key={m} role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setError(null); }}
              className={cx('flex-1 rounded px-3 py-1.5 text-sm', mode === m ? 'bg-upphojd font-medium text-text' : 'text-dampad hover:text-text')}>
              {label}
            </button>
          ))}
      </div>
      {mode === 'hitta' ? (
        <PublicGroups onJoined={(id) => void go(id)} />
      ) : mode === 'dm' ? (
        <div className="grid gap-3">
          <PersonSearch onPick={(p) => !busy && void startDm(p)} />
          <ErrorBox error={error} />
        </div>
      ) : (
        <form method="post" onSubmit={createGroup} className="grid gap-4">
          <Field label="Gruppens namn">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />}</Field>
          <Field label="Beskrivning (valfritt)">{(id) => <Textarea id={id} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
          {can('group.create_public') ? <VisibilityChoice value={visibility} onChange={setVisibility} /> : null}
          {members.length ? (
            <ul className="flex flex-wrap gap-1.5" aria-label="Valda personer">
              {members.map((m) => (
                <li key={m.id} className="inline-flex items-center gap-1 rounded-full border border-linje bg-upphojd py-0.5 pl-2.5 pr-1 text-sm">
                  {m.displayName}
                  <button type="button" onClick={() => toggle(m)} className="rounded-full p-0.5 hover:bg-linje" aria-label={`Ta bort ${m.displayName}`}><X size={13} /></button>
                </li>
              ))}
            </ul>
          ) : null}
          {visibility === 'offentlig' ? <p className="-mb-2 text-sm text-dampad">Bjud in några direkt (valfritt). Andra kan gå med själva.</p> : null}
          <PersonSearch onPick={toggle} picked={members.map((m) => m.id)} />
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="spok" onClick={close}>Avbryt</Button>
            <Button type="submit" variant="primar" busy={busy} disabled={!name.trim() || (visibility === 'privat' && members.length === 0)}>Skapa grupp</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function VisibilityChoice({ value, onChange }: { value: 'privat' | 'offentlig'; onChange: (v: 'privat' | 'offentlig') => void }) {
  const opts = [
    { v: 'privat' as const, icon: Lock, label: 'Privat', text: 'Bara de som läggs till kan läsa.' },
    { v: 'offentlig' as const, icon: Globe, label: 'Offentlig', text: 'Alla verifierade medlemmar kan hitta gruppen och gå med själva.' },
  ];
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-medium">Vem kan gå med?</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {opts.map((o) => (
          <label key={o.v} className={cx('flex cursor-pointer gap-2.5 rounded-md border p-3', value === o.v ? 'border-natrium/60 bg-natrium/8' : 'border-linje hover:bg-upphojd')}>
            <input type="radio" name="synlighet" className="sr-only" checked={value === o.v} onChange={() => onChange(o.v)} />
            <o.icon size={17} className={cx('mt-0.5 shrink-0', value === o.v ? 'text-natrium' : 'text-dampad')} aria-hidden />
            <span><span className="block font-medium">{o.label}</span><span className="block text-sm text-dampad">{o.text}</span></span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Offentliga grupper som alla verifierade kan gå med i. */
function PublicGroups({ onJoined }: { onJoined: (id: string) => void }) {
  const { data, isLoading } = useQuery({ queryKey: ['offentliga-grupper'], queryFn: () => api<{ groups: PublicGroup[] }>('/conversations/public') });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  async function join(g: PublicGroup) {
    if (g.joined) { onJoined(g.id); return; }
    setBusy(g.id); setError(null);
    try { await api(`/conversations/${g.id}/join`, { method: 'POST' }); onJoined(g.id); }
    catch (e) { setError(e); } finally { setBusy(null); }
  }
  const groups = data?.groups ?? [];
  return (
    <div className="grid gap-3">
      <p className="text-sm text-dampad">När du går med ser du meddelanden från och med nu, inte det som skrevs tidigare.</p>
      <ul className="max-h-80 overflow-y-auto rounded-md border border-linje" aria-label="Offentliga grupper">
        {isLoading ? <li className="px-3 py-2 text-sm text-dampad">Hämtar …</li> : null}
        {!isLoading && groups.length === 0 ? <li className="px-3 py-3 text-sm text-dampad">Det finns inga offentliga grupper än.</li> : null}
        {groups.map((g) => (
          <li key={g.id} className="flex items-center gap-3 border-b border-linje px-3 py-2.5 last:border-b-0">
            <GroupAvatar emoji={g.avatarEmoji} color={g.avatarColor} size={34} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{g.name}</p>
              <p className="truncate text-sm text-dampad">{g.memberCount} {g.memberCount === 1 ? 'medlem' : 'medlemmar'}{g.description ? `. ${g.description}` : ''}</p>
            </div>
            <Button size="sm" variant={g.joined ? 'spok' : 'primar'} busy={busy === g.id} onClick={() => void join(g)} aria-label={g.joined ? `Öppna ${g.name}` : `Gå med i ${g.name}`}>
              {g.joined ? 'Öppna' : 'Gå med'}
            </Button>
          </li>
        ))}
      </ul>
      <ErrorBox error={error} />
    </div>
  );
}
