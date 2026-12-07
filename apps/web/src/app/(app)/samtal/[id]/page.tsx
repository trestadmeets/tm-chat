'use client';
import { use, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Settings, Users, LogOut, UserMinus, Crown, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { useCan, useSession } from '@/lib/session';
import { useRoom } from '@/lib/chat/context';
import { ChatState } from '@/components/chat/ChatState';
import { RoomView } from '@/components/chat/RoomView';
import { PersonSearch, useConversations, type Conversation, type Person } from '@/components/chat/Conversations';
import { Avatar, Button, Dialog, Empty, ErrorBox, Field, Input, Textarea } from '@/components/ui';

export default function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, isLoading } = useConversations();
  const c = data?.conversations.find((x) => x.id === id);
  const room = useRoom(c?.matrixRoomId);
  const [settings, setSettings] = useState(false);
  const [search, setSearch] = useState(false);

  if (isLoading) return <p className="p-6 text-dampad">Laddar …</p>;
  if (!c) return <div className="p-6"><Empty>Samtalet finns inte, eller så är du inte med i det längre.</Empty></div>;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-linje px-5">
        {c.kind === 'dm' ? <Avatar name={c.title} size={26} /> : <Users size={19} className="text-dampad" aria-hidden />}
        <h1 className="rubrik truncate">{c.title}</h1>
        {c.kind === 'privat_grupp' ? (
          <>
            <span className="hidden text-sm text-dampad sm:inline">{c.members.length} medlemmar</span>
          </>
        ) : null}
        <Button size="sm" variant="spok" className="ml-auto" onClick={() => setSearch((v) => !v)} aria-pressed={search}><Search size={15} />Sök</Button>
        {c.kind === 'privat_grupp' ? <Button size="sm" variant="spok" onClick={() => setSettings(true)}><Settings size={15} />Gruppen</Button> : null}
      </header>
      <ChatState waitingForRoom={!room} roomLabel="samtalet">
        {room ? (
          <RoomView
            room={room} canWrite canModerate={c.kind === 'privat_grupp' && c.isOwner} searchOpen={search} onSearchClose={() => setSearch(false)}
            emptyText={c.kind === 'dm' ? `Skriv något till ${c.title}. Bara ni två kan läsa det.` : 'Inga meddelanden än. Bara gruppens medlemmar kan läsa det som skrivs här.'}
          />
        ) : null}
      </ChatState>
      {c.kind === 'privat_grupp' ? <GroupSettings c={c} open={settings} onOpenChange={setSettings} /> : null}
    </div>
  );
}

function GroupSettings({ c, open, onOpenChange }: { c: Conversation; open: boolean; onOpenChange: (v: boolean) => void }) {
  const s = useSession();
  const can = useCan();
  const qc = useQueryClient();
  const router = useRouter();
  const manage = c.isOwner || can('group.manage');
  const [name, setName] = useState(c.name);
  const [description, setDescription] = useState(c.description ?? '');
  const [adding, setAdding] = useState<Person[]>([]);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setError(null);
    try { await fn(); await qc.invalidateQueries({ queryKey: ['samtal'] }); } catch (e) { setError(e); } finally { setBusy(null); }
  }
  const save = (e: React.FormEvent) => { e.preventDefault(); void run('spara', () => api(`/conversations/${c.id}`, { method: 'PATCH', body: { name, description: description || null } })); };
  const add = () => run('lagg-till', async () => { await api(`/conversations/${c.id}/members`, { method: 'POST', body: { userIds: adding.map((p) => p.id) } }); setAdding([]); });
  const remove = (userId: string) => run(`ta-bort-${userId}`, () => api(`/conversations/${c.id}/members/${userId}`, { method: 'DELETE' }));
  const leave = () => run('lamna', async () => {
    await api(`/conversations/${c.id}/members/${s.user.id}`, { method: 'DELETE' });
    onOpenChange(false); router.replace('/');
  });
  const toggle = (p: Person) => setAdding((a) => (a.some((x) => x.id === p.id) ? a.filter((x) => x.id !== p.id) : [...a, p]));

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={c.name} description={manage ? 'Du är ägare och kan ändra gruppen.' : 'Bara gruppens ägare kan ändra namn och medlemmar.'}>
      <div className="grid max-h-[70vh] gap-6 overflow-y-auto pr-1">
        {manage ? (
          <form method="post" onSubmit={save} className="grid gap-3">
            <Field label="Namn">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />}</Field>
            <Field label="Beskrivning">{(id) => <Textarea id={id} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
            <div><Button type="submit" size="sm" busy={busy === 'spara'} disabled={name === c.name && description === (c.description ?? '')}>Spara</Button></div>
          </form>
        ) : c.description ? <p className="text-dampad">{c.description}</p> : null}

        <section>
          <h3 className="mb-2 font-semibold">Medlemmar</h3>
          <ul className="grid gap-1">
            {c.members.map((m) => (
              <li key={m.userId} className="flex items-center gap-3 rounded-md px-1 py-1.5">
                <Avatar name={m.displayName} size={28} />
                <span className="min-w-0 flex-1 truncate">{m.displayName}{m.userId === s.user.id ? <span className="text-dampad"> (du)</span> : null}</span>
                {m.isOwner ? <span className="inline-flex items-center gap-1 text-sm text-natrium"><Crown size={14} />Ägare</span> : null}
                {manage && m.userId !== s.user.id ? (
                  <Button size="sm" variant="spok" busy={busy === `ta-bort-${m.userId}`} onClick={() => remove(m.userId)} aria-label={`Ta bort ${m.displayName}`}><UserMinus size={15} /></Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>

        {manage ? (
          <section className="grid gap-2">
            <h3 className="font-semibold">Lägg till</h3>
            <PersonSearch onPick={toggle} exclude={c.members.map((m) => m.userId)} picked={adding.map((p) => p.id)} />
            <div><Button size="sm" variant="primar" disabled={!adding.length} busy={busy === 'lagg-till'} onClick={add}>Lägg till {adding.length || ''}</Button></div>
            <p className="text-sm text-dampad">Nya medlemmar kan inte läsa det som skrevs innan de lades till.</p>
          </section>
        ) : null}

        <ErrorBox error={error} />
        <div className="border-t border-linje pt-4">
          {!confirmLeave ? (
            <Button variant="fara" size="sm" onClick={() => setConfirmLeave(true)}><LogOut size={15} />Lämna gruppen</Button>
          ) : (
            <div className="grid gap-2">
              <p>Du slutar få meddelanden från gruppen och kan inte gå med igen utan att ägaren lägger till dig.</p>
              <div className="flex gap-2">
                <Button size="sm" variant="spok" onClick={() => setConfirmLeave(false)}>Avbryt</Button>
                <Button size="sm" variant="fara" busy={busy === 'lamna'} onClick={leave}>Lämna</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
