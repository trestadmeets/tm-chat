'use client';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { POINTS_PER_WIN } from '@tm/shared';
import { cx } from '@/components/ui';
import type { Board, Match, Side } from '@/lib/competitions';

const fmtScore = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 3 });
const score = (v: number | null) => (v === null ? '' : fmtScore.format(v));

/** Leaderboard följt av heaten. Med onMatch kan crew klicka på ett heat för att föra in resultat. */
export function CompetitionBoard({ board, onMatch }: { board: Board; onMatch?: (m: Match) => void }) {
  return (
    <div className="grid gap-8">
      <Leaderboard board={board} />
      {board.drawn ? (
        board.format === 'utslag' ? <Bracket board={board} onMatch={onMatch} /> : <PairRounds board={board} onMatch={onMatch} />
      ) : null}
    </div>
  );
}

function Leaderboard({ board }: { board: Board }) {
  const rows = board.leaderboard;
  if (!board.drawn) {
    return (
      <section aria-labelledby="startlista">
        <h2 id="startlista" className="rubrik mb-1 text-lg">Startlista</h2>
        <p className="mb-3 text-sm text-dampad">Betalda förare. Heaten lottas när anmälan har stängt.</p>
        {rows.length === 0 ? <p className="text-dampad">Inga betalda förare än.</p> : (
          <ul className="grid gap-2 sm:grid-cols-2" data-testid="startlista">
            {rows.map((r) => (
              <li key={r.entryId} className={cx('rounded-md border border-linje px-3 py-2', r.mine && 'border-natrium/50')}>
                <span className="font-medium">{r.alias}</span>
                {r.mine ? <span className="ml-2 rounded bg-natrium/15 px-1.5 py-0.5 text-xs text-natrium">Du</span> : null}
                <span className="block text-sm text-svag">{r.car}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }
  return (
    <section aria-labelledby="leaderboard">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="leaderboard" className="rubrik text-lg">Leaderboard</h2>
        <p className="text-sm text-dampad">{POINTS_PER_WIN} poäng per vinst. <Link href="/tavlingar/topplista" className="text-natrium underline underline-offset-2">Årets leaderboard</Link></p>
      </div>
      {rows.length === 0 ? (
        <p className="text-dampad">Inga betalda förare än.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-linje">
          <table className="w-full text-left text-[0.93rem]" data-testid="leaderboard">
            <thead className="border-b border-linje text-sm text-dampad">
              <tr>
                <th className="w-12 px-3 py-2 font-medium">Plats</th>
                <th className="px-3 py-2 font-medium">Förare</th>
                <th className="w-12 px-2 py-2 text-right font-medium" title="Vinster">V</th>
                <th className="w-12 px-2 py-2 text-right font-medium" title="Förluster">F</th>
                <th className="w-16 px-3 py-2 text-right font-medium">Poäng</th>
                {board.format === 'utslag' ? <th className="hidden px-3 py-2 font-medium sm:table-cell">Status</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-linje">
              {rows.map((r) => (
                <tr key={r.entryId} className={cx(r.mine && 'bg-natrium/[0.07]')}>
                  <td className={cx('px-3 py-2.5 tabular-nums', r.place === 1 ? 'rubrik text-lg text-natrium' : 'text-dampad')}>{r.place}</td>
                  <td className="px-3 py-2.5">
                    <span className="font-medium">{r.alias}</span>
                    {r.mine ? <span className="ml-2 rounded bg-natrium/15 px-1.5 py-0.5 text-xs text-natrium">Du</span> : null}
                    <span className="block text-sm text-svag">{r.car}</span>
                    {r.status ? <span className="block text-sm text-dampad sm:hidden">{r.status}</span> : null}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{r.wins}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-dampad">{r.losses}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{score(r.points)}</td>
                  {board.format === 'utslag' ? (
                    <td className={cx('hidden px-3 py-2.5 sm:table-cell', r.status === 'Vinnare' ? 'font-semibold text-natrium' : r.status === 'Kvar' ? 'text-gront' : 'text-dampad')}>{r.status}</td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SideRow({ side, won, value, decided }: { side: Side | null; won: boolean; value: number | null; decided: boolean }) {
  return (
    <div className={cx('flex items-center gap-2 px-3 py-2', won ? 'text-natrium' : decided ? 'text-svag' : 'text-text')}>
      <span className="w-4 shrink-0">{won ? <Check size={15} aria-label="Vinnare" /> : null}</span>
      <span className={cx('min-w-0 flex-1 truncate', won && 'font-semibold', side?.mine && 'underline decoration-natrium/60 underline-offset-4')}>
        {side ? side.alias : <span className="text-svag">Väntar …</span>}
      </span>
      <span className="tabular-nums">{score(value)}</span>
    </div>
  );
}

function MatchCard({ m, onMatch }: { m: Match; onMatch?: (m: Match) => void }) {
  const decided = m.winner !== null;
  const body = m.bye ? (
    <>
      <SideRow side={m.a} won value={null} decided />
      <p className="px-3 pb-2 pl-9 text-sm text-svag">Frirond</p>
    </>
  ) : (
    <>
      <SideRow side={m.a} won={m.winner === 'a'} value={m.scoreA} decided={decided} />
      <div className="border-t border-linje" />
      <SideRow side={m.b} won={m.winner === 'b'} value={m.scoreB} decided={decided} />
    </>
  );
  const clickable = onMatch && !m.bye && m.a && m.b;
  const cls = 'block w-full rounded-md border border-linje bg-panel text-left';
  return clickable ? (
    <button type="button" onClick={() => onMatch(m)} className={cx(cls, 'hover:border-natrium/60')} aria-label={`Resultat: ${m.a!.alias} mot ${m.b!.alias}`}>
      {body}
      {!decided ? <span className="block border-t border-linje px-3 py-1.5 text-sm text-natrium">För in resultat</span> : null}
    </button>
  ) : <div className={cls}>{body}</div>;
}

/** Utslagsträdet: en kolumn per omgång, heaten centreras mot sina föregångare. */
function Bracket({ board, onMatch }: { board: Board; onMatch?: (m: Match) => void }) {
  return (
    <section aria-labelledby="tradet">
      <h2 id="tradet" className="rubrik mb-3 text-lg">Utslagsträd</h2>
      <div className="overflow-x-auto pb-2">
        <div className="flex min-w-max gap-5">
          {board.rounds.map((r) => (
            <div key={r.round} className="flex w-56 flex-col">
              <h3 className="mb-2 text-sm font-medium text-dampad">{r.name}</h3>
              <div className="flex flex-1 flex-col justify-around gap-3">
                {r.matches.map((m) => <MatchCard key={m.id} m={m} onMatch={onMatch} />)}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function PairRounds({ board, onMatch }: { board: Board; onMatch?: (m: Match) => void }) {
  return (
    <section aria-labelledby="omgangar" className="grid gap-6">
      <h2 id="omgangar" className="rubrik text-lg">Heat</h2>
      {[...board.rounds].reverse().map((r) => (
        <div key={r.round}>
          <h3 className="mb-2 text-sm font-medium text-dampad">{r.name}</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {r.matches.map((m) => <MatchCard key={m.id} m={m} onMatch={onMatch} />)}
          </div>
        </div>
      ))}
    </section>
  );
}
