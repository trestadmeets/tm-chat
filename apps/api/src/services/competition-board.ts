import { randomInt } from 'node:crypto';

export interface MatchRow {
  id: string; round: number; position: number; entryA: string | null; entryB: string | null;
  isBye: boolean; winner: 'a' | 'b' | null; scoreA: string | null; scoreB: string | null;
}
interface EntryLite { id: string; userId: string; alias: string; carMake: string; carModel: string }
export interface PlannedMatch { round: number; position: number; a: string | null; b: string | null; bye: boolean }

/** Fisher–Yates med kryptografisk slump, så att lottningen inte går att förutsäga. */
export function shuffle<T>(list: readonly T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * Utslagsträd: storleken är närmaste tvåpotens. Alla får en plats som förare A i första omgången
 * innan någon blir förare B, så en frirond möter aldrig en annan frirond.
 */
export function drawKnockout(entryIds: string[]) {
  const order = shuffle(entryIds);
  const rounds = Math.ceil(Math.log2(order.length));
  const size = 2 ** rounds;
  const half = size / 2;
  const matches: PlannedMatch[] = [];
  for (let p = 0; p < half; p++) {
    const b = order[half + p] ?? null;
    matches.push({ round: 1, position: p, a: order[p]!, b, bye: b === null });
  }
  for (let r = 2; r <= rounds; r++) {
    for (let p = 0; p < size / 2 ** r; p++) matches.push({ round: r, position: p, a: null, b: null, bye: false });
  }
  return { round: 1, matches };
}

/**
 * Lottade par för en ny omgång. Friplatsen går till någon som haft färst frironder, och
 * par som redan mötts undviks när det går.
 */
export function drawPairs(entryIds: string[], previous: MatchRow[], round: number) {
  const met = new Set<string>();
  const byes = new Map<string, number>();
  for (const m of previous) {
    if (m.isBye && m.entryA) byes.set(m.entryA, (byes.get(m.entryA) ?? 0) + 1);
    if (m.entryA && m.entryB) { met.add(`${m.entryA}|${m.entryB}`); met.add(`${m.entryB}|${m.entryA}`); }
  }
  const pool = shuffle(entryIds);
  // Friplatsen: bland dem med färst frironder, i lottad ordning.
  const fewest = Math.min(...pool.map((id) => byes.get(id) ?? 0));
  const byeCandidates = pool.length % 2 === 1 ? pool.filter((id) => (byes.get(id) ?? 0) === fewest) : [null];
  let best: { pairs: [string, string][]; bye: string | null; repeats: number } | null = null;
  for (const bye of byeCandidates) {
    const rest = pool.filter((id) => id !== bye);
    const pairs = pairWithoutRepeats(rest, met);
    const repeats = pairs ? 0 : Infinity;
    if (pairs) { best = { pairs, bye, repeats }; break; }
    if (!best) {
      // Går det inte att undvika omatcher paras de i lottad ordning.
      const fallback: [string, string][] = [];
      for (let i = 0; i < rest.length; i += 2) fallback.push([rest[i]!, rest[i + 1]!]);
      best = { pairs: fallback, bye, repeats };
    }
  }
  const matches: PlannedMatch[] = best!.pairs.map(([a, b], i) => ({ round, position: i, a, b, bye: false }));
  if (best!.bye) matches.push({ round, position: matches.length, a: best!.bye, b: null, bye: true });
  return { round, matches };
}

/** Söker en parning där ingen möter någon de redan mött. Begränsad sökning; null om ingen hittas. */
function pairWithoutRepeats(ids: string[], met: Set<string>): [string, string][] | null {
  let budget = 20000;
  const out: [string, string][] = [];
  const used = new Set<string>();
  const go = (): boolean => {
    if (--budget < 0) return false;
    const a = ids.find((id) => !used.has(id));
    if (!a) return true;
    used.add(a);
    for (const b of ids) {
      if (used.has(b) || met.has(`${a}|${b}`)) continue;
      used.add(b); out.push([a, b]);
      if (go()) return true;
      used.delete(b); out.pop();
    }
    used.delete(a);
    return false;
  };
  return go() ? out : null;
}

const roundName = (format: string, r: number, total: number) => {
  if (format === 'lottning') return `Omgång ${r}`;
  if (r === total) return 'Final';
  if (r === total - 1) return 'Semifinal';
  if (r === total - 2) return 'Kvartsfinal';
  return `Omgång ${r}`;
};

/**
 * Heaten och leaderboarden som alla med tillgång får se. Förarna visas bara med alias och bil –
 * aldrig namn, konto eller registreringsnummer. "mine" markerar betraktarens egen rad.
 */
export function buildBoard(format: 'utslag' | 'lottning', entries: EntryLite[], matches: MatchRow[], viewer: string) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const driver = (id: string | null) => {
    const e = id ? byId.get(id) : undefined;
    return e ? { entryId: e.id, alias: e.alias, car: `${e.carMake} ${e.carModel}`, mine: e.userId === viewer } : null;
  };
  const num = (v: string | null) => (v === null ? null : Number(v));
  const total = Math.max(0, ...matches.map((m) => m.round));

  const rounds: { round: number; name: string; matches: unknown[] }[] = [];
  for (let r = 1; r <= total; r++) {
    rounds.push({
      round: r,
      name: roundName(format, r, total),
      matches: matches.filter((m) => m.round === r).map((m) => ({
        id: m.id, position: m.position, bye: m.isBye, winner: m.winner,
        a: driver(m.entryA), b: driver(m.entryB), scoreA: num(m.scoreA), scoreB: num(m.scoreB),
      })),
    });
  }

  // Statistik per förare.
  const stat = new Map(entries.map((e) => [e.id, { wins: 0, losses: 0, points: 0, byes: 0, lostIn: 0, reached: 0 }]));
  for (const m of matches) {
    for (const id of [m.entryA, m.entryB]) { const s = id && stat.get(id); if (s) s.reached = Math.max(s.reached, m.round); }
    if (m.scoreA !== null && m.entryA) stat.get(m.entryA)!.points += Number(m.scoreA);
    if (m.scoreB !== null && m.entryB) stat.get(m.entryB)!.points += Number(m.scoreB);
    if (!m.winner) continue;
    const w = m.winner === 'a' ? m.entryA : m.entryB;
    const l = m.winner === 'a' ? m.entryB : m.entryA;
    if (m.isBye) {
      const s = w && stat.get(w);
      if (s) { s.byes++; if (format === 'lottning') s.wins++; }
      continue;
    }
    if (w) stat.get(w)!.wins++;
    if (l) { const s = stat.get(l)!; s.losses++; s.lostIn = m.round; }
  }
  const final = format === 'utslag' ? matches.find((m) => m.round === total && total > 0) : undefined;
  const champion = final?.winner ? (final.winner === 'a' ? final.entryA : final.entryB) : null;

  // Sorteringsnyckel: högre är bättre. Lika nyckel ger delad placering.
  const key = (id: string): number[] => {
    const s = stat.get(id)!;
    if (format === 'utslag') {
      const level = id === champion ? total + 1 : s.lostIn ? s.lostIn : s.reached + 0.5;
      return [level, s.wins, s.points];
    }
    return [s.wins, -s.losses, s.points];
  };
  const cmp = (a: number[], b: number[]) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i]! - a[i]!; return 0; };
  const sorted = [...entries].sort((x, y) => cmp(key(x.id), key(y.id)) || x.alias.localeCompare(y.alias, 'sv'));
  const leaderboard = sorted.map((e) => {
    const s = stat.get(e.id)!;
    const place = 1 + sorted.findIndex((o) => cmp(key(o.id), key(e.id)) === 0);
    let status: string | null = null;
    if (format === 'utslag' && total > 0) {
      status = e.id === champion ? 'Vinnare' : s.lostIn ? `Ute i ${roundName(format, s.lostIn, total).toLowerCase()}` : 'Kvar';
    }
    return { place, ...driver(e.id)!, wins: s.wins, losses: s.losses, points: Math.round(s.points * 1000) / 1000, status };
  });
  return { format, drawn: matches.length > 0, finished: Boolean(champion), rounds, leaderboard };
}
