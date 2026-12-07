'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Kvällslistan, säsongslistan och förarregistret. Allt visas med alias. */

export type EveningStatus = 'planerad' | 'bekraftad' | 'genomford' | 'installd';
export type EveningPart = 'forare' | 'publik';
export type EveningParticipantStatus = 'anmald_av_admin' | 'bekraftad' | 'reserv' | 'franvarande';
export type SeasonStatus = 'kommande' | 'aktiv' | 'avslutad';
export type DriverStatus = 'aktiv' | 'vilande' | 'avstangd';

export interface Evening {
  id: string; date: string; startsAt: string; clearsAt: string; audienceCleared: boolean; title: string; description: string | null; status: EveningStatus;
  drivers: number; participants: number; updatedAt: string; internalNote?: string | null;
}
export interface EveningParticipant {
  userId: string; alias: string; part: EveningPart; status: EveningParticipantStatus; addedAt: string; note?: string | null; car?: string;
}
export interface Season {
  id: string; name: string; description: string | null; startsOn: string; endsOn: string; status: SeasonStatus; active: number; total: number;
}
export interface SeasonParticipant {
  userId: string; alias: string; status: 'aktiv' | 'inaktiv'; addedAt: string; note?: string | null; driver?: { car: string; status: DriverStatus };
}
export interface HistoryRow { at: string; action: string; after: Record<string, unknown> | null; actor: string | null; target: string | null }
export interface Driver {
  userId: string; alias: string; vehicle: string; vehicleModel: string; status: DriverStatus; updatedAt: string;
  regNumber?: string | null; contact?: string | null;
}
export interface DriverNote { id: number; body: string; createdAt: string; author: string }
export interface ListPerson { id: string; alias: string; isDriver: boolean; hasProfile: boolean }

export const KEYS = {
  evenings: ['listor', 'kvallar'] as const,
  seasons: ['listor', 'sasonger'] as const,
  drivers: ['listor', 'forare'] as const,
};

const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1]));
  return p.toString() ? `?${p}` : '';
};

export const useEvenings = (f: { from?: string; to?: string; status?: string }) =>
  useQuery({ queryKey: [...KEYS.evenings, 'lista', f], queryFn: () => api<{ evenings: Evening[] }>(`/lists/evenings${qs(f)}`).then((r) => r.evenings), placeholderData: (p) => p });
export const useEvening = (id: string) =>
  useQuery({ queryKey: [...KEYS.evenings, id], queryFn: () => api<{ evening: Evening; participants: EveningParticipant[] }>(`/lists/evenings/${id}`), retry: false });

export const useSeasons = (f: { q?: string; status?: string }) =>
  useQuery({ queryKey: [...KEYS.seasons, 'lista', f], queryFn: () => api<{ seasons: Season[] }>(`/lists/seasons${qs(f)}`).then((r) => r.seasons), placeholderData: (p) => p });
export const useSeason = (id: string) =>
  useQuery({ queryKey: [...KEYS.seasons, id], queryFn: () => api<{ season: Season; participants: SeasonParticipant[] }>(`/lists/seasons/${id}`), retry: false });
export const useSeasonHistory = (id: string, enabled: boolean) =>
  useQuery({ queryKey: [...KEYS.seasons, id, 'historik'], queryFn: () => api<{ history: HistoryRow[] }>(`/lists/seasons/${id}/history`).then((r) => r.history), enabled });

export const useDrivers = (f: { q?: string; status?: string }) =>
  useQuery({ queryKey: [...KEYS.drivers, 'lista', f], queryFn: () => api<{ drivers: Driver[] }>(`/lists/drivers${qs(f)}`).then((r) => r.drivers), placeholderData: (p) => p });
export const useDriver = (id: string) =>
  useQuery({ queryKey: [...KEYS.drivers, id], queryFn: () => api<{ driver: Driver; notes?: DriverNote[]; stats: { evenings: number; seasons: number } }>(`/lists/drivers/${id}`), retry: false });
export const useMyDriver = (enabled: boolean) =>
  useQuery({ queryKey: [...KEYS.drivers, 'jag'], queryFn: () => api<{ driver: Driver | null }>('/lists/drivers/me').then((r) => r.driver), enabled });

export function usePeople(q: string, role?: 'forare') {
  return useQuery({
    queryKey: ['listor', 'personer', q, role],
    queryFn: () => api<{ people: ListPerson[] }>(`/lists/people${qs({ q: q || undefined, role })}`).then((r) => r.people),
    placeholderData: (p) => p,
  });
}

/** Ändringar: anropet, sedan hämtas listan om. Övriga ser ändringen via websocket. */
export function useListMutation(key: readonly string[]) {
  const qc = useQueryClient();
  return async (path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
    const r = await api(path, { method, body });
    await qc.invalidateQueries({ queryKey: key });
    return r;
  };
}

const dayFmt = new Intl.DateTimeFormat('sv-SE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortFmt = new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const longDate = (d: string) => dayFmt.format(new Date(`${d}T00:00:00Z`));
export const shortDate = (d: string) => shortFmt.format(new Date(`${d}T00:00:00Z`));
/** Dagens datum i användarens tidszon, ÅÅÅÅ-MM-DD. */
export const today = () => new Date().toLocaleDateString('sv-SE');

// ─────────── Platsinfo ───────────
export type InfoList = 'forare' | 'kvall' | 'sasong';
export interface Announcement {
  id: string; eveningId: string; evening: { title: string; date: string; startsAt: string }; body: string; createdAt: string;
  /** Bara för förare och administratörer. */
  publicAt?: string; isPublic?: boolean; author?: string;
}
export const useAnnouncements = (list: InfoList) =>
  useQuery({ queryKey: ['platsinfo', list], queryFn: () => api<{ announcements: Announcement[] }>(`/lists/announcements?list=${list}`).then((r) => r.announcements), refetchInterval: 60_000 });
export const useEveningAnnouncements = (id: string, enabled: boolean) =>
  useQuery({ queryKey: ['platsinfo', 'kvallar', id], queryFn: () => api<{ announcements: Announcement[] }>(`/lists/evenings/${id}/announcements`).then((r) => r.announcements), enabled, refetchInterval: 30_000 });

const clockFmt = new Intl.DateTimeFormat('sv-SE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const whenLabel = (iso: string) => clockFmt.format(new Date(iso));
