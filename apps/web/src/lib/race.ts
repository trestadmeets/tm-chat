'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export type InfoList = 'forare' | 'kvall' | 'sasong';

export interface RaceLocation { id: string; name: string; mapsUrl: string; address: string; updatedAt: string; archived: boolean }
export interface RaceRelease {
  id: string; name: string; mapsUrl: string; address: string; releasedAt: string;
  /** Bara för förare och administratörer. */
  publicAt?: string; isPublic?: boolean; driversOnly?: boolean; author?: string;
  /** I historiken: en senare plats har ersatt den här. */
  superseded?: boolean;
}
/** Bara den senaste platsen gäller. Publiken ser i väntan bara när nästa plats kommer. */
export interface RaceView { current: RaceRelease | null; upcoming: { publicAt: string } | null }

/** Var utskicken visas: en av listorna, eller en tävlings infokanal. */
export type RaceScope = { list: InfoList } | { competition: string };
const scopeQs = (s: RaceScope) => ('list' in s ? `list=${s.list}` : `competition=${s.competition}`);

export const RACE_KEYS = {
  locations: ['race', 'platser'],
  history: (competition?: string) => ['race', 'historik', competition ?? 'hubben'],
  list: (s: RaceScope) => ['race', 'lista', 'list' in s ? s.list : s.competition],
  guard: ['race', 'skydd'],
};

export const useRaceLocations = () =>
  useQuery({ queryKey: RACE_KEYS.locations, queryFn: () => api<{ locations: RaceLocation[] }>('/race/locations').then((r) => r.locations) });
export const useRaceHistory = (competition?: string) =>
  useQuery({
    queryKey: RACE_KEYS.history(competition),
    queryFn: () => api<{ releases: RaceRelease[] }>(`/race/history${competition ? `?competition=${competition}` : ''}`).then((r) => r.releases),
    refetchInterval: 30_000,
  });
export const useRaceReleases = (scope: RaceScope) =>
  useQuery({ queryKey: RACE_KEYS.list(scope), queryFn: () => api<RaceView>(`/race/releases?${scopeQs(scope)}`), refetchInterval: 60_000 });

const clock = new Intl.DateTimeFormat('sv-SE', { hour: '2-digit', minute: '2-digit' });
const dayClock = new Intl.DateTimeFormat('sv-SE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** "kl. 21:40" i dag, annars med dag. */
export function when(iso: string) {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? `kl. ${clock.format(d)}` : dayClock.format(d);
}
