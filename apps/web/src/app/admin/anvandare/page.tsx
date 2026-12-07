'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus, Search, Copy } from 'lucide-react';
import { ROLES, VERIFICATION_LABELS, ROLE_KEYS } from '@tm/shared';
import { api } from '@/lib/api';
import { useCan } from '@/lib/session';
import { date } from '@/lib/text';
import { Avatar, Button, Dialog, Empty, ErrorBox, Field, Input, PageHeader, Roles, VerificationStatus } from '@/components/ui';

interface Row {
  id: string; username: string; email: string | null; status: string; createdAt: string; lastSeenAt: string | null;
  displayName: string; verification: string; roles: string[];
}

const select = 'h-10 rounded-md border border-linje bg-asfalt px-2.5 text-[0.95rem] text-text focus:border-natrium focus:outline-none';

export default function UsersPage() {
  const can = useCan();
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [verification, setVerification] = useState('');
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), ...(q ? { q } : {}), ...(role ? { role } : {}), ...(status ? { status } : {}), ...(verification ? { verification } : {}) });
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin', 'users', params.toString()],
    queryFn: () => api<{ users: Row[]; total: number; pageSize: number }>(`/admin/users?${params}`),
    placeholderData: (p) => p,
  });
  const [creating, setCreating] = useState(false);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <PageHeader
        title="Användare"
        description="Sök, filtrera och öppna en användare för att hantera verifiering, roller och behörigheter."
        actions={can('user.manage') ? <Button variant="primar" onClick={() => setCreating(true)}><UserPlus size={17} />Skapa användare</Button> : null}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <label className="relative min-w-[14rem] flex-1">
          <span className="sr-only">Sök</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-svag" aria-hidden />
          <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Sök på namn, användarnamn eller e-post" className="pl-9" />
        </label>
        <select aria-label="Roll" className={select} value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
          <option value="">Alla roller</option>
          {ROLE_KEYS.map((k) => <option key={k} value={k}>{ROLES[k].name}</option>)}
        </select>
        <select aria-label="Verifiering" className={select} value={verification} onChange={(e) => { setVerification(e.target.value); setPage(1); }}>
          <option value="">All verifiering</option>
          {Object.entries(VERIFICATION_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Kontostatus" className={select} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">Aktiva och inaktiverade</option>
          <option value="aktiv">Aktiva</option>
          <option value="inaktiverad">Inaktiverade</option>
          <option value="raderad">Raderade</option>
        </select>
      </div>

      <ErrorBox error={error} />
      {isLoading ? <p className="text-dampad">Laddar …</p> : data && data.users.length === 0 ? <Empty>Inga användare matchar sökningen.</Empty> : null}
      {data && data.users.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-linje">
          <table className="w-full min-w-[44rem] text-left text-[0.95rem]">
            <thead className="border-b border-linje bg-panel text-sm text-dampad">
              <tr><th className="px-4 py-2.5 font-medium">Alias</th><th className="px-4 py-2.5 font-medium">Roller</th><th className="px-4 py-2.5 font-medium">Verifiering</th><th className="px-4 py-2.5 font-medium">Senast aktiv</th></tr>
            </thead>
            <tbody className="divide-y divide-linje">
              {data.users.map((u) => (
                <tr key={u.id} className="hover:bg-panel">
                  <td className="px-4 py-2.5">
                    <Link href={`/admin/anvandare/${u.id}`} className="flex items-center gap-3">
                      <Avatar name={u.displayName} />
                      <span className="min-w-0">
                        <span className="block font-medium">{u.displayName}{u.status !== 'aktiv' ? <span className="ml-2 text-sm font-normal text-brom">{u.status === 'inaktiverad' ? 'Inaktiverad' : 'Raderad'}</span> : null}</span>
                        <span className="block text-sm text-dampad">@{u.username}</span>
                      </span>
                    </Link>
                  </td>
                  <td className="px-4 py-2.5"><Roles roles={u.roles} /></td>
                  <td className="px-4 py-2.5"><VerificationStatus status={u.verification} /></td>
                  <td className="px-4 py-2.5 text-dampad">{date(u.lastSeenAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {pages > 1 ? (
        <div className="mt-4 flex items-center gap-3">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Föregående</Button>
          <span className="text-sm text-dampad">Sida {page} av {pages}</span>
          <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Nästa</Button>
        </div>
      ) : null}
      <CreateUserDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

function CreateUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [f, setF] = useState({ username: '', displayName: '', email: '' });
  const [result, setResult] = useState<{ id: string; temporaryPassword: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const close = (v: boolean) => { onOpenChange(v); if (!v) { setResult(null); setF({ username: '', displayName: '', email: '' }); setError(null); } };

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api<{ id: string; temporaryPassword: string }>('/admin/users', { method: 'POST', body: { username: f.username, displayName: f.displayName, ...(f.email ? { email: f.email } : {}) } });
      setResult(r);
      await qc.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onOpenChange={close} title="Skapa användare" description="Kontot får grundbehörighet (BAS). Roller ges separat efter verifiering.">
      {result ? (
        <div className="grid gap-4">
          <p>Kontot är skapat. Ge personen det här tillfälliga lösenordet. Det visas bara nu och måste bytas vid första inloggningen.</p>
          <div className="flex items-center gap-2 rounded-md border border-linje bg-asfalt px-3 py-2.5">
            <code className="flex-1 text-[1.05rem] tracking-wide">{result.temporaryPassword}</code>
            <Button size="sm" variant="spok" onClick={() => navigator.clipboard.writeText(result.temporaryPassword)} aria-label="Kopiera lösenordet"><Copy size={15} />Kopiera</Button>
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={() => close(false)}>Stäng</Button>
            <Button variant="primar" onClick={() => router.push(`/admin/anvandare/${result.id}`)}>Öppna användaren</Button>
          </div>
        </div>
      ) : (
        <form method="post" onSubmit={submit} className="grid gap-4">
          <Field label="Alias" hint="Det enda andra medlemmar ser. Inte personens riktiga namn.">{(id) => <Input id={id} value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} required minLength={2} maxLength={24} />}</Field>
          <Field label="Användarnamn" hint="a–z, 0–9, punkt, bindestreck och understreck.">{(id) => <Input id={id} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} required minLength={3} maxLength={32} />}</Field>
          <Field label="E-post (valfritt)">{(id) => <Input id={id} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="spok" onClick={() => close(false)}>Avbryt</Button>
            <Button type="submit" variant="primar" busy={busy}>Skapa användare</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
