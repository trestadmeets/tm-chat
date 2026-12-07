'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { KEYS, today, useListMutation, type Driver, type Evening, type Season } from '@/lib/lists';
import { Button, Dialog, ErrorBox, Field, Input, Textarea } from '@/components/ui';

/** Skapa eller ändra en kväll. */
export function EveningDialog({ open, onOpenChange, evening }: { open: boolean; onOpenChange: (v: boolean) => void; evening?: Evening }) {
  const router = useRouter();
  const mutate = useListMutation(KEYS.evenings);
  const [date, setDate] = useState(evening?.date ?? today());
  const [startsAt, setStartsAt] = useState(evening?.startsAt ?? '20:00');
  const [title, setTitle] = useState(evening?.title ?? '');
  const [description, setDescription] = useState(evening?.description ?? '');
  const [internalNote, setInternalNote] = useState(evening?.internalNote ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const body = { date, startsAt, title, description, internalNote };
      if (evening) {
        await mutate(`/lists/evenings/${evening.id}`, 'PATCH', body);
        onOpenChange(false);
      } else {
        const r = await api<{ id: string }>('/lists/evenings', { method: 'POST', body });
        onOpenChange(false);
        router.push(`/listor/kvallar/${r.id}`);
      }
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={evening ? 'Ändra kvällen' : 'Ny kväll'}>
      <form onSubmit={(e) => void submit(e)} className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Datum">{(id) => <Input id={id} type="date" required value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
          <Field label="Starttid">{(id) => <Input id={id} type="time" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />}</Field>
        </div>
        <p className="-mt-2 text-sm text-dampad">Publiken som köpt kvällen tas bort från listan 24 timmar efter starttiden.</p>
        <Field label="Titel">{(id) => <Input id={id} required maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Torsdagskväll" />}</Field>
        <Field label="Beskrivning (valfritt)" hint="Syns för alla på kvällslistan.">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <Field label="Intern anteckning (valfritt)" hint="Syns bara för administratörer. Krypteras innan den sparas.">
          {(id) => <Textarea id={id} rows={2} maxLength={2000} value={internalNote} onChange={(e) => setInternalNote(e.target.value)} />}
        </Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="spok" onClick={() => onOpenChange(false)}>Avbryt</Button>
          <Button type="submit" variant="primar" busy={busy}>{evening ? 'Spara' : 'Skapa kväll'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Skapa eller ändra en säsong. */
export function SeasonDialog({ open, onOpenChange, season }: { open: boolean; onOpenChange: (v: boolean) => void; season?: Season }) {
  const router = useRouter();
  const mutate = useListMutation(KEYS.seasons);
  const year = new Date().getFullYear();
  const [name, setName] = useState(season?.name ?? `Säsong ${year}`);
  const [startsOn, setStartsOn] = useState(season?.startsOn ?? `${year}-04-01`);
  const [endsOn, setEndsOn] = useState(season?.endsOn ?? `${year}-09-30`);
  const [description, setDescription] = useState(season?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const body = { name, startsOn, endsOn, description };
      if (season) {
        await mutate(`/lists/seasons/${season.id}`, 'PATCH', body);
        onOpenChange(false);
      } else {
        const r = await api<{ id: string }>('/lists/seasons', { method: 'POST', body });
        onOpenChange(false);
        router.push(`/listor/sasonger/${r.id}`);
      }
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={season ? 'Ändra säsongen' : 'Ny säsong'}>
      <form onSubmit={(e) => void submit(e)} className="grid gap-4">
        <Field label="Namn">{(id) => <Input id={id} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Startar">{(id) => <Input id={id} type="date" required value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />}</Field>
          <Field label="Slutar">{(id) => <Input id={id} type="date" required min={startsOn} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />}</Field>
        </div>
        <Field label="Beskrivning (valfritt)">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="spok" onClick={() => onOpenChange(false)}>Avbryt</Button>
          <Button type="submit" variant="primar" busy={busy}>{season ? 'Spara' : 'Skapa säsong'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Lägg till eller ändra en förare. Registreringsnummer och kontaktuppgifter krypteras innan de sparas. */
export function DriverDialog({ open, onOpenChange, driver, person }: {
  open: boolean; onOpenChange: (v: boolean) => void; driver?: Driver; person?: { id: string; alias: string };
}) {
  const mutate = useListMutation(KEYS.drivers);
  const [vehicle, setVehicle] = useState(driver?.vehicle ?? '');
  const [vehicleModel, setVehicleModel] = useState(driver?.vehicleModel ?? '');
  const [regNumber, setRegNumber] = useState(driver?.regNumber ?? '');
  const [contact, setContact] = useState(driver?.contact ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const body = { vehicle, vehicleModel, regNumber: regNumber.trim() || null, contact };
      if (driver) await mutate(`/lists/drivers/${driver.userId}`, 'PATCH', body);
      else await mutate('/lists/drivers', 'POST', { userId: person!.id, ...body });
      onOpenChange(false);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={driver ? `Ändra ${driver.alias}` : `Lägg till ${person?.alias ?? 'förare'}`}
      description="Registreringsnummer och kontaktuppgifter krypteras innan de sparas och visas bara för administratörer och föraren själv.">
      <form onSubmit={(e) => void submit(e)} className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Bilmärke">{(id) => <Input id={id} required maxLength={60} value={vehicle} onChange={(e) => setVehicle(e.target.value)} placeholder="Volvo" />}</Field>
          <Field label="Modell">{(id) => <Input id={id} required maxLength={60} value={vehicleModel} onChange={(e) => setVehicleModel(e.target.value)} placeholder="242" />}</Field>
        </div>
        <Field label="Registreringsnummer (valfritt)">{(id) => <Input id={id} maxLength={12} value={regNumber} onChange={(e) => setRegNumber(e.target.value.toUpperCase())} placeholder="ABC 123" />}</Field>
        <Field label="Kontaktuppgifter (valfritt)">{(id) => <Input id={id} maxLength={200} value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Telefon eller annat" />}</Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="spok" onClick={() => onOpenChange(false)}>Avbryt</Button>
          <Button type="submit" variant="primar" busy={busy}>{driver ? 'Spara' : 'Lägg till förare'}</Button>
        </div>
      </form>
    </Dialog>
  );
}
