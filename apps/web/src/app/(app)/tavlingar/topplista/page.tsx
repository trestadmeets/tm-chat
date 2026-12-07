'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { POINTS_PER_WIN } from '@tm/shared';
import { Empty, cx } from '@/components/ui';
import { useSeason } from '@/lib/competitions';

/** Årets leaderboard: poäng från alla årets tävlingar, per alias. */
export default function SeasonPage() {
  const [year, setYear] = useState<number | null>(null);
  const { data, isLoading } = useSeason(year);
  const rows = data?.leaderboard ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[44rem] p-5 sm:p-8">
        <Link href="/tavlingar" className="mb-4 inline-flex items-center gap-1.5 text-sm text-dampad hover:text-text"><ArrowLeft size={16} />Alla tävlingar</Link>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="rubrik text-[1.8rem] leading-tight">Årets leaderboard {data?.year ?? ''}</h1>
            <p className="mt-1 text-dampad">
              {POINTS_PER_WIN} poäng per vunnet heat, från {data?.competitions ?? 0} {data?.competitions === 1 ? 'tävling' : 'tävlingar'} i år. Uppdateras live.
            </p>
          </div>
          {data && data.years.length > 1 ? (
            <label className="flex items-center gap-2 text-sm text-dampad">
              År
              <select value={data.year} onChange={(e) => setYear(Number(e.target.value))}
                className="h-9 rounded-md border border-linje bg-asfalt px-2 text-text focus:border-natrium focus:outline-none">
                {data.years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
          ) : null}
        </div>

        {isLoading ? <p className="mt-6 text-dampad">Laddar …</p> : null}
        {data && rows.length === 0 ? <div className="mt-6"><Empty>Inga heat har körts {data.year} än.</Empty></div> : null}
        {rows.length > 0 ? (
          <div className="mt-6 overflow-x-auto rounded-lg border border-linje">
            <table className="w-full text-left text-[0.95rem]" data-testid="arets-leaderboard">
              <thead className="border-b border-linje text-sm text-dampad">
                <tr>
                  <th className="w-12 px-3 py-2 font-medium">Plats</th>
                  <th className="px-3 py-2 font-medium">Alias</th>
                  <th className="px-3 py-2 text-right font-medium">Poäng</th>
                  <th className="px-2 py-2 text-right font-medium" title="Vunna heat">Vinster</th>
                  <th className="hidden px-2 py-2 text-right font-medium sm:table-cell" title="Vunna tävlingar">Segrar</th>
                  <th className="hidden px-3 py-2 text-right font-medium sm:table-cell">Tävlingar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-linje">
                {rows.map((r) => (
                  <tr key={r.alias} className={cx(r.mine && 'bg-natrium/[0.07]')}>
                    <td className={cx('px-3 py-2.5 tabular-nums', r.place === 1 ? 'rubrik text-lg text-natrium' : 'text-dampad')}>{r.place}</td>
                    <td className="px-3 py-2.5">
                      <span className="font-medium">{r.alias}</span>
                      {r.mine ? <span className="ml-2 rounded bg-natrium/15 px-1.5 py-0.5 text-xs text-natrium">Du</span> : null}
                    </td>
                    <td className="rubrik px-3 py-2.5 text-right tabular-nums">{r.points}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{r.wins}</td>
                    <td className="hidden px-2 py-2.5 text-right tabular-nums sm:table-cell">{r.titles}</td>
                    <td className="hidden px-3 py-2.5 text-right tabular-nums text-dampad sm:table-cell">{r.competitions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="mt-4 text-sm text-svag">Vid lika poäng går fler vunna tävlingar före. En seger är att vinna ett utslagsträd, eller att leda när en tävling med lottade par avslutas.</p>
      </div>
    </div>
  );
}
