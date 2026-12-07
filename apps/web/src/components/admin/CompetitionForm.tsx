'use client';
import { useState, type FormEvent } from 'react';
import { Button, ErrorBox, Field, Input, Textarea } from '@/components/ui';
import { FORMAT_LABEL, kr, type Competition, type CompetitionFormat } from '@/lib/competitions';
import { cx } from '@/components/ui';

export interface CompetitionInput { name: string; format: CompetitionFormat; description: string | null; buyIn: number; serviceFeePercent: number; maxEntries: number | null; infoToDrivers: boolean; infoToPublic: boolean }

/** Potten med samma regel som databasen: avgiften avrundas nedåt till hela kronor. */
export function potFor(paid: number, buyInOre: number, feePercent: number) {
  const gross = paid * buyInOre;
  const fee = Math.floor((gross * Math.round(feePercent * 100)) / 10000 / 100) * 100;
  return { gross, fee, pot: gross - fee };
}

const FORMAT_HINT: Record<CompetitionFormat, string> = {
  utslag: 'Hela trädet lottas på en gång. Vinnaren går vidare, förloraren är ute.',
  lottning: 'Nya par lottas varje omgång. Flest vinster leder.',
};

export function CompetitionForm({ initial, submitLabel, onSubmit, locked, formatLocked }: {
  initial?: Competition; submitLabel: string; onSubmit: (v: CompetitionInput) => Promise<void>;
  /** Buy-in går inte att ändra när någon har betalat. */
  locked?: boolean;
  /** Formatet går inte att ändra när heaten är lottade. */
  formatLocked?: boolean;
}) {
  const [format, setFormat] = useState<CompetitionFormat>(initial?.format ?? 'utslag');
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [buyIn, setBuyIn] = useState(initial ? String(initial.buyInOre / 100) : '');
  const [fee, setFee] = useState(initial ? String(initial.serviceFeePercent) : '10');
  const [max, setMax] = useState(initial?.maxEntries ? String(initial.maxEntries) : '');
  const [toDrivers, setToDrivers] = useState(initial?.infoToDrivers ?? false);
  const [toPublic, setToPublic] = useState(initial?.infoToPublic ?? false);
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
        name, format, description: description.trim() ? description : null,
        buyIn: buyInNum, serviceFeePercent: feeNum, maxEntries: max ? Number(max) : null,
        infoToDrivers: toDrivers, infoToPublic: toPublic,
      });
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <Field label="Namn på eventet">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} />}</Field>
      <fieldset className="grid gap-2" disabled={formatLocked}>
        <legend className="mb-1.5 text-sm font-medium">Format{formatLocked ? ' (låst efter lottningen)' : ''}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(['utslag', 'lottning'] as const).map((f) => (
            <label key={f} className={cx('flex cursor-pointer gap-2.5 rounded-md border p-3', format === f ? 'border-natrium bg-natrium/10' : 'border-linje', formatLocked && 'cursor-default opacity-60')}>
              <input type="radio" name="format" value={f} checked={format === f} onChange={() => setFormat(f)} className="mt-1 accent-[var(--c-natrium)]" />
              <span><span className="block font-medium">{FORMAT_LABEL[f]}</span><span className="block text-sm text-dampad">{FORMAT_HINT[f]}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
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
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Tävlingens infokanal</legend>
        <p className="text-sm text-dampad">Kanalen finns under Tävlingar i chatten. Förare som har betalat sin plats kan läsa den, och bara administratörer skriver. Vill du nå fler kryssar du i dem här.</p>
        <label className="flex cursor-pointer items-start gap-2.5">
          <input type="checkbox" checked={toDrivers} onChange={(e) => setToDrivers(e.target.checked)} className="mt-1 accent-[var(--c-natrium)]" />
          <span>Skicka även till alla förare</span>
        </label>
        <label className="flex cursor-pointer items-start gap-2.5">
          <input type="checkbox" checked={toPublic} onChange={(e) => setToPublic(e.target.checked)} className="mt-1 accent-[var(--c-natrium)]" />
          <span>Skicka även till publiken (Kvällslista och Säsongslista)</span>
        </label>
      </fieldset>
      <ErrorBox error={error} />
      <div><Button type="submit" variant="primar" busy={busy}>{submitLabel}</Button></div>
    </form>
  );
}
