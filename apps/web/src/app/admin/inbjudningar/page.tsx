'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, MailPlus } from 'lucide-react';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/text';
import { Button, Dialog, Empty, ErrorBox, Field, Input, PageHeader, cx } from '@/components/ui';

interface Inv { id: string; email: string | null; maxUses: number; uses: number; expiresAt: string; revokedAt: string | null; createdAt: string; createdByName: string | null; active: boolean }

export default function InvitationsPage() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['admin', 'invitations'], queryFn: () => api<Inv[]>('/admin/invitations') });
  const [open, setOpen] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  async function revoke(id: string) {
    setActionError(null);
    try { await api(`/admin/invitations/${id}`, { method: 'DELETE' }); await qc.invalidateQueries({ queryKey: ['admin'] }); } catch (e) { setActionError(e); }
  }
  const state = (i: Inv) => i.revokedAt ? 'Återkallad' : i.uses >= i.maxUses ? 'Använd' : new Date(i.expiresAt) < new Date() ? 'Utgången' : 'Aktiv';

  return (
    <>
      <PageHeader title="Inbjudningar" description="Nya konton skapas bara via inbjudan. En inbjudan ger alltid enbart grundbehörigheten BAS."
        actions={<Button variant="primar" onClick={() => setOpen(true)}><MailPlus size={17} />Skapa inbjudan</Button>} />
      <ErrorBox error={error ?? actionError} />
      {data && data.length === 0 ? <Empty>Inga inbjudningar ännu.</Empty> : null}
      {data && data.length > 0 ? (
        <ul className="divide-y divide-linje rounded-lg border border-linje">
          {data.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <span className={cx('w-24 text-sm font-medium', i.active ? 'text-gront' : 'text-svag')}>{state(i)}</span>
              <span className="min-w-[12rem] flex-1">
                <span className="block">{i.email ?? 'Vem som helst med länken'}</span>
                <span className="block text-sm text-dampad">Använd {i.uses} av {i.maxUses}, gäller till {dateTime(i.expiresAt)}, skapad av {i.createdByName ?? '–'}</span>
              </span>
              {i.active ? <Button size="sm" variant="fara" onClick={() => revoke(i.id)}>Återkalla</Button> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {open ? <CreateInvite onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function CreateInvite({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [maxUses, setMaxUses] = useState(1);
  const [hours, setHours] = useState(72);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api<{ link: string }>('/admin/invitations', { method: 'POST', body: { maxUses, expiresInHours: hours, ...(email ? { email } : {}) } });
      setLink(r.link); await qc.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Skapa inbjudan" description="Skicka länken till personen, till exempel i ett sms. Den visas bara en gång.">
      {link ? (
        <div className="grid gap-4">
          <div className="flex items-center gap-2 rounded-md border border-linje bg-asfalt px-3 py-2.5">
            <code className="min-w-0 flex-1 break-all text-sm">{link}</code>
            <Button size="sm" variant="spok" onClick={async () => { await navigator.clipboard.writeText(link); setCopied(true); }}><Copy size={15} />{copied ? 'Kopierad' : 'Kopiera'}</Button>
          </div>
          <div className="flex justify-end"><Button variant="primar" onClick={onClose}>Klar</Button></div>
        </div>
      ) : (
        <form method="post" onSubmit={submit} className="grid gap-4">
          <Field label="E-post (valfritt)" hint="Om du anger en adress kan bara den användas vid registreringen.">{(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Antal användningar">{(id) => <Input id={id} type="number" min={1} max={100} value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} />}</Field>
            <Field label="Giltig i timmar">{(id) => <Input id={id} type="number" min={1} max={720} value={hours} onChange={(e) => setHours(Number(e.target.value))} />}</Field>
          </div>
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="spok" onClick={onClose}>Avbryt</Button>
            <Button type="submit" variant="primar" busy={busy}>Skapa inbjudan</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
