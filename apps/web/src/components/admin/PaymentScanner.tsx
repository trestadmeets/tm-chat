'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ScanLine, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, Dialog, ErrorBox } from '@/components/ui';
import { QrScanner } from '@/components/QrScanner';
import { ENTRY_LABEL, kr, mmss, useSecondsLeft, type CrewEntry } from '@/lib/competitions';

type Scanned = CrewEntry & { competitionId: string; competitionName: string };

/** Crew skannar förarens betalkod, ser vem det är och godkänner eller nekar betalningen. */
export function PaymentScannerButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primar" onClick={() => setOpen(true)}><ScanLine size={16} />Skanna betalning</Button>
      <Dialog open={open} onOpenChange={setOpen} title="Skanna betalning" description="Skanna förarens QR-kod. Ta emot betalningen och godkänn sedan.">
        {open ? <PaymentScanner /> : null}
      </Dialog>
    </>
  );
}

function PaymentScanner() {
  const [entry, setEntry] = useState<Scanned | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <div className="grid gap-4">
      {done ? <p role="status" className="rounded-md border border-gront/40 bg-gront/10 px-3 py-2 text-sm text-gront">{done}</p> : null}
      {entry ? (
        <Decision entry={entry} onDone={(msg) => { setDone(msg); setEntry(null); }} onCancel={() => setEntry(null)} />
      ) : (
        <QrScanner onCode={async (code) => {
          setDone(null);
          const r = await api<{ entry: Scanned }>('/competitions/scan', { method: 'POST', body: { code } });
          setEntry(r.entry);
        }} />
      )}
    </div>
  );
}

function Decision({ entry, onDone, onCancel }: { entry: Scanned; onDone: (msg: string) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const left = useSecondsLeft(entry.reservedUntil);
  const [busy, setBusy] = useState<'godkann' | 'neka' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const pending = entry.status === 'reserverad' && left > 0;

  async function decide(decision: 'godkann' | 'neka') {
    setBusy(decision); setError(null);
    try {
      await api(`/competitions/entries/${entry.id}/decision`, { method: 'POST', body: { decision } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['tavling-deltagare', entry.competitionId] }),
        qc.invalidateQueries({ queryKey: ['tavling', entry.competitionId] }),
        qc.invalidateQueries({ queryKey: ['tavlingar'] }),
      ]);
      onDone(decision === 'godkann' ? `${entry.displayName} är med. Betalningen är godkänd.` : `Betalningen för ${entry.displayName} nekades.`);
    } catch (err) { setError(err); } finally { setBusy(null); }
  }

  return (
    <div className="grid gap-4" data-testid="betalning">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-linje bg-asfalt p-4 text-[0.95rem]">
        <dt className="text-dampad">Tävling</dt><dd>{entry.competitionName}</dd>
        <dt className="text-dampad">Förare</dt><dd>{entry.displayName} <span className="text-svag">@{entry.username}</span></dd>
        <dt className="text-dampad">Bil</dt><dd>{entry.carMake} {entry.carModel}</dd>
        <dt className="text-dampad">Reg.nr</dt><dd className="font-semibold tracking-wider">{entry.regPlate}</dd>
        <dt className="text-dampad">Att betala</dt><dd className="rubrik text-xl text-natrium">{kr(entry.buyInOre)}</dd>
        <dt className="text-dampad">Status</dt>
        <dd>{pending ? <>Reserverad, <span className="tabular-nums">{mmss(left)}</span> kvar</> : entry.status === 'reserverad' ? ENTRY_LABEL.utgangen : ENTRY_LABEL[entry.status]}</dd>
      </dl>
      {!pending && entry.status === 'reserverad' ? <p className="text-sm text-brom">Reservationen har gått ut. Be föraren anmäla sig igen.</p> : null}
      <ErrorBox error={error} />
      <div className="flex flex-wrap gap-2">
        {pending ? (
          <>
            <Button variant="primar" onClick={() => decide('godkann')} busy={busy === 'godkann'} disabled={busy !== null}><Check size={17} />Godkänn</Button>
            <Button variant="fara" onClick={() => decide('neka')} busy={busy === 'neka'} disabled={busy !== null}><X size={17} />Neka</Button>
          </>
        ) : null}
        <Button variant="spok" onClick={onCancel}>Skanna nästa</Button>
      </div>
    </div>
  );
}
