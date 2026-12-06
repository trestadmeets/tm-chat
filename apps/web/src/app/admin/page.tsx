'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { auditLabel, dateTime, roleName } from '@/lib/text';
import { PageHeader } from '@/components/ui';

interface Overview {
  stats: null | { totalUsers: number; activeUsers: number; newUsers: number; drivers: number; unverified: number; awaitingPhysical: number; channels: number; groupChats: number; openInvitations: number };
  recent?: { id: number; action: string; createdAt: string; actorName: string | null; targetName: string | null; targetId: string | null }[];
}

export default function AdminOverview() {
  const { data } = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<Overview>('/admin/overview') });
  if (!data) return <p className="text-dampad">Laddar …</p>;
  if (!data.stats) {
    return (
      <>
        <PageHeader title="Översikt" />
        <p className="max-w-[60ch] text-dampad">Här hanterar moderatorer rapporterade meddelanden och varningar. Den delen byggs tillsammans med chatten.</p>
      </>
    );
  }
  const s = data.stats;
  const figures: { label: string; value: number; href?: string; note?: string }[] = [
    { label: 'Användare', value: s.totalUsers, href: '/admin/anvandare' },
    { label: 'Aktiva senaste 30 dagarna', value: s.activeUsers },
    { label: 'Nya senaste 7 dagarna', value: s.newUsers },
    { label: 'Verifierade förare', value: s.drivers, href: '/admin/verifieringar?tab=forare' },
    { label: 'Ej verifierade', value: s.unverified, href: '/admin/verifieringar', note: s.awaitingPhysical ? `${s.awaitingPhysical} väntar på möte` : undefined },
    { label: 'Kanaler', value: s.channels },
    { label: 'Gruppchattar', value: s.groupChats },
    { label: 'Öppna inbjudningar', value: s.openInvitations, href: '/admin/inbjudningar' },
  ];
  return (
    <>
      <PageHeader title="Översikt" />
      <dl className="grid grid-cols-2 border-l border-t border-linje sm:grid-cols-4">
        {figures.map((f) => {
          const body = (
            <>
              <dt className="text-sm text-dampad">{f.label}</dt>
              <dd className="rubrik mt-1 text-[1.9rem] leading-none tabular-nums">{f.value}</dd>
              {f.note ? <dd className="mt-1.5 text-sm text-varning">{f.note}</dd> : null}
            </>
          );
          const cls = 'block border-b border-r border-linje px-4 py-4';
          return f.href
            ? <Link key={f.label} href={f.href} className={`${cls} hover:bg-panel`}>{body}</Link>
            : <div key={f.label} className={cls}>{body}</div>;
        })}
      </dl>
      <p className="mt-3 text-sm text-svag">Antal meddelanden och rapporter visas här när den krypterade chatten är på plats.</p>

      {data.recent?.length ? (
        <section className="mt-10">
          <h2 className="rubrik mb-3 text-base">Senaste händelser</h2>
          <ul className="divide-y divide-linje rounded-lg border border-linje">
            {data.recent.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-[0.95rem]">
                <span>
                  <span className="font-medium">{auditLabel(r.action)}</span>
                  {r.targetName ? <span className="text-dampad"> för {r.targetName}{r.targetId && r.action.startsWith('roll') ? ` (${roleName(r.targetId)})` : ''}</span> : null}
                  <span className="text-dampad"> av {r.actorName ?? 'systemet'}</span>
                </span>
                <time className="text-sm text-svag">{dateTime(r.createdAt)}</time>
              </li>
            ))}
          </ul>
          <Link href="/admin/logg" className="mt-3 inline-block text-sm text-natrium hover:underline">Hela revisionsloggen</Link>
        </section>
      ) : null}
    </>
  );
}
