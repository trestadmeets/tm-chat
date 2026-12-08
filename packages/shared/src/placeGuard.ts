/**
 * Läckskyddet för platser: samma uppdelning av text på servern och i appen.
 *
 * Servern skickar inte platsernas namn till appen, bara hashar av dem (med ett nytt slumpat salt
 * varje gång). Appen hashar ordföljderna i meddelandet på samma sätt och jämför. Då kan ingen läsa
 * vilka platser som skyddas, och ingen kan heller lista ut vilken plats som gäller just nu: alla
 * platser i registret skyddas, inte bara den aktuella.
 */

/** Gemener, och allt som inte är bokstäver eller siffror blir ett mellanslag. */
export function guardNormalize(s: string): string {
  return s.toLocaleLowerCase('sv').normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const squash = (s: string) => s.replace(/ /g, '');

/** Namn kortare än så här ger för många falsklarm, adresser likaså. */
const MIN_NAME = 3;
const MIN_ADDRESS = 5;
/** Längsta ordföljd som jämförs (”Gamla hamnen vid kajen” = 4 ord). */
export const GUARD_MAX_WORDS = 8;

/** Det som räknas som att nämna platsen: namnet, adressen och gatan, med och utan mellanslag, och kartlänken. */
export function placeVariants(p: { name: string; address: string; mapsUrl: string }): string[] {
  const out = new Set<string>();
  const add = (v: string, min: number) => {
    const n = guardNormalize(v);
    if (squash(n).length < min) return;
    if (n.split(' ').length <= GUARD_MAX_WORDS) out.add(n);
    out.add(squash(n));
  };
  add(p.name, MIN_NAME);
  add(p.address, MIN_ADDRESS);
  add(p.address.split(',')[0] ?? '', MIN_ADDRESS);
  const url = p.mapsUrl.trim().toLowerCase();
  if (url) out.add(url);
  return [...out];
}

/**
 * Allt i ett meddelande som kan vara en plats: varje ordföljd på 1–8 ord, med och utan mellanslag
 * (så att ”G K N” och ”g.k.n” också fångas), och varje länk.
 */
export function messageCandidates(text: string, maxWords = 600): string[] {
  const out = new Set<string>();
  const words = guardNormalize(text).split(' ').filter(Boolean).slice(0, maxWords);
  for (let i = 0; i < words.length; i++) {
    let joined = '';
    let squashed = '';
    for (let n = 0; n < GUARD_MAX_WORDS && i + n < words.length; n++) {
      joined = n ? `${joined} ${words[i + n]}` : words[i + n]!;
      squashed += words[i + n];
      out.add(joined);
      out.add(squashed);
    }
  }
  for (const t of text.split(/\s+/)) {
    const u = t.toLowerCase().replace(/[)\].,!?;:'"]+$/, '');
    if (/^[a-z][a-z0-9+.-]*:/.test(u) || u.includes('/')) out.add(u);
  }
  return [...out];
}

/** Hashens indata. Samma på servern och i appen. */
export const guardHashInput = (salt: string, value: string) => `${salt}|${value}`;
