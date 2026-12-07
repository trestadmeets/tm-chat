/**
 * @omnämnanden med alias. Texten skrivs som "@Alias" i meddelandet, och de omnämndas
 * Matrix-id läggs i `m.mentions` – båda ligger i det krypterade innehållet.
 */

export interface Mentionable { userId: string; name: string }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// \b fungerar bara för a–z; alias kan sluta på å, ä, ö.
const END = '(?![\\p{L}\\p{N}_])';

/** Ordet som håller på att skrivas efter ett @, om markören står i ett sådant. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /(?:^|\s)@([^\s@]{0,24})$/u.exec(text.slice(0, caret));
  const q = m?.[1];
  if (q === undefined) return null;
  return { start: caret - q.length - 1, query: q };
}

export function mentionCandidates(people: Mentionable[], query: string, limit = 6): Mentionable[] {
  const q = query.toLocaleLowerCase('sv');
  const scored = people
    .map((p) => {
      const n = p.name.toLocaleLowerCase('sv');
      return { p, score: n.startsWith(q) ? 0 : n.split(/[\s_.-]+/).some((w) => w.startsWith(q)) ? 1 : n.includes(q) ? 2 : 3 };
    })
    .filter((x) => x.score < 3);
  scored.sort((a, b) => a.score - b.score || a.p.name.localeCompare(b.p.name, 'sv'));
  return scored.slice(0, limit).map((x) => x.p);
}

/** Ersätter "@fråga" med "@Alias " och returnerar ny text och markörposition. */
export function insertMention(text: string, start: number, caret: number, name: string) {
  const insert = `@${name} `;
  const next = text.slice(0, start) + insert + text.slice(caret).replace(/^ /, '');
  return { text: next, caret: start + insert.length };
}

export function mentionsName(body: string, name: string) {
  return new RegExp(`@${escapeRe(name)}${END}`, 'iu').test(body);
}

/** Vilka i rummet som nämns i texten. */
export function mentionedUserIds(body: string, people: Mentionable[]): string[] {
  return people.filter((p) => mentionsName(body, p.name)).map((p) => p.userId);
}

/** Delar upp texten i vanlig text och omnämnanden, för att kunna markera dem. */
export function splitMentions(body: string, names: string[]): { text: string; mention: boolean }[] {
  const list = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length || !body.includes('@')) return [{ text: body, mention: false }];
  const re = new RegExp(`@(?:${list.map(escapeRe).join('|')})${END}`, 'giu');
  const out: { text: string; mention: boolean }[] = [];
  let last = 0;
  for (const m of body.matchAll(re)) {
    if (m.index > last) out.push({ text: body.slice(last, m.index), mention: false });
    out.push({ text: m[0], mention: true });
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last), mention: false });
  return out;
}
