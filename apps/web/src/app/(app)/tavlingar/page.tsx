'use client';
import Link from 'next/link';
import { Trophy } from 'lucide-react';
import { Empty, cx } from '@/components/ui';
import { STATUS_LABEL, kr, useCompetitions } from '@/lib/competitions';

export default function CompetitionsPage() {
  const { data, isLoading } = useCompetitions();
  const list = data?.competitions ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto w-full max-w-[52rem] p-5 sm:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="rubrik text-[1.6rem] leading-tight">Tävlingar</h1>
          <p className="mt-1 text-dampad">Anmäl dig, betala till crew på plats, och följ prispotten live.</p>
        </div>
        <Link href="/tavlingar/topplista" className="inline-flex h-9 items-center gap-2 rounded-md border border-linje bg-upphojd px-3.5 text-[0.93rem] hover:bg-linje">
          <Trophy size={16} className="text-natrium" />Årets leaderboard
        </Link>
      </div>
      {isLoading ? <p className="mt-6 text-dampad">Laddar …</p> : null}
      {!isLoading && list.length === 0 ? <div className="mt-6"><Empty>Det finns inga tävlingar just nu.</Empty></div> : null}
      <ul className="mt-6 grid gap-3">
        {list.map((c) => (
          <li key={c.id}>
            <Link href={`/tavlingar/${c.id}`} className="grid gap-3 rounded-lg border border-linje bg-panel p-4 hover:border-natrium/50 sm:grid-cols-[1fr_auto] sm:items-center">
              <div className="min-w-0">
                <p className={cx('text-xs font-semibold', c.status === 'oppen' ? 'text-gront' : 'text-svag')}>{STATUS_LABEL[c.status]}</p>
                <h2 className="rubrik mt-0.5 truncate text-lg">{c.name}</h2>
                <p className="text-sm text-dampad">
                  Buy-in {kr(c.buyInOre)}{c.spotsLeft !== null ? `, ${c.spotsLeft} ${c.spotsLeft === 1 ? 'plats' : 'platser'} kvar` : ''}
                </p>
              </div>
              <div className="sm:text-right">
                <p className="text-xs text-dampad">Prispott</p>
                <p className="rubrik text-2xl text-natrium tabular-nums">{kr(c.stats.potOre)}</p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
    </div>
  );
}
