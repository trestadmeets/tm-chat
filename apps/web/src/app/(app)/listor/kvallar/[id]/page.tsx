'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Lock, Pencil, UserPlus } from 'lucide-react';
import { EVENING_PART, EVENING_PARTICIPANT_STATUS, EVENING_STATUS } from '@tm/shared';
import { useCan } from '@/lib/session';
import { KEYS, longDate, whenLabel, useEvening, useListMutation, type EveningParticipant, type EveningPart, type EveningParticipantStatus, type EveningStatus, type ListPerson } from '@/lib/lists';
import { Avatar, Button, Dialog, Empty, ErrorBox } from '@/components/ui';
import { ListShell, PersonPicker, RemoveButton, Select, Status } from '@/components/lists/parts';
import { EveningDialog } from '@/components/lists/dialogs';
import { EveningAnnouncements } from '@/components/lists/Announcements';

export default function EveningPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const can = useCan();
  const manage = can('evening.manage');
  const { data, isLoading, error } = useEvening(id);
  const mutate = useListMutation(KEYS.evenings);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>) => { setActionError(null); try { await fn(); } catch (e) { setActionError(e); } };

  if (isLoading) return <ListShell><p className="text-dampad">Laddar …</p></ListShell>;
  if (error || !data) return <ListShell><Empty>Kvällen finns inte, eller så har du inte tillgång till kvällslistan.</Empty></ListShell>;
  const { evening: e, participants } = data;
  const drivers = participants.filter((p) => p.part === 'forare');
  const others = participants.filter((p) => p.part === 'publik');

  return (
    <ListShell>
      <Link href="/listor/kvallar" className="mb-4 inline-flex items-center gap-1.5 text-sm text-dampad hover:text-text"><ArrowLeft size={16} />Kvällslistan</Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-dampad first-letter:uppercase">{longDate(e.date)}, kl. {e.startsAt}</p>
          <h1 className="rubrik mt-0.5 text-[1.6rem] leading-tight">{e.title}</h1>
          <p className="mt-1 text-sm text-svag">
            {e.audienceCleared ? 'Publiken har rensats från listan.' : `Publiken tas bort från listan ${whenLabel(e.clearsAt)}.`}
          </p>
          {e.description ? <p className="mt-2 max-w-[65ch] whitespace-pre-wrap text-dampad">{e.description}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {manage ? (
            <>
              <Select label="Kvällens status" value={e.status} options={EVENING_STATUS}
                onChange={(v: EveningStatus) => void run(() => mutate(`/lists/evenings/${id}`, 'PATCH', { status: v }))} />
              <Button variant="sekundar" onClick={() => setEditing(true)}><Pencil size={15} />Ändra</Button>
            </>
          ) : <Status value={e.status} label={EVENING_STATUS[e.status]} />}
        </div>
      </header>

      {manage && e.internalNote ? (
        <aside className="mt-5 rounded-md border border-linje bg-panel px-4 py-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-dampad"><Lock size={12} aria-hidden />Intern anteckning, bara för administratörer</p>
          <p className="mt-1 whitespace-pre-wrap">{e.internalNote}</p>
        </aside>
      ) : null}

      <div className="mt-4"><ErrorBox error={actionError} /></div>

      <div className="mt-6 flex items-center justify-between">
        <h2 className="rubrik text-lg">Med på kvällen</h2>
        {manage ? <Button variant="sekundar" onClick={() => setAdding(true)}><UserPlus size={15} />Lägg till</Button> : null}
      </div>
      {participants.length === 0 ? <div className="mt-3"><Empty>Ingen är tillagd än.{manage ? ' Bara administratörer lägger till personer.' : ''}</Empty></div> : null}
      {drivers.length ? <Group title="Förare" rows={drivers} manage={manage} eveningId={id} run={run} /> : null}
      {others.length ? <Group title="Publik" rows={others} manage={manage} eveningId={id} run={run} /> : null}

      {manage ? <EveningAnnouncements eveningId={id} open={e.status !== 'installd' && !e.audienceCleared} /> : null}

      {manage ? (
        <>
          <EveningDialog key={e.updatedAt} open={editing} onOpenChange={setEditing} evening={e} />
          <AddParticipant key={adding ? 'oppen' : 'stangd'} open={adding} onOpenChange={setAdding} eveningId={id} exclude={participants.map((p) => p.userId)} />
        </>
      ) : null}
    </ListShell>
  );
}

function Group({ title, rows, manage, eveningId, run }: {
  title: string; rows: EveningParticipant[]; manage: boolean; eveningId: string; run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const mutate = useListMutation(KEYS.evenings);
  const path = (p: EveningParticipant) => `/lists/evenings/${eveningId}/participants/${p.userId}`;
  return (
    <section className="mt-5" aria-label={title}>
      <h3 className="mb-2 text-sm font-semibold text-dampad">{title} ({rows.length})</h3>
      <ul className="divide-y divide-linje rounded-lg border border-linje bg-panel">
        {rows.map((p) => (
          <li key={p.userId} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
            <Avatar name={p.alias} size={30} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{p.alias}</p>
              {p.car || p.note ? <p className="truncate text-sm text-dampad">{[p.car, p.note].filter(Boolean).join('. ')}</p> : null}
            </div>
            {manage ? (
              <div className="flex flex-wrap items-center gap-2">
                <Select label={`Roll för ${p.alias}`} value={p.part} options={EVENING_PART}
                  onChange={(v: EveningPart) => void run(() => mutate(path(p), 'PATCH', { part: v }))} />
                <Select label={`Status för ${p.alias}`} value={p.status} options={EVENING_PARTICIPANT_STATUS}
                  onChange={(v: EveningParticipantStatus) => void run(() => mutate(path(p), 'PATCH', { status: v }))} />
                <RemoveButton label={`Ta bort ${p.alias}`} onConfirm={() => run(() => mutate(path(p), 'DELETE'))} />
              </div>
            ) : <Status value={p.status} label={EVENING_PARTICIPANT_STATUS[p.status]} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function AddParticipant({ open, onOpenChange, eveningId, exclude }: { open: boolean; onOpenChange: (v: boolean) => void; eveningId: string; exclude: string[] }) {
  const mutate = useListMutation(KEYS.evenings);
  const [part, setPart] = useState<EveningPart>('publik');
  const [status, setStatus] = useState<EveningParticipantStatus>('anmald_av_admin');
  const [error, setError] = useState<unknown>(null);
  async function pick(p: ListPerson) {
    setError(null);
    try {
      await mutate(`/lists/evenings/${eveningId}/participants`, 'POST', { userId: p.id, part, status });
      onOpenChange(false);
    } catch (e) { setError(e); }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Lägg till på kvällen" description="Bara verifierade personer kan läggas till. Du kan inte lägga till dig själv.">
      <div className="grid gap-3">
        <div className="flex flex-wrap gap-2">
          <Select label="Roll på kvällen" value={part} options={EVENING_PART} onChange={setPart} />
          <Select label="Status" value={status} options={EVENING_PARTICIPANT_STATUS} onChange={setStatus} />
        </div>
        <PersonPicker onPick={(p) => void pick(p)} exclude={exclude} disabled={(p) => (part === 'forare' && !p.isDriver ? 'Inte förare' : null)} />
        <ErrorBox error={error} />
      </div>
    </Dialog>
  );
}
