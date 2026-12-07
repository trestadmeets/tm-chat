'use client';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export type CompetitionStatus = 'oppen' | 'stangd' | 'avslutad';
export type CompetitionFormat = 'utslag' | 'lottning';
export const FORMAT_LABEL: Record<CompetitionFormat, string> = { utslag: 'Utslagsträd', lottning: 'Lottade par' };
export interface Stats { paid: number; potOre: number; reserved?: number; denied?: number; expired?: number; grossOre?: number; feeOre?: number }
export interface Competition {
  id: string; name: string; description: string | null; status: CompetitionStatus; format: CompetitionFormat; createdAt: string;
  buyInOre: number; serviceFeePercent: number; maxEntries: number | null; spotsLeft: number | null; stats: Stats;
  infoToDrivers: boolean; infoToPublic: boolean;
}
export type EntryStatus = 'reserverad' | 'betald' | 'nekad' | 'utgangen' | 'avbokad';
export interface Entry {
  id: string; alias: string; carMake: string; carModel: string; regPlate: string; status: EntryStatus; reservedUntil: string;
  buyInOre: number; decidedAt: string | null; createdAt: string; paymentCode?: string | null;
}
export interface CrewEntry extends Entry { decidedByName: string | null }

export interface Side { entryId: string; alias: string; car: string; mine: boolean }
export interface Match {
  id: string; position: number; bye: boolean; winner: 'a' | 'b' | null;
  a: Side | null; b: Side | null; scoreA: number | null; scoreB: number | null;
}
export interface Round { round: number; name: string; matches: Match[] }
export interface Standing extends Side { place: number; wins: number; losses: number; points: number; status: string | null }
export interface Board { format: CompetitionFormat; drawn: boolean; finished: boolean; rounds: Round[]; leaderboard: Standing[] }
export const boardKey = (id: string) => ['tavling-tabell', id] as const;
export function useBoard(id: string) {
  return useQuery({
    queryKey: boardKey(id),
    queryFn: () => api<Board>(`/competitions/${id}/board`),
    // Liveuppdateringar kommer via websocket; detta är bara en reserv.
    refetchInterval: 30_000,
  });
}

export const STATUS_LABEL: Record<CompetitionStatus, string> = { oppen: 'Anmälan öppen', stangd: 'Anmälan stängd', avslutad: 'Avslutad' };
export const ENTRY_LABEL: Record<EntryStatus, string> = {
  reserverad: 'Reserverad', betald: 'Betald', nekad: 'Nekad', utgangen: 'Reservation utgången', avbokad: 'Släppt',
};

const fmt = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 2 });
/** Belopp i öre → "1 250 kr". */
export const kr = (ore: number) => `${fmt.format(ore / 100)} kr`;

export const competitionsKey = ['tavlingar'] as const;
export const competitionKey = (id: string) => ['tavling', id] as const;

export function useCompetitions() {
  return useQuery({ queryKey: competitionsKey, queryFn: () => api<{ competitions: Competition[] }>('/competitions') });
}
export function useCompetition(id: string) {
  return useQuery({
    queryKey: competitionKey(id),
    queryFn: () => api<{ competition: Competition; myEntry: Entry | null; channelId: string | null }>(`/competitions/${id}`),
  });
}

/** Sekunder kvar till en tidpunkt, uppdaterat varje sekund. */
export function useSecondsLeft(until: string | null | undefined) {
  const calc = () => (until ? Math.max(0, Math.ceil((new Date(until).getTime() - Date.now()) / 1000)) : 0);
  const [left, setLeft] = useState(calc);
  useEffect(() => {
    setLeft(calc());
    if (!until) return;
    const t = setInterval(() => setLeft(calc()), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [until]);
  return left;
}
export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export interface SeasonRow { place: number; alias: string; points: number; wins: number; competitions: number; titles: number; mine: boolean }
export interface Season { year: number; years: number[]; competitions: number; leaderboard: SeasonRow[] }
export function useSeason(year: number | null) {
  return useQuery({
    queryKey: ['tavling-ar', year ?? 'nu'],
    queryFn: () => api<Season>(`/competitions/season${year ? `?year=${year}` : ''}`),
    refetchInterval: 30_000,
  });
}
