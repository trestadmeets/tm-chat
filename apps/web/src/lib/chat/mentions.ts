import { GROUP_MENTIONS, type RoleKey } from '@tm/shared';

/**
 * @omnämnanden med alias. Texten skrivs som "@Alias" i meddelandet, och de omnämndas
 * Matrix-id läggs i `m.mentions` – båda ligger i det krypterade innehållet.
 *
 * Administratörer kan också pinga @alla och roller (t.ex. @Förare). Servern kan inte läsa
 * krypterade meddelanden, så mottagarens app avgör: en sådan ping räknas bara om servern intygar
 * att avsändaren har behörigheten `mention.everyone`. Andra som skriver "@alla" pingar ingen.
 */

/** En person (userId) eller en grupp (@alla eller en roll). */
export interface Mentionable { userId: string; name: string; group?: GroupMentionKey }
export type GroupMentionKey = (typeof GROUP_MENTIONS)[number]['key'];
export const ROLES_FIELD = 'se.trestad.roles';

export const groupMentionables: Mentionable[] = GROUP_MENTIONS.map((g) => ({ userId: `grupp:${g.key}`, name: g.label, group: g.key }));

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
  return people.filter((p) => !p.group && mentionsName(body, p.name)).map((p) => p.userId);
}

/** Innehållet för `m.mentions` och rollpingar. Grupper tas bara med för den som får pinga dem. */
export function mentionContent(body: string, people: Mentionable[], mayPingGroups: boolean) {
  const user_ids = mentionedUserIds(body, people);
  if (!mayPingGroups) return { mentions: { user_ids }, roles: [] as string[] };
  const groups = GROUP_MENTIONS.filter((g) => mentionsName(body, g.label));
  const room = groups.some((g) => g.key === 'alla');
  const roles = groups.filter((g) => g.key !== 'alla').map((g) => g.key);
  return { mentions: room ? { user_ids, room: true } : { user_ids }, roles };
}

export interface PingContext {
  me: string;
  myAlias: string;
  myRoles: readonly RoleKey[];
  /** Intygat av servern: får avsändaren pinga roller och @alla? */
  canPingAll: (mxid: string) => boolean;
}

/** Pingar meddelandet mig? Personliga omnämnanden kan alla göra; @alla och roller bara de med behörighet. */
export function pingsMe(content: Record<string, unknown>, sender: string, ctx: PingContext): boolean {
  if (sender === ctx.me) return false;
  const m = (content['m.mentions'] ?? {}) as { user_ids?: unknown; room?: unknown };
  if (Array.isArray(m.user_ids) && m.user_ids.includes(ctx.me)) return true;
  const body = typeof content.body === 'string' ? content.body : '';
  if (ctx.myAlias && mentionsName(body, ctx.myAlias)) return true;
  if (!ctx.canPingAll(sender)) return false;
  if (m.room === true) return true;
  const roles = content[ROLES_FIELD];
  if (!Array.isArray(roles)) return false;
  return GROUP_MENTIONS.some((g) => g.roles && roles.includes(g.key) && g.roles.some((r) => ctx.myRoles.includes(r as RoleKey)));
}

/** Gruppnamn som ska markeras i ett meddelande: bara om avsändaren får pinga grupper. */
export const groupLabels = GROUP_MENTIONS.map((g) => g.label);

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
