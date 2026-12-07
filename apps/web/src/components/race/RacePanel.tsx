'use client';
import { ExternalLink, MapPin } from 'lucide-react';
import { useRaceReleases, when, type InfoList, type RaceRelease } from '@/lib/race';

const EMPTY: Record<InfoList, string> = {
  forare: 'Ingen plats släppt just nu. Den hamnar här så fort en administratör släpper den.',
  kvall: 'Ingen plats släppt just nu. Den hamnar här när den släpps till publiken.',
  sasong: 'Ingen plats släppt just nu. Den hamnar här när den släpps till publiken.',
};

/** Var racet är, överst i Förarlista, Kvällslista och Säsongslista. Servern avgör vem som ser vad och när. */
export function RacePanel({ list }: { list: InfoList }) {
  const { data, isLoading } = useRaceReleases(list);
  if (isLoading) return null;
  const rows = data ?? [];
  return (
    <section aria-label="Var racet är" className="shrink-0 border-b border-linje bg-panel px-5 py-3">
      {rows.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-dampad"><MapPin size={15} aria-hidden />{EMPTY[list]}</p>
      ) : (
        <ul className="grid max-h-[40vh] gap-2.5 overflow-y-auto">
          {rows.map((r, i) => <li key={r.id}><ReleaseCard r={r} latest={i === 0} /></li>)}
        </ul>
      )}
    </section>
  );
}

export function ReleaseCard({ r, latest }: { r: RaceRelease; latest: boolean }) {
  return (
    <article className={latest ? 'rounded-md border border-natrium/50 bg-asfalt px-3.5 py-3' : 'rounded-md border border-linje px-3.5 py-2 opacity-70'}>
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
