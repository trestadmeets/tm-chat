'use client';
import { useEffect, useState } from 'react';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api';
import { useChatClient, useChatStatus } from '@/lib/chat/context';
import { dateTime } from '@/lib/text';
import { Button, Dialog, ErrorBox, Field, Input } from '@/components/ui';

interface Device { id: string; name: string; lastSeen: number | null; verified: boolean; current: boolean }

/** Enheter som är inloggade i den krypterade chatten, med verifieringsstatus. */
export function ChatDevices() {
  const client = useChatClient();
  const status = useChatStatus();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [removing, setRemoving] = useState<Device[] | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void (async () => {
      const me = client.getSafeUserId();
      const { devices: list } = await client.getDevices();
      const crypto = client.getCrypto()!;
      const rows = await Promise.all(list.map(async (d) => {
        const st = await crypto.getDeviceVerificationStatus(me, d.device_id);
        return { id: d.device_id, name: d.display_name ?? d.device_id, lastSeen: d.last_seen_ts ?? null, verified: !!st?.crossSigningVerified, current: d.device_id === client.getDeviceId() };
      }));
      rows.sort((a, b) => Number(b.current) - Number(a.current) || (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
      if (live) setDevices(rows);
    })().catch(() => setError(new Error('Kunde inte hämta enheterna.')));
    return () => { live = false; };
  }, [client, version, status]);

  async function remove(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      await api('/matrix/devices/delete', { method: 'POST', body: { password, deviceIds: removing!.map((d) => d.id) } });
      setRemoving(null); setPassword(''); setVersion((v) => v + 1);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  if (status.kind === 'avstangd') return <p className="text-dampad">Chatten är inte i gång på servern.</p>;
  if (!client) return <p className="text-dampad">Laddar …</p>;
  const others = devices?.filter((d) => !d.current) ?? [];
  return (
    <div className="grid gap-3">
      <ErrorBox error={!removing ? error : null} />
      <ul className="grid gap-2">
        {devices?.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-4 rounded-md border border-linje bg-panel px-4 py-3">
            <div className="min-w-0">
              <p className="font-medium">{d.name} {d.current ? <span className="text-sm font-normal text-gront">(den här enheten)</span> : null}</p>
              <p className="flex flex-wrap items-center gap-x-3 text-sm text-dampad">
                {d.verified
                  ? <span className="inline-flex items-center gap-1 text-gront"><ShieldCheck size={14} />Verifierad</span>
                  : <span className="inline-flex items-center gap-1 text-varning"><ShieldAlert size={14} />Inte verifierad</span>}
                {d.lastSeen ? <span>Senast aktiv {dateTime(new Date(d.lastSeen).toISOString())}</span> : null}
              </p>
            </div>
            {!d.current ? <Button size="sm" variant="spok" onClick={() => setRemoving([d])}>Logga ut</Button> : null}
          </li>
        ))}
      </ul>
      {others.length > 1 ? <div><Button variant="fara" size="sm" onClick={() => setRemoving(others)}>Logga ut alla andra enheter</Button></div> : null}
      {status.kind === 'klar' && status.encryption === 'klar' ? (
        <p className="text-sm text-dampad">Tappat bort återställningsnyckeln? Så länge den här enheten är verifierad kan du läsa allt här. Nya enheter kan verifieras med den här enheten.</p>
      ) : null}
      <Dialog
        open={!!removing} onOpenChange={(v) => { if (!v) { setRemoving(null); setPassword(''); setError(null); } }}
        title={removing && removing.length > 1 ? 'Logga ut alla andra enheter?' : 'Logga ut enheten?'}
        description="Enheten kan inte längre läsa eller skicka meddelanden. Ange ditt lösenord för att bekräfta."
      >
        <form method="post" onSubmit={remove} className="grid gap-4">
          <Field label="Lösenord">{(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}</Field>
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="spok" onClick={() => setRemoving(null)}>Avbryt</Button>
            <Button type="submit" variant="fara" busy={busy}>Logga ut</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
