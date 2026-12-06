'use client';
import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Users, Search, X, Check } from 'lucide-react';
import { api } from '@/lib/api';
import { useCan } from '@/lib/session';
import { useUnread } from '@/lib/chat/context';
import { Avatar, Button, Dialog, ErrorBox, Field, Input, Textarea, cx } from '@/components/ui';

export interface ConversationMember { userId: string; displayName: string; username: string; matrixUserId: string | null; isOwner: boolean }
export interface Conversation {
  id: string; kind: 'dm' | 'privat_grupp'; title: string; name: string; description: string | null;
  matrixRoomId: string | null; isOwner: boolean; members: ConversationMember[];
}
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
      <ul className="grid gap-px">
        {list.map((c) => {
          const active = path === `/samtal/${c.id}`;
          return (
            <li key={c.id}>
              <Link
                href={`/samtal/${c.id}`} onClick={onNavigate} aria-current={active ? 'page' : undefined}
                className={cx('flex h-8 items-center gap-2 rounded-md px-2 text-[0.95rem]', active ? 'aktiv-kanal' : 'text-dampad hover:bg-upphojd/60 hover:text-text')}
              >
                {c.kind === 'dm' ? <Avatar name={c.title} size={20} /> : <Users size={16} className="shrink-0 opacity-70" aria-hidden />}
                <span className="truncate">{c.title}</span>
                <Unread roomId={c.matrixRoomId} active={active} />
              </Link>
            </li>
          );
        })}
      </ul>
      <NewConversationDialog open={creating} onOpenChange={setCreating} onDone={onNavigate} />
    </section>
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
  const [mode, setMode] = useState<'dm' | 'grupp'>(can('dm.send') ? 'dm' : 'grupp');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [members, setMembers] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const close = () => { onOpenChange(false); setName(''); setDescription(''); setMembers([]); setError(null); };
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
      const r = await api<{ id: string }>('/conversations/groups', { method: 'POST', body: { name, description: description || null, memberIds: members.map((m) => m.id) } });
      await go(r.id);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  const toggle = (p: Person) => setMembers((m) => (m.some((x) => x.id === p.id) ? m.filter((x) => x.id !== p.id) : [...m, p]));

  return (
    <Dialog open={open} onOpenChange={(v) => (v ? onOpenChange(true) : close())} title="Nytt meddelande" description="Allt du skriver krypteras på din enhet.">
      {can('dm.send') && can('group.create_private') ? (
        <div className="mb-4 flex gap-1 rounded-md bg-asfalt p-1" role="tablist">
          {(['dm', 'grupp'] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
              className={cx('flex-1 rounded px-3 py-1.5 text-sm', mode === m ? 'bg-upphojd font-medium text-text' : 'text-dampad hover:text-text')}>
              {m === 'dm' ? 'Direktmeddelande' : 'Ny grupp'}
            </button>
          ))}
        </div>
      ) : null}
      {mode === 'dm' ? (
        <div className="grid gap-3">
          <PersonSearch onPick={(p) => !busy && void startDm(p)} />
          <ErrorBox error={error} />
        </div>
      ) : (
        <form method="post" onSubmit={createGroup} className="grid gap-4">
          <Field label="Gruppens namn">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />}</Field>
          <Field label="Beskrivning (valfritt)">{(id) => <Textarea id={id} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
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
          <PersonSearch onPick={toggle} picked={members.map((m) => m.id)} />
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="spok" onClick={close}>Avbryt</Button>
            <Button type="submit" variant="primar" busy={busy} disabled={!name.trim() || members.length === 0}>Skapa grupp</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
