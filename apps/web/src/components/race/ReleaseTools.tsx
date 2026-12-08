'use client';
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ExternalLink, Lock, MapPin, Pencil, Plus, RotateCcw, Timer, Users, Zap } from 'lucide-react';
import { isGoogleMapsUrl, RACE_DELAY_MAX } from '@tm/shared';
import { api } from '@/lib/api';
import { RACE_KEYS, useRaceHistory, useRaceLocations, when, type RaceLocation } from '@/lib/race';
import { Button, Dialog, Empty, ErrorBox, Field, Input } from '@/components/ui';

/**
 * Släppa platser: race hubbens verktyg. Används både i race hubben (Förarlista, Kvällslista och
 * Säsongslista) och på en tävling i adminpanelen (bara tävlingens infokanal).
 */

/** En tävling som platsen släpps för, och vem som utöver de betalda förarna får den. */
export interface ReleaseTarget { id: string; name: string; infoToPublic: boolean }

/** Menyn för en plats: hur den ska släppas. */
export function ReleaseDialog({ location: l, onClose, onEdit, competition }: { location: RaceLocation; onClose: () => void; onEdit: () => void; competition?: ReleaseTarget }) {
  const qc = useQueryClient();
  const [custom, setCustom] = useState('15');
  /** Minuter till publiken, eller 'forare' för bara förare. */
  const [busy, setBusy] = useState<number | 'forare' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const customMinutes = Number(custom);
  const customOk = Number.isInteger(customMinutes) && customMinutes >= 1 && customMinutes <= RACE_DELAY_MAX;

  async function release(delayMinutes: number, driversOnly = false) {
    setBusy(driversOnly ? 'forare' : delayMinutes); setError(null);
    try {
      await api('/race/releases', { method: 'POST', body: { locationId: l.id, delayMinutes, ...(competition ? { competitionId: competition.id } : {}), ...(driversOnly ? { driversOnly: true } : {}) } });
      await qc.invalidateQueries({ queryKey: ['race'] });
      onClose();
    } catch (e) { setError(e); } finally { setBusy(null); }
  }
  async function archive() {
    setError(null);
    try { await api(`/race/locations/${l.id}/archive`, { method: 'POST', body: {} }); await qc.invalidateQueries({ queryKey: RACE_KEYS.locations }); onClose(); } catch (e) { setError(e); }
  }

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }} title={`Släpp ${l.name}`}>
      <div className="grid gap-4">
        <div className="rounded-md border border-linje bg-asfalt px-3.5 py-3">
          <p className="flex items-start gap-1.5"><MapPin size={16} className="mt-0.5 shrink-0 text-natrium" aria-hidden />{l.address}</p>
          <a href={l.mapsUrl} target="_blank" rel="noopener noreferrer" className="mt-1.5 inline-flex items-center gap-1.5 text-sm text-natrium hover:underline">
            Kontrollera länken i Google Maps<ExternalLink size={13} aria-hidden />
          </a>
        </div>

        {competition ? <ReachNote c={competition} /> : null}
        <div className="grid gap-2">
          <Button variant="primar" className="h-11 justify-start" busy={busy === 0} disabled={busy !== null} onClick={() => void release(0)}>
            <Zap size={17} />{competition ? (competition.infoToPublic ? 'Släpp för deltagare och publik direkt' : 'Släpp i tävlingskanalen') : 'Släpp för förare och publik direkt'}
          </Button>
          {competition ? null : (
            <Button variant="sekundar" className="h-11 justify-start" busy={busy === 'forare'} disabled={busy !== null} onClick={() => void release(0, true)}>
              <Lock size={16} />Släpp för enbart förare
              <span className="ml-auto text-xs font-normal text-dampad">Publiken får den aldrig</span>
            </Button>
          )}
          {competition && !competition.infoToPublic ? null : <>
          <p className="mt-2 text-sm font-medium text-dampad">Förare först, publiken efter</p>
          <div className="grid grid-cols-2 gap-2">
            {[5, 10].map((m) => (
              <Button key={m} variant="sekundar" className="h-11" busy={busy === m} disabled={busy !== null} onClick={() => void release(m)}>
                <Timer size={16} />{m} min
              </Button>
            ))}
          </div>
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (customOk) void release(customMinutes); }}>
            <Field label="Egna minuter" hint={`1–${RACE_DELAY_MAX} minuter`}>
              {(id) => <Input id={id} type="number" inputMode="numeric" min={1} max={RACE_DELAY_MAX} step={1} value={custom}
                onChange={(e) => setCustom(e.target.value)} className="w-28 tabular-nums" />}
            </Field>
            <Button type="submit" variant="sekundar" className="mb-[1.6rem] h-11 flex-1" busy={busy === customMinutes && customOk} disabled={!customOk || busy !== null}>
              <Users size={16} />Förare först, publik om {customOk ? customMinutes : '…'} min
            </Button>
          </form>
          </>}
        </div>

        <ErrorBox error={error} />
        <div className="flex flex-wrap justify-between gap-2 border-t border-linje pt-3">
          <Button size="sm" variant="spok" onClick={onEdit}><Pencil size={14} />Ändra platsen</Button>
          <Button size="sm" variant="spok" onClick={() => void archive()}><Archive size={14} />Arkivera</Button>
        </div>
      </div>
    </Dialog>
  );
}

export function LocationDialog({ location, onClose }: { location?: RaceLocation; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(location?.name ?? '');
  const [mapsUrl, setMapsUrl] = useState(location?.mapsUrl ?? '');
  const [address, setAddress] = useState(location?.address ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const urlBad = mapsUrl.trim() !== '' && !isGoogleMapsUrl(mapsUrl.trim());

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const body = { name, mapsUrl: mapsUrl.trim(), address };
      if (location) await api(`/race/locations/${location.id}`, { method: 'PATCH', body });
      else await api('/race/locations', { method: 'POST', body });
      await qc.invalidateQueries({ queryKey: RACE_KEYS.locations });
      onClose();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }} title={location ? `Ändra ${location.name}` : 'Ny plats'}
      description="Platsen sparas krypterad. Ändringar påverkar inte det som redan har släppts.">
      <form onSubmit={(e) => void submit(e)} className="grid gap-4">
        <Field label="Namn" hint="Det ni kallar platsen, t.ex. GKN.">{(id) => <Input id={id} required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Google Maps-länk" error={urlBad ? 'Det här är ingen Google Maps-länk.' : null}>
          {(id) => <Input id={id} required type="url" maxLength={2000} value={mapsUrl} onChange={(e) => setMapsUrl(e.target.value)} placeholder="https://maps.app.goo.gl/…" />}
        </Field>
        <Field label="Adress" hint="Visas också, ifall länken inte fungerar.">{(id) => <Input id={id} required maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} />}</Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="spok" onClick={onClose}>Avbryt</Button>
          <Button type="submit" variant="primar" busy={busy} disabled={urlBad}>{location ? 'Spara' : 'Lägg till plats'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ArchivedRow({ l }: { l: RaceLocation }) {
  const qc = useQueryClient();
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <span className="font-medium">{l.name}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-dampad">{l.address}</span>
      <Button size="sm" variant="spok" onClick={() => void api(`/race/locations/${l.id}/restore`, { method: 'POST', body: {} }).then(() => qc.invalidateQueries({ queryKey: RACE_KEYS.locations }))}>
        <RotateCcw size={14} />Återställ
      </Button>
    </li>
  );
}

export function History({ competition }: { competition?: string }) {
  const qc = useQueryClient();
  const { data } = useRaceHistory(competition);
  const [error, setError] = useState<unknown>(null);
  if (!data?.length) return competition ? <p className="mt-3 text-sm text-dampad">Inga platser släppta för tävlingen än.</p> : null;
  async function now(id: string) {
    setError(null);
    try { await api(`/race/releases/${id}/release-now`, { method: 'POST', body: {} }); await qc.invalidateQueries({ queryKey: ['race'] }); } catch (e) { setError(e); }
  }
  return (
    <section className={competition ? 'mt-3' : 'mt-10'} aria-labelledby="utskick">
      {competition ? null : <h2 id="utskick" className="rubrik text-lg">Senaste utskick</h2>}
      <ErrorBox error={error} />
      <ol className="mt-3 divide-y divide-linje rounded-lg border border-linje">
        {data.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3.5 py-2.5">
            <span className="w-28 shrink-0 text-sm tabular-nums text-dampad">{when(r.releasedAt)}</span>
            <span className="font-semibold">{r.name}</span>
            <span className="text-sm text-svag">av {r.author}</span>
            <span className="ml-auto flex items-center gap-2 text-sm">
              {r.driversOnly ? <span className="inline-flex items-center gap-1 rounded-full border border-linje px-2 py-0.5 text-xs text-dampad"><Lock size={12} aria-hidden />Enbart förare</span> : null}
              {r.superseded ? <span className="text-svag">Ersatt av en ny plats</span> : r.driversOnly ? <span className="text-natrium">Gäller nu. Bara förarna ser den.</span> : r.isPublic ? <span className="text-natrium">Gäller nu. Publiken ser den.</span> : (
                <>
                  <span className="text-natrium">Publiken får den {when(r.publicAt!)}</span>
                  <Button size="sm" variant="sekundar" onClick={() => void now(r.id)}>Släpp till publiken nu</Button>
                </>
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Vem som får platsen när den släpps från en tävling. */
function ReachNote({ c }: { c: ReleaseTarget }) {
  return (
    <p className="rounded-md border border-natrium/40 bg-natrium/10 px-3 py-2 text-sm" data-testid="vem-far-platsen">
      {c.infoToPublic
        ? <>Platsen visas i tävlingskanalen <strong>{c.name}</strong>, i Kvällslista och i Säsongslista. Deltagarna som har betalat får den direkt, publiken när du släpper den till dem. Förarlistan får den aldrig.</>
        : <>Platsen visas bara i tävlingskanalen <strong>{c.name}</strong>, för deltagarna som har betalat. Förarlistan får den aldrig. Vill du nå publiken kryssar du i det under Ändra.</>}
    </p>
  );
}

/** Platserna att välja bland, och knappen för en ny plats. */
export function LocationPicker({ onPick, onNew }: { onPick: (l: RaceLocation) => void; onNew: () => void }) {
  const { data: locations, isLoading } = useRaceLocations();
  const active = (locations ?? []).filter((l) => !l.archived);
  return (
    <div className="grid gap-3">
      {isLoading ? <p className="text-dampad">Laddar …</p> : null}
      {!isLoading && active.length === 0 ? <Empty>Inga platser än. Lägg in de platser ni brukar köra på, så släpper ni dem med ett klick.</Empty> : null}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3" aria-label="Platser">
        {active.map((l) => (
          <li key={l.id}>
            <button onClick={() => onPick(l)}
              className="group flex h-full w-full flex-col items-start rounded-lg border border-linje bg-panel px-4 py-4 text-left transition-colors hover:border-natrium focus-visible:border-natrium">
              <span className="rubrik text-[1.45rem] leading-tight group-hover:text-natrium">{l.name}</span>
              <span className="mt-1.5 line-clamp-2 text-sm text-dampad">{l.address}</span>
            </button>
          </li>
        ))}
      </ul>
      <div><Button variant="sekundar" onClick={onNew}><Plus size={16} />Lägg till en ny plats</Button></div>
    </div>
  );
}
