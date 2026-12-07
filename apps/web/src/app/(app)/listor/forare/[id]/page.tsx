'use client';
import { use, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, Lock, Pencil } from 'lucide-react';
import { DRIVER_STATUS } from '@tm/shared';
import { useCan } from '@/lib/session';
import { KEYS, useDriver, useListMutation, type DriverStatus } from '@/lib/lists';
import { Avatar, Button, Empty, ErrorBox, Textarea } from '@/components/ui';
import { ListShell, Select, Status } from '@/components/lists/parts';
import { DriverDialog } from '@/components/lists/dialogs';

const timeFmt = new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export default function DriverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const can = useCan();
  const manage = can('driver.registry.manage');
  const sensitive = can('driver.sensitive.read');
  const { data, isLoading, error } = useDriver(id);
  const mutate = useListMutation(KEYS.drivers);
  const [editing, setEditing] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  if (isLoading) return <ListShell><p className="text-dampad">Laddar …</p></ListShell>;
  if (error || !data) return <ListShell><Empty>Föraren finns inte i registret, eller så har du inte tillgång till det.</Empty></ListShell>;
  const { driver: d, notes, stats } = data;

  return (
    <ListShell>
      <Link href="/listor/forare" className="mb-4 inline-flex items-center gap-1.5 text-sm text-dampad hover:text-text"><ArrowLeft size={16} />Förarregistret</Link>
      <header className="flex flex-wrap items-center gap-4">
        <Avatar name={d.alias} size={52} />
        <div className="min-w-0 flex-1">
          <h1 className="rubrik text-[1.6rem] leading-tight">{d.alias}</h1>
          <p className="text-dampad">{d.vehicle} {d.vehicleModel}</p>
        </div>
        {manage ? (
          <div className="flex items-center gap-2">
            <Select label="Förarens status" value={d.status} options={DRIVER_STATUS}
              onChange={async (v: DriverStatus) => { setActionError(null); try { await mutate(`/lists/drivers/${id}`, 'PATCH', { status: v }); } catch (e) { setActionError(e); } }} />
            <Button variant="sekundar" onClick={() => setEditing(true)}><Pencil size={15} />Ändra</Button>
          </div>
        ) : <Status value={d.status} label={DRIVER_STATUS[d.status]} />}
      </header>
      <div className="mt-4"><ErrorBox error={actionError} /></div>

      <dl className="mt-6 grid gap-x-6 gap-y-3 rounded-lg border border-linje bg-panel p-4 text-sm sm:grid-cols-2">
        <div><dt className="text-dampad">Kvällar</dt><dd className="tabular-nums">{stats.evenings}</dd></div>
        <div><dt className="text-dampad">Aktiva säsonger</dt><dd className="tabular-nums">{stats.seasons}</dd></div>
        {sensitive ? (
          <>
            <div><dt className="inline-flex items-center gap-1 text-dampad"><Lock size={12} aria-hidden />Registreringsnummer</dt><dd className="font-mono">{d.regNumber ?? 'Saknas'}</dd></div>
            <div><dt className="inline-flex items-center gap-1 text-dampad"><Lock size={12} aria-hidden />Kontakt</dt><dd>{d.contact ?? 'Saknas'}</dd></div>
          </>
        ) : null}
      </dl>

      {notes ? <Notes driverId={id} notes={notes} canWrite={manage} /> : null}
      {manage ? <DriverDialog key={d.updatedAt} open={editing} onOpenChange={setEditing} driver={d} /> : null}
    </ListShell>
  );
}

/** Interna anteckningar: krypterade i vila, går inte att ändra eller ta bort i efterhand. */
function Notes({ driverId, notes, canWrite }: { driverId: string; notes: { id: number; body: string; createdAt: string; author: string }[]; canWrite: boolean }) {
  const mutate = useListMutation(KEYS.drivers);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true); setError(null);
    try { await mutate(`/lists/drivers/${driverId}/notes`, 'POST', { body }); setBody(''); } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <section className="mt-8" aria-labelledby="anteckningar">
      <h2 id="anteckningar" className="rubrik flex items-center gap-2 text-lg"><Lock size={15} className="text-dampad" aria-hidden />Interna anteckningar</h2>
      <p className="mt-1 text-sm text-dampad">Syns bara för administratörer. Anteckningar kan inte ändras eller tas bort.</p>
      {canWrite ? (
        <form onSubmit={(e) => void submit(e)} className="mt-3 grid gap-2">
          <label htmlFor="ny-anteckning" className="sr-only">Ny anteckning</label>
          <Textarea id="ny-anteckning" rows={2} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Skriv en anteckning" />
          <ErrorBox error={error} />
          <Button type="submit" variant="sekundar" className="justify-self-end" busy={busy} disabled={!body.trim()}>Spara anteckning</Button>
        </form>
      ) : null}
      {notes.length === 0 ? <p className="mt-3 text-sm text-svag">Inga anteckningar.</p> : (
        <ol className="mt-4 grid gap-3">
          {notes.map((n) => (
            <li key={n.id} className="rounded-md border border-linje bg-panel px-3 py-2.5">
              <p className="whitespace-pre-wrap">{n.body}</p>
              <p className="mt-1 text-xs text-svag">{n.author}, {timeFmt.format(new Date(n.createdAt))}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
