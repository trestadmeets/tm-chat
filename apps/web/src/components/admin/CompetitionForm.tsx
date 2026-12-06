'use client';
import { useState, type FormEvent } from 'react';
import { Button, ErrorBox, Field, Input, Textarea } from '@/components/ui';
import { kr, type Competition } from '@/lib/competitions';

export interface CompetitionInput { name: string; description: string | null; buyIn: number; serviceFeePercent: number; maxEntries: number | null }

/** Potten med samma regel som databasen: avgiften avrundas nedåt till hela kronor. */
export function potFor(paid: number, buyInOre: number, feePercent: number) {
  const gross = paid * buyInOre;
  const fee = Math.floor((gross * Math.round(feePercent * 100)) / 10000 / 100) * 100;
  return { gross, fee, pot: gross - fee };
}

export function CompetitionForm({ initial, submitLabel, onSubmit, locked }: {
  initial?: Competition; submitLabel: string; onSubmit: (v: CompetitionInput) => Promise<void>;
  /** Buy-in går inte att ändra när någon har betalat. */
  locked?: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [buyIn, setBuyIn] = useState(initial ? String(initial.buyInOre / 100) : '');
  const [fee, setFee] = useState(initial ? String(initial.serviceFeePercent) : '10');
  const [max, setMax] = useState(initial?.maxEntries ? String(initial.maxEntries) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const buyInNum = Number(buyIn);
  const feeNum = Number(fee.replace(',', '.'));
  const example = Number.isFinite(buyInNum) && buyInNum > 0 && Number.isFinite(feeNum) ? potFor(10, Math.round(buyInNum * 100), feeNum) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await onSubmit({
        name, description: description.trim() ? description : null,
        buyIn: buyInNum, serviceFeePercent: feeNum, maxEntries: max ? Number(max) : null,
      });
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <Field label="Namn på eventet">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} />}</Field>
      <Field label="Beskrivning" hint="Valfri. Visas för förarna.">{(id) => <Textarea id={id} value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={2000} />}</Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Buy-in (kr)" hint={locked ? 'Låst: någon har redan betalat.' : undefined}>
          {(id) => <Input id={id} type="number" inputMode="numeric" min={1} max={1000000} step={1} value={buyIn} onChange={(e) => setBuyIn(e.target.value)} required disabled={locked} />}
        </Field>
        <Field label="Serviceavgift (%)">
          {(id) => <Input id={id} type="number" inputMode="decimal" min={0} max={50} step={0.01} value={fee} onChange={(e) => setFee(e.target.value)} required />}
        </Field>
        <Field label="Max antal förare" hint="Tomt = obegränsat">
          {(id) => <Input id={id} type="number" inputMode="numeric" min={1} max={10000} step={1} value={max} onChange={(e) => setMax(e.target.value)} />}
        </Field>
      </div>
      {example ? (
        <p className="text-sm text-dampad">
          Exempel: med 10 betalda förare blir det {kr(example.gross)} in, {kr(example.fee)} i serviceavgift och <span className="text-natrium">{kr(example.pot)} i prispott</span>.
        </p>
      ) : null}
      <ErrorBox error={error} />
      <div><Button type="submit" variant="primar" busy={busy}>{submitLabel}</Button></div>
    </form>
  );
}
