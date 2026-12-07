'use client';
import { useEffect, useState } from 'react';
import { ExternalLink, Hourglass, MapPin } from 'lucide-react';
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
        : data.current ? <ReleaseCard r={data.current} />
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
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-natrium/50 bg-asfalt px-3.5 py-3">
      <Hourglass size={20} className="shrink-0 text-natrium" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Platsutskick kommer {left > 0 ? `om ${left > 60000 ? `${Math.ceil(left / 60000)} min` : `${sec || 60} s`}` : 'nu'}</p>
        <p className="text-sm text-dampad">Förarna har fått platsen. Du får den här {when(publicAt)}.</p>
      </div>
      {left > 0 ? <span className="rubrik text-[1.6rem] tabular-nums text-natrium" aria-hidden>{min}:{String(sec).padStart(2, '0')}</span> : null}
    </div>
  );
}

export function ReleaseCard({ r }: { r: RaceRelease }) {
  return (
    <article className="rounded-md border border-natrium/50 bg-asfalt px-3.5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-1.5 font-semibold"><MapPin size={16} className="text-natrium" aria-hidden />{r.name}</h2>
        <p className="text-xs text-svag">Släppt {when(r.releasedAt)}{r.author ? ` av ${r.author}` : ''}</p>
      </div>
      <p className="mt-1 select-all">{r.address}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <a href={r.mapsUrl} target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-natrium underline-offset-2 hover:underline">
          Öppna i Google Maps<ExternalLink size={13} aria-hidden />
        </a>
        {r.publicAt ? (
          <span className="text-xs text-svag">{r.isPublic ? 'Publiken ser den.' : `Publiken får den ${when(r.publicAt)}.`}</span>
        ) : null}
      </div>
    </article>
  );
}
