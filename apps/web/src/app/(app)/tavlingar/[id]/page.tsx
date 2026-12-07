'use client';
import { use, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import QRCode from 'qrcode';
import { CodeText } from '@/components/CodeText';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, CheckCircle2, XCircle, Megaphone } from 'lucide-react';
import { normalizePlate } from '@tm/shared';
import { api } from '@/lib/api';
import { useCan, useSession } from '@/lib/session';
import { Button, Empty, ErrorBox, Field, Input } from '@/components/ui';
import { CompetitionBoard } from '@/components/CompetitionBoard';
import {
  FORMAT_LABEL, STATUS_LABEL, competitionKey, competitionsKey, kr, mmss, useBoard, useCompetition, useSecondsLeft,
  type Competition, type Entry,
} from '@/lib/competitions';

export default function CompetitionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, isLoading, error } = useCompetition(id);
  if (isLoading) return <Shell><p className="text-dampad">Laddar …</p></Shell>;
  if (error || !data) return <Shell><Empty>Tävlingen finns inte.</Empty></Shell>;
  const { competition: c, myEntry, channelId } = data;
  return (
    <Shell>
      <Header c={c} />
      {channelId ? (
        <Link href={`/kanal/${channelId}`} data-testid="tavlingskanal"
          className="mt-4 inline-flex items-center gap-2 rounded-md border border-linje bg-panel px-3 py-2 text-[0.95rem] hover:border-natrium">
          <Megaphone size={17} className="text-natrium" aria-hidden />Tävlingens infokanal
        </Link>
      ) : null}
      {/* Med en reservation är QR-koden det viktigaste: den visas före statistiken. */}
      {myEntry?.status === 'reserverad' ? (
        <>
          <div className="mt-5"><Participation c={c} entry={myEntry} /></div>
          <div className="mt-6"><Figures c={c} /></div>
        </>
      ) : (
        <>
          <div className="mt-5"><Figures c={c} /></div>
          <div className="mt-6"><Participation c={c} entry={myEntry} /></div>
        </>
      )}
      <div className="mt-10"><Live id={c.id} /></div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[44rem] p-5 sm:p-8">
        <Link href="/tavlingar" className="mb-4 inline-flex items-center gap-1.5 text-sm text-dampad hover:text-text"><ArrowLeft size={16} />Alla tävlingar</Link>
        {children}
      </div>
    </div>
  );
}

function Header({ c }: { c: Competition }) {
  return (
    <header>
      <p className="text-sm">
        <span className={c.status === 'oppen' ? 'font-semibold text-gront' : 'font-semibold text-svag'}>{STATUS_LABEL[c.status]}</span>
        <span className="text-dampad">, {FORMAT_LABEL[c.format].toLowerCase()}</span>
      </p>
      <h1 className="rubrik mt-1 text-[1.8rem] leading-tight">{c.name}</h1>
      {c.description ? <p className="mt-2 max-w-[65ch] whitespace-pre-line text-dampad">{c.description}</p> : null}
    </header>
  );
}

function Figures({ c }: { c: Competition }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border border-linje bg-panel p-5 sm:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-sm text-dampad">Prispott just nu</dt>
          <dd className="rubrik text-[2.2rem] leading-none text-natrium tabular-nums" data-testid="prispott">{kr(c.stats.potOre)}</dd>
        </div>
        <div><dt className="text-sm text-dampad">Buy-in</dt><dd className="text-lg tabular-nums">{kr(c.buyInOre)}</dd></div>
        <div><dt className="text-sm text-dampad">Betalda förare</dt><dd className="text-lg tabular-nums">{c.stats.paid}</dd></div>
        <div><dt className="text-sm text-dampad">Platser kvar</dt><dd className="text-lg tabular-nums">{c.spotsLeft ?? 'Obegränsat'}</dd></div>
    </dl>
  );
}

function Live({ id }: { id: string }) {
  const { data } = useBoard(id);
  if (!data) return null;
  return <CompetitionBoard board={data} />;
}

function ReservationNotice() {
  return (
    <div role="note" className="flex gap-3 rounded-lg border border-natrium/50 bg-natrium/10 p-4">
      <AlertTriangle className="mt-0.5 shrink-0 text-natrium" size={20} />
      <p className="text-[0.95rem]">
        <strong className="text-natrium">OBS!</strong> Din plats reserveras i <strong>5 minuter</strong>. Betala till crew inom 5 minuter,
        annars släpps platsen och du har ingen plats i tävlingen.
      </p>
    </div>
  );
}

function Participation({ c, entry }: { c: Competition; entry: Entry | null }) {
  const can = useCan();
  const open = c.status === 'oppen';
  if (entry?.status === 'reserverad') return <Reserved c={c} entry={entry} />;
  if (entry?.status === 'betald') {
    return (
      <Outcome icon={<CheckCircle2 className="text-gront" size={22} />} title="Du är med!">
        Betalningen är godkänd. Du kör som <strong className="text-text">{entry.alias}</strong> i {entry.carMake} {entry.carModel}.
      </Outcome>
    );
  }
  return (
    <div className="grid gap-4">
      {entry?.status === 'nekad' ? (
        <Outcome icon={<XCircle className="text-brom" size={22} />} title="Betalningen nekades">Kontakta crew om du tror att det är fel.</Outcome>
      ) : null}
      {entry?.status === 'utgangen' ? (
        <Outcome icon={<XCircle className="text-brom" size={22} />} title="Reservationen gick ut">Du betalade inte inom 5 minuter, så platsen släpptes.{open ? ' Du kan anmäla dig igen om det finns platser kvar.' : ''}</Outcome>
      ) : null}
      {!open ? <Empty>Anmälan är stängd.</Empty>
        : c.spotsLeft === 0 ? <Empty>Alla platser är tagna.</Empty>
        : !can('competition.join') ? <Empty>Bara förare kan anmäla sig. Kontakta crew om du ska köra.</Empty>
        : <JoinForm c={c} />}
    </div>
  );
}

function Outcome({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 rounded-lg border border-linje bg-panel p-4">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div><p className="font-semibold">{title}</p><p className="mt-0.5 text-dampad">{children}</p></div>
    </div>
  );
}

function useRefresh(id: string) {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: competitionKey(id) }), qc.invalidateQueries({ queryKey: competitionsKey })]);
}

function JoinForm({ c }: { c: Competition }) {
  const refresh = useRefresh(c.id);
  const s = useSession();
  const [carMake, setMake] = useState('');
  const [carModel, setModel] = useState('');
  const [regPlate, setPlate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api(`/competitions/${c.id}/entries`, { method: 'POST', body: { carMake, carModel, regPlate } });
      await refresh();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="grid gap-4 rounded-lg border border-linje bg-panel p-5">
      <h2 className="rubrik text-lg">Gå med</h2>
      <ReservationNotice />
      <p className="text-[0.95rem]">
        Du kör som <strong data-testid="mitt-alias">{s.user.displayName}</strong>. Det är det enda andra ser i tävlingen och på leaderboarden.{' '}
        <Link href="/installningar" className="text-natrium underline underline-offset-2">Ändra alias</Link>
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Bilmärke">{(fid) => <Input id={fid} value={carMake} onChange={(e) => setMake(e.target.value)} required maxLength={40} autoComplete="off" placeholder="Volvo" />}</Field>
        <Field label="Bilmodell">{(fid) => <Input id={fid} value={carModel} onChange={(e) => setModel(e.target.value)} required maxLength={40} autoComplete="off" placeholder="240" />}</Field>
      </div>
      <Field label="Registreringsnummer" hint="Visas bara för crew.">
        {(fid) => <Input id={fid} value={regPlate} onChange={(e) => setPlate(normalizePlate(e.target.value))} required maxLength={12} autoComplete="off" className="uppercase tracking-wider" placeholder="ABC123" />}
      </Field>
      <ErrorBox error={error} />
      <div><Button type="submit" variant="primar" busy={busy}>Reservera plats</Button></div>
    </form>
  );
}

function Reserved({ c, entry }: { c: Competition; entry: Entry }) {
  const refresh = useRefresh(c.id);
  const left = useSecondsLeft(entry.reservedUntil);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!entry.paymentCode) return;
    void QRCode.toDataURL(entry.paymentCode, { margin: 2, width: 512, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }).then(setQr);
  }, [entry.paymentCode]);
  // När tiden har gått ut hämtas läget igen, så att sidan visar att platsen släppts.
  useEffect(() => { if (left === 0) void refresh(); }, [left === 0]); // eslint-disable-line react-hooks/exhaustive-deps

  async function release() {
    if (!confirm('Släppa din plats? Den kan tas av någon annan.')) return;
    setBusy(true); setError(null);
    try { await api(`/competitions/${c.id}/entries/mine`, { method: 'DELETE' }); await refresh(); }
    catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <section className="grid gap-4 rounded-lg border border-linje bg-panel p-5" aria-labelledby="betala-rubrik">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="betala-rubrik" className="rubrik text-xl">Kontakta crew för betalning</h2>
        <p className="text-dampad">Tid kvar <span className={left <= 60 ? 'rubrik text-2xl text-brom tabular-nums' : 'rubrik text-2xl text-natrium tabular-nums'} data-testid="nedrakning">{mmss(left)}</span></p>
      </div>
      <p className="text-dampad">Visa QR-koden för crew och betala {kr(entry.buyInOre)}. Crew skannar koden och godkänner betalningen.</p>
      <div className="mx-auto w-full max-w-[18rem] rounded-lg bg-white p-2">
        {qr ? <img src={qr} alt="QR-kod för betalning" className="block w-full" data-testid="betal-qr" data-code={entry.paymentCode ?? ''} /> : <div className="aspect-square" />}
      </div>
      <div className="mx-auto w-full max-w-[18rem]"><CodeText code={entry.paymentCode} /></div>
      <ReservationNotice />
      <p className="text-sm text-dampad">Alias: {entry.alias}. Bil: {entry.carMake} {entry.carModel}, {entry.regPlate}</p>
      <ErrorBox error={error} />
      <div><Button variant="spok" onClick={release} busy={busy}>Släpp min plats</Button></div>
    </section>
  );
}
