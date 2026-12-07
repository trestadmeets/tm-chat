'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { EVENING_STATUS } from '@tm/shared';
import { useCan } from '@/lib/session';
import { today, useEvenings, type Evening } from '@/lib/lists';
import { Button, Empty, ErrorBox, cx } from '@/components/ui';
import { Count, ListShell, Status } from '@/components/lists/parts';
import { EveningDialog } from '@/components/lists/dialogs';

type Period = 'kommande' | 'tidigare' | 'alla';
const monthFmt = new Intl.DateTimeFormat('sv-SE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const weekdayFmt = new Intl.DateTimeFormat('sv-SE', { weekday: 'short', timeZone: 'UTC' });

export default function EveningsPage() {
  const can = useCan();
  const [period, setPeriod] = useState<Period>('kommande');
  const [status, setStatus] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const t = today();
  const range = period === 'kommande' ? { from: t } : period === 'tidigare' ? { to: t } : {};
  const { data, isLoading, error } = useEvenings({ ...range, status: status || undefined });
  const list = period === 'tidigare' ? [...(data ?? [])].reverse() : data ?? [];

  // Grupperat per månad.
  const months = new Map<string, Evening[]>();
  for (const e of list) {
    const m = monthFmt.format(new Date(`${e.date}T00:00:00Z`));
    months.set(m, [...(months.get(m) ?? []), e]);
  }

  return (
    <ListShell>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="rubrik text-[1.6rem] leading-tight">Kvällslistan</h1>
          <p className="mt-1 text-dampad">Planerade kvällar, och vilka förare och vilken publik som är med.</p>
        </div>
        {can('evening.manage') ? <Button variant="primar" onClick={() => setCreating(true)}><Plus size={16} />Ny kväll</Button> : null}
      </header>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div role="radiogroup" aria-label="Vilka kvällar" className="inline-flex rounded-md border border-linje p-0.5">
          {(['kommande', 'tidigare', 'alla'] as Period[]).map((p) => (
            <button key={p} role="radio" aria-checked={period === p} onClick={() => setPeriod(p)}
              className={cx('rounded px-3 py-1.5 text-sm', period === p ? 'bg-upphojd text-text' : 'text-dampad hover:text-text')}>
              {p === 'kommande' ? 'Kommande' : p === 'tidigare' ? 'Tidigare' : 'Alla'}
            </button>
          ))}
        </div>
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}
          className="h-9 rounded-md border border-linje bg-asfalt px-2.5 text-[0.93rem] focus:border-natrium focus:outline-none">
          <option value="">Alla statusar</option>
          {Object.entries(EVENING_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>

      <ErrorBox error={error} />
      {isLoading ? <p className="mt-6 text-dampad">Laddar …</p> : null}
      {!isLoading && list.length === 0 ? (
        <div className="mt-6"><Empty>{period === 'kommande' ? 'Inga kommande kvällar.' : 'Inga kvällar att visa.'}</Empty></div>
      ) : null}

      {[...months].map(([month, evenings]) => (
        <section key={month} className="mt-8" aria-labelledby={`m-${month}`}>
          <h2 id={`m-${month}`} className="mb-2 text-sm font-semibold text-dampad first-letter:uppercase">{month}</h2>
          <ul className="grid gap-2">
            {evenings.map((e) => {
              const d = new Date(`${e.date}T00:00:00Z`);
              return (
                <li key={e.id}>
                  <Link href={`/listor/kvallar/${e.id}`}
                    className={cx('flex items-center gap-4 rounded-lg border border-linje bg-panel p-3 hover:border-natrium/50', e.status === 'installd' && 'opacity-70')}>
                    <div className="grid w-12 shrink-0 place-items-center rounded-md bg-upphojd py-1.5 text-center" aria-hidden>
                      <span className="text-xs uppercase text-dampad">{weekdayFmt.format(d)}</span>
                      <span className="rubrik text-xl leading-none tabular-nums">{d.getUTCDate()}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className={cx('truncate font-medium', e.status === 'installd' && 'line-through')}>{e.title}</p>
                      <p className="text-sm text-dampad"><Count n={e.drivers} one="förare" many="förare" />, <Count n={e.participants - e.drivers} one="i publiken" many="i publiken" /></p>
                    </div>
                    <Status value={e.status} label={EVENING_STATUS[e.status]} />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {can('evening.manage') ? <EveningDialog open={creating} onOpenChange={setCreating} /> : null}
    </ListShell>
  );
}
