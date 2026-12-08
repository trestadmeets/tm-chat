'use client';
import { useEffect, useState } from 'react';
import { ExternalLink, Hourglass, Lock, MapPin, Navigation } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { RACE_KEYS, useRaceReleases, when, type InfoList, type RaceRelease, type RaceScope } from '@/lib/race';

const EMPTY: Record<InfoList, string> = {
  forare: 'Ingen plats släppt just nu. Den hamnar här så fort en administratör släpper den.',
  kvall: 'Ingen plats släppt just nu. Den hamnar här när den släpps till publiken.',
  sasong: 'Ingen plats släppt just nu. Den hamnar här när den släpps till publiken.',
};

/**
 * Var racet är, överst i Förarlista, Kvällslista, Säsongslista och tävlingarnas infokanaler.
 * Bara den senaste platsen gäller.
 */
export function RacePanel({ scope }: { scope: RaceScope }) {
  const { data, isLoading } = useRaceReleases(scope);
  if (isLoading || !data) return null;
  const empty = 'list' in scope ? EMPTY[scope.list] : 'Ingen plats släppt för tävlingen än. Den hamnar här så fort en administratör släpper den.';
  return (
    <section aria-label="Var racet är" className="shrink-0 border-b border-linje bg-panel px-5 py-3">
      {data.upcoming ? <Upcoming scope={scope} publicAt={data.upcoming.publicAt} />
        : data.current ? <ReleaseCard key={data.current.id} r={data.current} />
        : <p className="flex items-center gap-2 text-sm text-dampad"><MapPin size={15} aria-hidden />{empty}</p>}
    </section>
  );
}

/** Publiken: förarna har fått platsen, publiken får den strax. Räknar ner och hämtar platsen när tiden är ute. */
function Upcoming({ scope, publicAt }: { scope: RaceScope; publicAt: string }) {
  const qc = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const at = new Date(publicAt).getTime();
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, at - now);
  useEffect(() => {
    // Liveuppdateringen kommer från servern; det här är en reserv om den skulle missas.
    if (left === 0) { const t = setTimeout(() => void qc.invalidateQueries({ queryKey: RACE_KEYS.list(scope) }), 3000); return () => clearTimeout(t); }
  }, [left === 0, scope, qc]); // eslint-disable-line react-hooks/exhaustive-deps
  const min = Math.floor(left / 60000);
  const sec = Math.floor((left % 60000) / 1000);
  return (
    <div className="plats-vantar flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-dashed border-natrium/60 bg-asfalt px-3.5 py-3">
      <Hourglass size={20} className="timglas shrink-0 text-natrium" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Platsutskick kommer {left > 0 ? `om ${left > 60000 ? `${Math.ceil(left / 60000)} min` : `${sec || 60} s`}` : 'nu'}</p>
        <p className="text-sm text-dampad">Förarna har fått platsen. Du får den här {when(publicAt)}.</p>
      </div>
      {left > 0 ? <span className="rubrik text-[1.6rem] tabular-nums text-natrium" aria-hidden>{min}:{String(sec).padStart(2, '0')}</span> : null}
    </div>
  );
}

/**
 * Den plats som gäller. Ska inte gå att ta för en vanlig infobanderoll: en tydlig etikett, en
 * pulserande ”live”-punkt och ett sken som sveper över kortet. En ny plats tänds som en gatlykta.
 */
export function ReleaseCard({ r }: { r: RaceRelease }) {
  return (
    <article className="plats-aktuell rounded-lg border-2 border-natrium bg-asfalt px-4 py-3.5" data-testid="aktuell-plats"
      aria-labelledby={`plats-${r.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="flex items-center gap-2 text-[0.8rem] font-bold tracking-[0.14em] text-natrium">
          <span className="livepunkt" aria-hidden />AKTUELL PLATS
        </p>
        <p className="text-xs text-svag">Släppt {when(r.releasedAt)}{r.author ? ` av ${r.author}` : ''}</p>
      </div>
      <h2 id={`plats-${r.id}`} className="rubrik plats-namn mt-1.5 flex items-center gap-2 text-[1.9rem] leading-none">
        <MapPin size={24} className="shrink-0 text-natrium" aria-hidden />{r.name}
      </h2>
      <p className="mt-2">{r.address}</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <a href={r.mapsUrl} target="_blank" rel="noopener noreferrer"
          className="knapp-tryck inline-flex h-9 items-center gap-1.5 rounded-md bg-natrium px-3.5 text-sm font-semibold text-natrium-text hover:brightness-110">
          <Navigation size={15} aria-hidden />Öppna i Google Maps<ExternalLink size={13} aria-hidden />
        </a>
        {r.driversOnly ? (
          <span className="inline-flex items-center gap-1 text-xs text-dampad"><Lock size={12} aria-hidden />Enbart förare. Publiken får den aldrig.</span>
        ) : r.publicAt ? (
          <span className="text-xs text-svag">{r.isPublic ? 'Publiken ser den.' : `Publiken får den ${when(r.publicAt)}.`}</span>
        ) : null}
      </div>
    </article>
  );
}
