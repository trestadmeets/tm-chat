'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Search, ShieldCheck, ShieldX } from 'lucide-react';
import { api } from '@/lib/api';
import { auditLabel, dateTime, roleName, verificationLabel } from '@/lib/text';
import { Button, ErrorBox, Input, PageHeader } from '@/components/ui';

interface Entry {
  id: number; createdAt: string; action: string; targetType: string | null; targetId: string | null;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; ipPrefix: string | null;
  actorId: string | null; actorName: string | null; targetUserId: string | null; targetName: string | null;
}
interface Page { entries: Entry[]; nextBefore: number | null; chainIntact: boolean; brokenAt: number | null }

function describe(e: Entry): string | null {
  if (e.targetType === 'roll' && e.targetId) return roleName(e.targetId) + (e.after?.anteckning ? `, ”${e.after.anteckning}”` : '') + (e.after?.orsak === 'utgangen' ? ', tiden gick ut' : e.after?.orsak ? `, ”${e.after.orsak}”` : '');
  if (e.action === 'verifiering.andrad') return `${verificationLabel(String(e.before?.status))} → ${verificationLabel(String(e.after?.status))}${e.after?.anteckning ? `, ”${e.after.anteckning}”` : ''}`;
  if (e.targetType === 'behorighet') return `${e.targetId} (${e.after?.effekt === 'deny' || e.before?.effekt === 'deny' ? 'nekas' : 'tillåts'})`;
  if (e.action === 'kanal.wipe') return `${e.after?.kanal}: ${e.after?.stangd ? 'stängd' : `${e.after?.rollerBorttagna} roller borttagna`}, ${e.after?.personer} personer påverkade`;
  if (e.action === 'race.slappt') return Number(e.after?.fordrojningMinuter) ? `publiken efter ${e.after?.fordrojningMinuter} min` : 'förare och publik samtidigt';
  if (e.action === 'larm.polis') return Array.isArray(e.after?.kanaler) ? (e.after.kanaler as string[]).join(', ') : null;
  if (e.after?.orsak === 'utgangen') return 'Tiden gick ut';
  if (e.after?.orsak) return `”${e.after.orsak}”`;
  return null;
}

export default function AuditPage() {
  const [q, setQ] = useState('');
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, error } = useInfiniteQuery({
    queryKey: ['admin', 'audit', q],
    queryFn: ({ pageParam }) => api<Page>(`/admin/audit?${new URLSearchParams({ ...(q ? { q } : {}), ...(pageParam ? { before: String(pageParam) } : {}) })}`),
    initialPageParam: 0,
    getNextPageParam: (p) => p.nextBefore ?? undefined,
  });
  const first = data?.pages[0];
  const entries = data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <>
      <PageHeader title="Revisionslogg" description="Varje administrativ ändring sparas här: vem som gjorde vad, för vem, och när. Loggen kan inte ändras eller raderas." />
      {first ? (
        first.chainIntact
          ? <p className="mb-4 flex items-center gap-2 text-sm text-gront"><ShieldCheck size={16} />Loggen är obruten: varje post är kontrollerad mot föregående.</p>
          : <p role="alert" className="mb-4 flex items-center gap-2 text-sm text-brom"><ShieldX size={16} />Loggen har manipulerats vid post {first.brokenAt}. Kontakta en superadmin.</p>
      ) : null}
      <label className="relative mb-4 block max-w-[24rem]">
        <span className="sr-only">Sök</span>
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-svag" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Sök på person eller händelse" className="pl-9" />
      </label>
      <ErrorBox error={error} />
      <div className="overflow-x-auto rounded-lg border border-linje">
        <table className="w-full min-w-[50rem] text-left text-[0.95rem]">
          <thead className="border-b border-linje bg-panel text-sm text-dampad">
            <tr><th className="px-4 py-2.5 font-medium">Tid</th><th className="px-4 py-2.5 font-medium">Händelse</th><th className="px-4 py-2.5 font-medium">Berörd</th><th className="px-4 py-2.5 font-medium">Utförd av</th></tr>
          </thead>
          <tbody className="divide-y divide-linje">
            {entries.map((e) => (
              <tr key={e.id} className="align-top">
                <td className="whitespace-nowrap px-4 py-2.5 text-dampad">{dateTime(e.createdAt)}</td>
                <td className="px-4 py-2.5">
                  <span className="font-medium">{auditLabel(e.action)}</span>
                  {describe(e) ? <span className="block text-sm text-dampad">{describe(e)}</span> : null}
                  {/* IP-nätet är krypterat i databasen och skickas bara till superadmin. */}
                  {e.ipPrefix ? <span className="block text-xs text-svag">Nät: {e.ipPrefix}</span> : null}
                </td>
                <td className="px-4 py-2.5">{e.targetUserId ? <Link className="hover:underline" href={`/admin/anvandare/${e.targetUserId}`}>{e.targetName}</Link> : '–'}</td>
                <td className="px-4 py-2.5">{e.actorId ? <Link className="hover:underline" href={`/admin/anvandare/${e.actorId}`}>{e.actorName}</Link> : <span className="text-dampad">Systemet</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hasNextPage ? <div className="mt-4"><Button onClick={() => fetchNextPage()} busy={isFetchingNextPage}>Visa äldre</Button></div> : null}
    </>
  );
}
