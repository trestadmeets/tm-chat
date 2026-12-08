'use client';
import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { RACE_KEYS } from '@/lib/race';
import { guardHashInput, messageCandidates } from '@tm/shared';

/**
 * Läckskydd för platser.
 *
 * Platser delas bara i Förarlista, Kvällslista, Säsongslista och tävlingarnas infokanaler. I allmänna
 * kanaler, grupper och direktmeddelanden stoppas ett meddelande innan det krypteras om det innehåller
 *  - en kartlänk (Google Maps, Apple Kartor, Waze, OpenStreetMap, hitta.se, what3words …),
 *  - koordinater eller en plus-kod,
 *  - namnet eller adressen på en plats i registret. Alla platser skyddas, inte bara den som gäller nu,
 *    så att ett stoppat meddelande inte avslöjar vilken plats som gäller. Appen får bara hashar.
 *
 * Administratörer och superadmin (de som får släppa platser) är undantagna. De måste kunna dela
 * kartlänkar, koordinater och namn för hand om något system krånglar. Servern avgör det (`exempt`).
 *
 * Meddelandena är krypterade hela vägen, så servern kan inte läsa dem. Kontrollen görs därför här i
 * appen. Varje stoppat försök loggas hos servern, utan texten.
 */
export type LeakKind = 'kartlank' | 'koordinater' | 'plats';
export type LeakWhere = 'kanal' | 'grupp' | 'dm';

const MAP_LINK = new RegExp(
  [
    String.raw`maps\.google\.[a-z.]+`, String.raw`google\.[a-z.]+\/maps`, String.raw`goo\.gl\/maps`, String.raw`maps\.app\.goo\.gl`,
    String.raw`g\.co\/kgs`, String.raw`maps\.apple(?:\.com)?`, String.raw`(?:ul\.)?waze\.com`, String.raw`openstreetmap\.org`, String.raw`osm\.org`,
    String.raw`bing\.com\/maps`, String.raw`(?:wego|share)\.here\.com`, String.raw`hitta\.se\/kart`, String.raw`eniro\.se\/kart`,
    String.raw`what3words\.com`, String.raw`w3w\.co`, String.raw`geo:-?\d`,
  ].join('|'),
  'i',
);
/** 57.7089, 11.9746 och liknande. Minst tre decimaler, så att vanliga tal inte stoppas. */
const COORDS = /-?\d{1,3}[.,]\d{3,}\s*[,;/ ]\s*-?\d{1,3}[.,]\d{3,}/;
/** 57°42'32"N */
const DMS = /\d{1,3}\s*°\s*\d{1,2}\s*['′]/;
/** Googles plus-koder, t.ex. 9F9H+2X. */
const PLUS_CODE = /\b[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\b/i;
/** what3words: ///ord.ord.ord */
const W3W = /\/\/\/[\p{L}]+\.[\p{L}]+\.[\p{L}]+/u;

export interface GuardData { exempt: boolean; salt: string; hashes: string[] }

async function sha256(text: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Vad i texten som avslöjar en plats, eller null. */
export async function findLeak(text: string, guard: Pick<GuardData, 'salt' | 'hashes'>): Promise<LeakKind | null> {
  if (MAP_LINK.test(text) || W3W.test(text)) return 'kartlank';
  if (COORDS.test(text) || DMS.test(text) || PLUS_CODE.test(text)) return 'koordinater';
  if (!guard.hashes.length) return null;
  const protectedSet = new Set(guard.hashes);
  for (const c of messageCandidates(text)) {
    if (protectedSet.has(await sha256(guardHashInput(guard.salt, c)))) return /[/:]/.test(c) ? 'kartlank' : 'plats';
  }
  return null;
}

export const LEAK_TEXT: Record<LeakKind, string> = {
  kartlank: 'Meddelandet innehåller en kartlänk.',
  koordinater: 'Meddelandet innehåller koordinater.',
  plats: 'Meddelandet nämner en plats.',
};

/** Kontrollen för en kanal, grupp eller ett samtal. Null där platser får delas (infokanalerna). */
export function useLeakGuard(where: LeakWhere | null) {
  const { data } = useQuery({
    queryKey: RACE_KEYS.guard,
    queryFn: () => api<GuardData>('/race/guard'),
    enabled: where !== null,
    refetchInterval: 60_000,
  });
  return useCallback(async (text: string, channelId: string): Promise<LeakKind | null> => {
    if (!where || data?.exempt) return null;
    const kind = await findLeak(text, data ?? { salt: '', hashes: [] });
    if (kind) void api('/race/leak-attempt', { method: 'POST', body: { kind, where, channelId } }).catch(() => {});
    return kind;
  }, [where, data]);
}
