'use client';
import Link from 'next/link';
import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { api } from '@/lib/api';
import { ScanIdCodeButton } from '@/components/admin/ScanIdCode';
import { date, dateTime, roleName } from '@/lib/text';
import { Avatar, Empty, ErrorBox, Input, PageHeader, Roles, VerificationStatus, cx } from '@/components/ui';

const TABS = [
  ['ej_verifierade', 'Ej verifierade'], ['verifierade', 'Verifierade'], ['forare', 'Förare'], ['kvallslista', 'Kvällslistan'],
  ['sasongslista', 'Säsongslistan'], ['avslagna', 'Avslagna'], ['aterkallade', 'Återkallade'],
] as const;
type Tab = (typeof TABS)[number][0];

interface Row {
  id: string; username: string; displayName: string; verification: string; roles: string[];
  lastVerificationAt: string; responsibleAdmin: string | null; grantedAt?: string; note?: string | null; grantedByName?: string | null;
}
interface Revoked { id: number; userId: string; username: string; displayName: string; role: string; revokedAt: string; revokeReason: string | null; revokedByName: string | null }

const REASONS: Record<string, string> = {
  verifiering_aterkallad: 'Verifieringen återkallades', verifiering_avslagen: 'Verifieringen avslogs', konto_raderat: 'Kontot raderades',
};

function Verifications() {
  const sp = useSearchParams();
  const router = useRouter();
  const tab = (TABS.find(([k]) => k === sp.get('tab'))?.[0] ?? 'ej_verifierade') as Tab;
  const [q, setQ] = useState('');
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin', 'verifications', tab, q],
    queryFn: () => api<{ rows: Row[]; revokedRoles?: Revoked[] }>(`/admin/verifications?tab=${tab}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    placeholderData: (p) => p,
  });
  const isList = tab === 'forare' || tab === 'kvallslista' || tab === 'sasongslista';

  return (
    <>
      <PageHeader title="Verifieringar" description="Alla som har träffats och verifierats fysiskt, och vilka behörigheter de har fått. Skanna personens QR-kod på plats, eller öppna en person för att ändra något." actions={<ScanIdCodeButton />} />
      <div role="tablist" aria-label="Urval" className="mb-5 flex gap-1 overflow-x-auto border-b border-linje">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => router.replace(`/admin/verifieringar?tab=${k}`)}
            className={cx('shrink-0 border-b-2 px-3 pb-2.5 pt-1 text-[0.95rem]', tab === k ? 'border-natrium text-text' : 'border-transparent text-dampad hover:text-text')}>
            {label}
          </button>
        ))}
      </div>
      <label className="relative mb-4 block max-w-[24rem]">
        <span className="sr-only">Sök</span>
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-svag" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Sök på namn eller användarnamn" className="pl-9" />
      </label>
      <ErrorBox error={error} />
      {isLoading ? <p className="text-dampad">Laddar …</p> : null}
      {data && data.rows.length === 0 && !data.revokedRoles?.length ? <Empty>Ingen i det här urvalet.</Empty> : null}
      {data && data.rows.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-linje">
          <table className="w-full min-w-[48rem] text-left text-[0.95rem]">
            <thead className="border-b border-linje bg-panel text-sm text-dampad">
              <tr>
                <th className="px-4 py-2.5 font-medium">Person</th>
                <th className="px-4 py-2.5 font-medium">Roller</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">{isList ? 'Tillagd' : 'Senaste verifiering'}</th>
                <th className="px-4 py-2.5 font-medium">Ansvarig administratör</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-linje">
              {data.rows.map((r) => (
                <tr key={r.id} className="hover:bg-panel">
                  <td className="px-4 py-2.5">
                    <Link href={`/admin/anvandare/${r.id}`} className="flex items-center gap-3">
                      <Avatar name={r.displayName} />
                      <span><span className="block font-medium">{r.displayName}</span><span className="block text-sm text-dampad">@{r.username}</span></span>
                    </Link>
                  </td>
                  <td className="px-4 py-2.5"><Roles roles={r.roles} /></td>
                  <td className="px-4 py-2.5"><VerificationStatus status={r.verification} /></td>
                  <td className="px-4 py-2.5 text-dampad">
                    {isList ? date(r.grantedAt) : date(r.lastVerificationAt)}
                    {isList && r.note ? <span className="block text-sm text-text">”{r.note}”</span> : null}
                  </td>
                  <td className="px-4 py-2.5 text-dampad">{(isList ? r.grantedByName : r.responsibleAdmin) ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {data?.revokedRoles?.length ? (
        <section className="mt-8">
          <h2 className="rubrik mb-3 text-base">Återkallade roller</h2>
          <ul className="divide-y divide-linje rounded-lg border border-linje">
            {data.revokedRoles.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5">
                <span>
                  <Link href={`/admin/anvandare/${r.userId}`} className="font-medium hover:underline">{r.displayName}</Link>
                  <span className="text-dampad"> förlorade {roleName(r.role)}{r.revokeReason ? `: ${REASONS[r.revokeReason] ?? r.revokeReason}` : ''}</span>
                </span>
                <span className="text-sm text-svag">{dateTime(r.revokedAt)}, {r.revokedByName ?? 'systemet'}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export default function VerificationsPage() {
  return <Suspense><Verifications /></Suspense>;
}
