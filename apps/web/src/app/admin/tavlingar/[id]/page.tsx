'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, MapPin, Pencil, Shuffle, Undo2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useCan } from '@/lib/session';
import { dateTime } from '@/lib/text';
import { Button, Dialog, Empty, ErrorBox, PageHeader, cx } from '@/components/ui';
import { POINTS_PER_WIN } from '@tm/shared';
import { CompetitionBoard } from '@/components/CompetitionBoard';
import { CompetitionForm } from '@/components/admin/CompetitionForm';
import { PaymentScannerButton } from '@/components/admin/PaymentScanner';
import { History as ReleaseHistory, LocationDialog, LocationPicker, ReleaseDialog } from '@/components/race/ReleaseTools';
import type { RaceLocation } from '@/lib/race';
import {
  ENTRY_LABEL, FORMAT_LABEL, STATUS_LABEL, boardKey, competitionKey, competitionsKey, kr, mmss, useBoard, useCompetition, useSecondsLeft,
  type Board, type Competition, type CompetitionStatus, type CrewEntry, type Match,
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
      <PageHeader title={c.name} description={`${FORMAT_LABEL[c.format]}${c.description ? `. ${c.description}` : ''}`}
        actions={<>
          {can('competition.payments') ? <PaymentScannerButton /> : null}
          {can('competition.manage') ? <Button onClick={() => setEdit(true)}><Pencil size={16} />Ändra</Button> : null}
        </>} />
      <Stats c={c} />
      {can('competition.manage') ? <StatusControl c={c} /> : null}
      {can('race.manage') && c.status !== 'avslutad' ? <Places c={c} /> : null}
      <Heats c={c} />
      {can('competition.payments') ? <Entries id={c.id} /> : null}
      {edit ? (
        <EditCompetition c={c} onClose={() => setEdit(false)} />
      ) : null}
    </>
  );
}

/** Platsutskick för tävlingen. De visas bara i tävlingens infokanal. */
function Places({ c }: { c: Competition }) {
  const [step, setStep] = useState<'valj' | 'ny' | RaceLocation | null>(null);
  const [editing, setEditing] = useState<RaceLocation | null>(null);
  const target = { id: c.id, name: c.name, infoToDrivers: c.infoToDrivers, infoToPublic: c.infoToPublic };
  return (
    <section className="mt-8" aria-labelledby="platser-rubrik">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="platser-rubrik" className="rubrik text-lg">Platsutskick</h2>
        <Button onClick={() => setStep('valj')}><MapPin size={16} />Ny plats</Button>
      </div>
      <p className="mt-1 max-w-[65ch] text-sm text-dampad">
        Platsen visas överst i tävlingskanalen, precis som i Förarlista. Den går inte ut i de andra listorna.
      </p>
      <ReleaseHistory competition={c.id} />
      {step === 'valj' ? (
        <Dialog open onOpenChange={(v) => { if (!v) setStep(null); }} title="Ny plats" description={`Välj en plats att släppa i ${c.name}.`}>
          <LocationPicker onPick={(l) => setStep(l)} onNew={() => setStep('ny')} />
        </Dialog>
      ) : null}
      {step === 'ny' ? <LocationDialog onClose={() => setStep('valj')} /> : null}
      {step && typeof step === 'object' ? (
        <ReleaseDialog key={step.id} location={step} competition={target} onClose={() => setStep(null)} onEdit={() => { setEditing(step); setStep(null); }} />
      ) : null}
      {editing ? <LocationDialog key={editing.id} location={editing} onClose={() => { setEditing(null); setStep('valj'); }} /> : null}
    </section>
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
  const { data: board } = useBoard(c.id);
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
        {options.filter((o) => o.s !== c.status && !(o.s === 'oppen' && board?.drawn)).map((o) => (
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
  const { data: board } = useBoard(c.id);
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }} title="Ändra event">
      <CompetitionForm initial={c} locked={locked} formatLocked={board?.drawn} submitLabel="Spara ändringar" onSubmit={async (v) => {
        const { buyIn, ...rest } = v;
        await api(`/competitions/${c.id}`, { method: 'PATCH', body: locked ? rest : { ...rest, buyIn } });
        await Promise.all([qc.invalidateQueries({ queryKey: competitionKey(c.id) }), qc.invalidateQueries({ queryKey: competitionsKey })]);
        onClose();
      }} />
    </Dialog>
  );
}

/** Lottning och resultat. Resultaten syns live för alla på leaderboarden. */
function Heats({ c }: { c: Competition }) {
  const can = useCan();
  const qc = useQueryClient();
  const { data: board, error } = useBoard(c.id);
  const [busy, setBusy] = useState<'lotta' | 'angra' | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [match, setMatch] = useState<Match | null>(null);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: boardKey(c.id) }), qc.invalidateQueries({ queryKey: competitionKey(c.id) })]);

  async function run(kind: 'lotta' | 'angra') {
    if (kind === 'angra' && !confirm(c.format === 'utslag' ? 'Ta bort utslagsträdet och lotta om?' : 'Ta bort den senaste omgången?')) return;
    setBusy(kind); setActionError(null);
    try {
      await api(`/competitions/${c.id}/draw`, { method: kind === 'lotta' ? 'POST' : 'DELETE' });
      await refresh();
    } catch (e) { setActionError(e); } finally { setBusy(null); }
  }

  if (!board) return <div className="mt-8"><ErrorBox error={error} /></div>;
  const manage = can('competition.manage') && c.status === 'stangd';
  const last = board.rounds.at(-1);
  const roundDone = last ? last.matches.every((m) => m.winner) : false;
  const anyResult = board.rounds.some((r) => r.matches.some((m) => m.winner && !m.bye));
  const lastHasResult = last ? last.matches.some((m) => m.winner && !m.bye) : false;
  const drawLabel = c.format === 'utslag' ? 'Lotta utslagsträd' : `Lotta omgång ${(last?.round ?? 0) + 1}`;
  const canDraw = c.format === 'utslag' ? !board.drawn : !last || roundDone;
  const canUndo = board.drawn && (c.format === 'utslag' ? !anyResult : !lastHasResult);

  return (
    <section className="mt-8" aria-labelledby="heat-rubrik">
      <h2 id="heat-rubrik" className="sr-only">Heat och leaderboard</h2>
      {c.status === 'oppen' && can('competition.manage') ? (
        <p className="mb-4 rounded-md border border-linje bg-panel px-4 py-3 text-sm text-dampad">Stäng anmälan när alla har betalat. Sedan kan du lotta heaten.</p>
      ) : null}
      {manage && (canDraw || canUndo) ? (
        <div className="mb-5 flex flex-wrap items-center gap-2">
          {canDraw ? (
            <Button variant="primar" onClick={() => run('lotta')} busy={busy === 'lotta'} disabled={busy !== null || board.leaderboard.length < 2}>
              <Shuffle size={16} />{drawLabel}
            </Button>
          ) : null}
          {canUndo ? (
            <Button variant="spok" onClick={() => run('angra')} busy={busy === 'angra'} disabled={busy !== null}>
              <Undo2 size={16} />{c.format === 'utslag' ? 'Lotta om' : `Ta bort omgång ${last!.round}`}
            </Button>
          ) : null}
          {board.leaderboard.length < 2 ? <span className="text-sm text-dampad">Det behövs minst två betalda förare.</span> : null}
        </div>
      ) : null}
      {c.format === 'lottning' && last && !roundDone ? (
        <p className="mb-4 text-sm text-dampad">För in alla resultat i {last.name.toLowerCase()} innan nästa omgång lottas.</p>
      ) : null}
      <ErrorBox error={actionError} />
      <CompetitionBoard board={board} onMatch={can('competition.results') && c.status === 'stangd' ? setMatch : undefined} />
      {match ? <ResultDialog match={match} board={board} competitionId={c.id} onClose={() => setMatch(null)} /> : null}
    </section>
  );
}

function ResultDialog({ match, board, competitionId, onClose }: { match: Match; board: Board; competitionId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [winner, setWinner] = useState<'a' | 'b' | null>(match.winner);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const round = board.rounds.find((r) => r.matches.some((m) => m.id === match.id));

  async function save(clear = false) {
    setBusy(true); setError(null);
    try {
      await api(`/competitions/matches/${match.id}/result`, { method: 'POST', body: { winner: clear ? null : winner } });
      await qc.invalidateQueries({ queryKey: boardKey(competitionId) });
      onClose();
    } catch (e) { setError(e); } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }} title={`Resultat${round ? `, ${round.name.toLowerCase()}` : ''}`}
      description={`Välj vinnaren. En vinst ger ${POINTS_PER_WIN} poäng, i tävlingen och på årets leaderboard.`}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {(['a', 'b'] as const).map((key) => {
            const s = match[key]!;
            return (
              <label key={key} className={cx('flex cursor-pointer items-center gap-2.5 rounded-md border p-3', winner === key ? 'border-natrium bg-natrium/10' : 'border-linje')}>
                <input type="radio" name="vinnare" checked={winner === key} onChange={() => setWinner(key)} className="accent-[var(--c-natrium)]" />
                <span><span className="block font-semibold">{s.alias}</span><span className="block text-sm text-dampad">{s.car}</span></span>
              </label>
            );
          })}
        </div>
        <ErrorBox error={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primar" busy={busy} disabled={!winner}>Spara resultat</Button>
          {match.winner ? <Button type="button" variant="spok" onClick={() => save(true)} disabled={busy}>Ta bort resultatet</Button> : null}
        </div>
      </form>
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
              <tr><th className="px-4 py-2 font-medium">Alias</th><th className="px-4 py-2 font-medium">Bil</th><th className="px-4 py-2 font-medium">Reg.nr</th><th className="px-4 py-2 font-medium">Status</th><th className="px-4 py-2 font-medium">Avgjord av</th></tr>
            </thead>
            <tbody className="divide-y divide-linje">
              {visible.map((e) => (
                <tr key={e.id}>
                  <td className="px-4 py-2.5 font-medium">{e.alias}</td>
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
