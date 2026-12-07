'use client';
import { use, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Settings, LogOut, UserMinus, Crown, Search, Globe, Check, X, Hourglass } from 'lucide-react';
import { GROUP_EMOJIS, GROUP_COLORS } from '@tm/shared';
import { api } from '@/lib/api';
import { useCan, useSession } from '@/lib/session';
import { useChatClient, useRoom } from '@/lib/chat/context';
import { ChatState } from '@/components/chat/ChatState';
import { RoomView } from '@/components/chat/RoomView';
import { PersonSearch, VisibilityChoice, isGroup, useConversations, type Conversation, type Person } from '@/components/chat/Conversations';
import { GroupAvatar, GROUP_COLOR_LABEL, GROUP_COLOR_VALUE } from '@/components/chat/GroupAvatar';
import { Avatar, Button, Dialog, Empty, ErrorBox, Field, Input, Textarea } from '@/components/ui';

export default function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, isLoading } = useConversations();
  const c = data?.conversations.find((x) => x.id === id);
  const room = useRoom(c?.matrixRoomId);
  const me = useSession().user.id;
  const client = useChatClient();
  const [settings, setSettings] = useState(false);
  const [search, setSearch] = useState(false);

  if (isLoading) return <p className="p-6 text-dampad">Laddar …</p>;
  if (!c) return <div className="p-6"><Empty>Samtalet finns inte, eller så är du inte med i det längre.</Empty></div>;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-linje px-5">
        {c.kind === 'dm' ? <Avatar name={c.title} size={26} /> : <GroupAvatar emoji={c.avatarEmoji} color={c.avatarColor} size={28} />}
        <h1 className="rubrik truncate">{c.title}</h1>
        {isGroup(c) ? (
          <>
            {c.kind === 'offentlig_grupp' ? <span className="inline-flex shrink-0 items-center gap-1 text-sm text-dampad"><Globe size={14} />Offentlig</span> : null}
            <span className="hidden text-sm text-dampad sm:inline">{c.members.length} {c.members.length === 1 ? 'medlem' : 'medlemmar'}</span>
          </>
        ) : null}
        <Button size="sm" variant="spok" className="ml-auto" onClick={() => setSearch((v) => !v)} aria-pressed={search}><Search size={15} />Sök</Button>
        {isGroup(c) ? <Button size="sm" variant="spok" onClick={() => setSettings(true)}><Settings size={15} />Gruppen</Button> : null}
      </header>
      <ChatState waitingForRoom={!room} roomLabel="samtalet">
        {room ? (
          <RoomView
            room={room} channelId={c.id} leakGuard={c.kind === 'dm' ? 'dm' : 'grupp'} canWrite={!c.request} canModerate={isGroup(c) && c.isOwner} searchOpen={search} onSearchClose={() => setSearch(false)}
            readReceipts={!c.request}
            dmTo={dmPartner(c, me, client?.getDomain() ?? null)}
            footer={c.request ? <RequestBar c={c} /> : undefined}
            notice={c.awaitingReply ? (
              <p className="mx-3 mb-2 flex items-start gap-2 rounded-md border border-linje bg-panel px-3 py-2 text-sm text-dampad sm:mx-5">
                <Hourglass size={15} className="mt-0.5 shrink-0 text-natrium" aria-hidden />
                {c.title} har inte svarat på din meddelandeförfrågan än. Hen ser det du skriver och kan godkänna eller avböja.
              </p>
            ) : undefined}
            emptyText={c.kind === 'dm' ? `Skriv något till ${c.title}. Bara ni två kan läsa det.` : 'Inga meddelanden än. Bara gruppens medlemmar kan läsa det som skrivs här.'}
          />
        ) : null}
      </ChatState>
      {c.request && !room ? <RequestBar c={c} /> : null}
      {isGroup(c) ? <GroupSettings c={c} open={settings} onOpenChange={setSettings} /> : null}
    </div>
  );
}

/** Den andra i ett DM. Har hen aldrig loggat in i chatten har hen inget Matrix-id än; det blir då tm-<id>. */
function dmPartner(c: Conversation, me: string, domain: string | null) {
  if (c.kind !== 'dm') return null;
  const other = c.members.find((m) => m.userId !== me);
  const mxid = other?.matrixUserId ?? (other && domain ? `@tm-${other.userId}:${domain}` : null);
  return mxid ? { mxid, name: c.title } : null;
}

/** Mottagaren av en ny meddelandeförfrågan: godkänn eller avböj. */
function RequestBar({ c }: { c: Conversation }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [busy, setBusy] = useState<'ja' | 'nej' | null>(null);
  const [error, setError] = useState<unknown>(null);
  async function answer(yes: boolean) {
    setBusy(yes ? 'ja' : 'nej'); setError(null);
    try {
      await api(`/conversations/${c.id}/${yes ? 'accept' : 'decline'}`, { method: 'POST' });
      await qc.invalidateQueries({ queryKey: ['samtal'] });
      if (!yes) router.replace('/');
    } catch (e) { setError(e); } finally { setBusy(null); }
  }
  return (
    <section aria-label="Meddelandeförfrågan" className="mx-3 mb-3 grid gap-3 rounded-lg border border-natrium/50 bg-panel px-4 py-3.5 sm:mx-5">
      <div>
        <p className="font-semibold">{c.title} vill skriva till dig</p>
        <p className="text-sm text-dampad">
          Godkänner du kan ni skriva till varandra, och det som redan skrivits finns kvar. Avböjer du försvinner samtalet för er båda.{' '}
          {c.title} ser inte att du har läst förfrågan.
        </p>
      </div>
      <ErrorBox error={error} />
      <div className="flex flex-wrap gap-2">
        <Button variant="primar" busy={busy === 'ja'} disabled={busy !== null} onClick={() => void answer(true)}><Check size={16} />Godkänn</Button>
        <Button variant="spok" busy={busy === 'nej'} disabled={busy !== null} onClick={() => void answer(false)}><X size={16} />Avböj</Button>
      </div>
    </section>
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
  const setLook = (body: { avatarEmoji?: string | null; avatarColor?: string | null }) => run('bild', () => api(`/conversations/${c.id}`, { method: 'PATCH', body }));
  const mayPublish = can('group.create_public') || can('group.manage') || c.kind === 'offentlig_grupp';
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

        {manage ? (
          <section className="grid gap-2.5">
            <h3 className="font-semibold">Gruppbild</h3>
            <p className="-mt-1.5 text-sm text-dampad">En symbol och en färg. Foton används inte, eftersom gruppbilden inte kan krypteras och skulle kunna avslöja vilka som är med.</p>
            <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Symbol">
              {GROUP_EMOJIS.map((e) => (
                <button key={e} type="button" role="radio" aria-checked={c.avatarEmoji === e} aria-label={`Symbol ${e}`} disabled={busy === 'bild'}
                  onClick={() => setLook({ avatarEmoji: c.avatarEmoji === e ? null : e, avatarColor: c.avatarColor ?? 'natrium' })}
                  className={`grid size-9 place-items-center rounded-md border text-lg ${c.avatarEmoji === e ? 'border-natrium bg-natrium/12' : 'border-transparent hover:bg-upphojd'}`}>
                  {e}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Färg">
              {GROUP_COLORS.map((col) => (
                <button key={col} type="button" role="radio" aria-checked={c.avatarColor === col} aria-label={`Färg ${GROUP_COLOR_LABEL[col]}`} title={GROUP_COLOR_LABEL[col]} disabled={busy === 'bild'}
                  onClick={() => setLook({ avatarColor: col })}
                  className={`size-7 rounded-full border-2 ${c.avatarColor === col ? 'border-text' : 'border-transparent'}`}
                  style={{ background: GROUP_COLOR_VALUE[col] }} />
              ))}
            </div>
          </section>
        ) : null}

        {manage && mayPublish ? (
          <section className="grid gap-2">
            <VisibilityChoice value={c.kind === 'offentlig_grupp' ? 'offentlig' : 'privat'}
              onChange={(v) => void run('synlighet', () => api(`/conversations/${c.id}`, { method: 'PATCH', body: { visibility: v } }))} />
            {c.kind === 'offentlig_grupp' && !can('group.create_public') && !can('group.manage') ? <p className="text-sm text-dampad">Gör du gruppen privat kan du inte göra den offentlig igen.</p> : null}
          </section>
        ) : null}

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
              <p>{c.kind === 'offentlig_grupp'
                ? 'Du slutar få meddelanden från gruppen. Du kan gå med igen under Hitta grupper, men ser då inte det som skrevs medan du var borta.'
                : 'Du slutar få meddelanden från gruppen och kan inte gå med igen utan att ägaren lägger till dig.'}</p>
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
