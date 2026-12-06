'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Pencil } from 'lucide-react';
import { api } from '@/lib/api';
import { useCan } from '@/lib/session';
import { dateTime } from '@/lib/text';
import { Button, Dialog, Empty, ErrorBox, PageHeader, cx } from '@/components/ui';
import { CompetitionForm } from '@/components/admin/CompetitionForm';
import { PaymentScannerButton } from '@/components/admin/PaymentScanner';
import {
  ENTRY_LABEL, STATUS_LABEL, competitionKey, competitionsKey, kr, mmss, useCompetition, useSecondsLeft,
  type Competition, type CompetitionStatus, type CrewEntry,
} from '@/lib/competitions';

export default function AdminCompetitionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const can = useCan();
  const { data, error } = useCompetition(id);
  const [edit, setEdit] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <p className="text-dampad">Laddar …</p>;
  const c = data.competition;
  return (
    <>
      <Link href="/admin/tavlingar" className="mb-4 inline-flex items-center gap-1.5 text-sm text-dampad hover:text-text"><ArrowLeft size={16} />Alla tävlingar</Link>
      <PageHeader title={c.name} description={c.description ?? undefined}
        actions={<>
          {can('competition.payments') ? <PaymentScannerButton /> : null}
          {can('competition.manage') ? <Button onClick={() => setEdit(true)}><Pencil size={16} />Ändra</Button> : null}
        </>} />
      <Stats c={c} />
      {can('competition.manage') ? <StatusControl c={c} /> : null}
      {can('competition.payments') ? <Entries id={c.id} /> : null}
      {edit ? (
        <EditCompetition c={c} onClose={() => setEdit(false)} />
      ) : null}
    </>
  );
}

function Stats({ c }: { c: Competition }) {
  const s = c.stats;
  const cell = (label: string, value: string | number, strong = false) => (
    <div>
      <dt className="text-sm text-dampad">{label}</dt>
      <dd className={strong ? 'rubrik text-[2rem] leading-tight text-natrium tabular-nums' : 'text-lg tabular-nums'}>{value}</dd>
    </div>
  );
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border border-linje bg-panel p-5 sm:grid-cols-4" data-testid="statistik">
      <div className="col-span-2">{cell('Prispott', kr(s.potOre), true)}</div>
      {cell('Inbetalt', kr(s.grossOre ?? 0))}
      {cell(`Serviceavgift (${c.serviceFeePercent} %)`, kr(s.feeOre ?? 0))}
      {cell('Buy-in', kr(c.buyInOre))}
      {cell('Betalda', s.paid)}
      {cell('Reserverade nu', s.reserved ?? 0)}
      {cell('Platser kvar', c.spotsLeft ?? 'Obegränsat')}
    </dl>
  );
}

function StatusControl({ c }: { c: Competition }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<CompetitionStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  async function set(status: CompetitionStatus) {
    if (status === 'avslutad' && !confirm('Avsluta tävlingen? Förarna ser den inte längre.')) return;
    setBusy(status); setError(null);
    try {
      await api(`/competitions/${c.id}`, { method: 'PATCH', body: { status } });
      await Promise.all([qc.invalidateQueries({ queryKey: competitionKey(c.id) }), qc.invalidateQueries({ queryKey: competitionsKey })]);
    } catch (e) { setError(e); } finally { setBusy(null); }
  }
  const options: { s: CompetitionStatus; label: string }[] = [
    { s: 'oppen', label: 'Öppna anmälan' }, { s: 'stangd', label: 'Stäng anmälan' }, { s: 'avslutad', label: 'Avsluta' },
  ];
  return (
    <section className="mt-6" aria-label="Status">
      <p className="text-sm text-dampad">Status: <span className="font-medium text-text">{STATUS_LABEL[c.status]}</span></p>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.filter((o) => o.s !== c.status).map((o) => (
          <Button key={o.s} size="sm" variant={o.s === 'avslutad' ? 'fara' : 'sekundar'} busy={busy === o.s} disabled={busy !== null} onClick={() => set(o.s)}>{o.label}</Button>
        ))}
      </div>
      <div className="mt-2"><ErrorBox error={error} /></div>
    </section>
  );
}

function EditCompetition({ c, onClose }: { c: Competition; onClose: () => void }) {
  const qc = useQueryClient();
  const locked = c.stats.paid > 0;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }} title="Ändra event">
      <CompetitionForm initial={c} locked={locked} submitLabel="Spara ändringar" onSubmit={async (v) => {
        const { buyIn, ...rest } = v;
        await api(`/competitions/${c.id}`, { method: 'PATCH', body: locked ? rest : { ...rest, buyIn } });
        await Promise.all([qc.invalidateQueries({ queryKey: competitionKey(c.id) }), qc.invalidateQueries({ queryKey: competitionsKey })]);
        onClose();
      }} />
    </Dialog>
  );
}

const ENTRY_COLOR: Record<string, string> = { betald: 'text-gront', reserverad: 'text-natrium', nekad: 'text-brom' };

function Entries({ id }: { id: string }) {
  const { data, error } = useQuery({
    queryKey: ['tavling-deltagare', id],
    queryFn: () => api<{ entries: CrewEntry[] }>(`/competitions/${id}/entries`),
    refetchInterval: 15_000,
  });
  const [showAll, setShowAll] = useState(false);
  const entries = data?.entries ?? [];
  const visible = showAll ? entries : entries.filter((e) => e.status === 'betald' || e.status === 'reserverad');
  return (
    <section className="mt-8" aria-labelledby="deltagare">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="deltagare" className="rubrik text-lg">Förare</h2>
        <label className="flex items-center gap-2 text-sm text-dampad">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="accent-[var(--c-natrium)]" />
          Visa även nekade, utgångna och släppta
        </label>
      </div>
      <ErrorBox error={error} />
      {data && visible.length === 0 ? <Empty>Inga förare ännu.</Empty> : null}
      {visible.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-linje">
          <table className="w-full min-w-[40rem] text-left text-[0.93rem]">
            <thead className="border-b border-linje text-sm text-dampad">
              <tr><th className="px-4 py-2 font-medium">Förare</th><th className="px-4 py-2 font-medium">Bil</th><th className="px-4 py-2 font-medium">Reg.nr</th><th className="px-4 py-2 font-medium">Status</th><th className="px-4 py-2 font-medium">Avgjord av</th></tr>
            </thead>
            <tbody className="divide-y divide-linje">
              {visible.map((e) => (
                <tr key={e.id}>
                  <td className="px-4 py-2.5">{e.displayName} <span className="text-svag">@{e.username}</span></td>
                  <td className="px-4 py-2.5">{e.carMake} {e.carModel}</td>
                  <td className="px-4 py-2.5 font-semibold tracking-wider">{e.regPlate}</td>
                  <td className={cx('px-4 py-2.5', ENTRY_COLOR[e.status] ?? 'text-svag')}>
                    {e.status === 'reserverad' ? <Countdown until={e.reservedUntil} /> : ENTRY_LABEL[e.status]}
                  </td>
                  <td className="px-4 py-2.5 text-dampad">{e.decidedByName ? `${e.decidedByName}, ${dateTime(e.decidedAt!)}` : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function Countdown({ until }: { until: string }) {
  const left = useSecondsLeft(until);
  return <>{left > 0 ? <>Reserverad, <span className="tabular-nums">{mmss(left)}</span></> : ENTRY_LABEL.utgangen}</>;
}
