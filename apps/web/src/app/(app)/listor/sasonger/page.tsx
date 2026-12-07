'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Plus, Search } from 'lucide-react';
import { SEASON_STATUS } from '@tm/shared';
import { useCan } from '@/lib/session';
import { shortDate, useSeasons } from '@/lib/lists';
import { Button, Empty, ErrorBox, Input } from '@/components/ui';
import { Count, ListShell, Status } from '@/components/lists/parts';
import { SeasonDialog } from '@/components/lists/dialogs';

export default function SeasonsPage() {
  const can = useCan();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const { data, isLoading, error } = useSeasons({ q: q.trim() || undefined, status: status || undefined });
  const list = data ?? [];
  return (
    <ListShell>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="rubrik text-[1.6rem] leading-tight">Säsongslistan</h1>
          <p className="mt-1 text-dampad">Säsonger och vilka som är med i dem.</p>
        </div>
        {can('season.manage') ? <Button variant="primar" onClick={() => setCreating(true)}><Plus size={16} />Ny säsong</Button> : null}
      </header>

      <div className="mt-6 flex flex-wrap gap-3">
        <label className="relative min-w-[14rem] flex-1">
          <span className="sr-only">Sök säsong eller person</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-svag" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Sök säsong eller alias" className="h-9 pl-9" />
        </label>
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}
          className="h-9 rounded-md border border-linje bg-asfalt px-2.5 text-[0.93rem] focus:border-natrium focus:outline-none">
          <option value="">Alla statusar</option>
          {Object.entries(SEASON_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>

      <ErrorBox error={error} />
      {isLoading ? <p className="mt-6 text-dampad">Laddar …</p> : null}
      {!isLoading && list.length === 0 ? <div className="mt-6"><Empty>{q ? 'Ingen säsong matchar sökningen.' : 'Det finns inga säsonger än.'}</Empty></div> : null}
      <ul className="mt-6 grid gap-2">
        {list.map((s) => (
          <li key={s.id}>
            <Link href={`/listor/sasonger/${s.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-linje bg-panel p-4 hover:border-natrium/50">
              <div className="min-w-0 flex-1">
                <h2 className="rubrik truncate text-lg">{s.name}</h2>
                <p className="text-sm text-dampad">{shortDate(s.startsOn)} till {shortDate(s.endsOn)}</p>
              </div>
              <p className="text-sm tabular-nums text-dampad"><Count n={s.active} one="aktiv" many="aktiva" />{s.total > s.active ? `, ${s.total - s.active} inaktiva` : ''}</p>
              <Status value={s.status} label={SEASON_STATUS[s.status]} />
            </Link>
          </li>
        ))}
      </ul>
      {can('season.manage') ? <SeasonDialog open={creating} onOpenChange={setCreating} /> : null}
    </ListShell>
  );
}
