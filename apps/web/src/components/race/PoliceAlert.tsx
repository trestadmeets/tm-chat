'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Siren, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useChatClient } from '@/lib/chat/context';
import { uploadAttachment } from '@/lib/chat/attachments';
import { Button, Dialog, ErrorBox } from '@/components/ui';

export const POLICE_IMAGE = '/larm/polis-pa-plats.jpg';

interface Target { id: string; name: string; matrixRoomId: string; kind: 'lista' | 'tavling' }
type Result = Record<string, 'skickar' | 'ok' | 'fel'>;

/**
 * POLIS-knappen i infokanalerna (bara administratörer och superadmin). Samma bild går till Förarlista,
 * Kvällslista, Säsongslista och de tävlingskanaler som finns, oavsett i vilken av dem knappen trycks.
 * Servern väljer kanalerna och loggar larmet. Bilden krypteras och laddas upp en gång härifrån.
 */
export function PoliceAlertButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button" onClick={() => setOpen(true)} data-testid="polis-knapp"
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[#2b5fd9] bg-[#1d3f8f] px-2.5 text-sm font-bold tracking-wide text-white hover:brightness-125"
      >
        <Siren size={14} aria-hidden />POLIS
      </button>
      {open ? <PoliceDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function PoliceDialog({ onClose }: { onClose: () => void }) {
  const client = useChatClient();
  const { data } = useQuery({ queryKey: ['larm', 'polis'], queryFn: () => api<{ channels: Target[] }>('/alerts/police') });
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const channels = data?.channels ?? [];

  async function send() {
    if (!client) return;
    setBusy(true); setError(null);
    try {
      // Servern bestämmer kanalerna igen vid sändning och loggar larmet.
      const { channels: targets } = await api<{ channels: Target[] }>('/alerts/police', { method: 'POST', body: {} });
      setResult(Object.fromEntries(targets.map((t) => [t.id, 'skickar'])));
      const blob = await (await fetch(POLICE_IMAGE)).blob();
      const content = await uploadAttachment(client, new File([blob], 'polis-pa-plats.jpg', { type: 'image/jpeg' }));
      await Promise.all(targets.map(async (t) => {
        try {
          if (!client.getRoom(t.matrixRoomId)) throw new Error('Rummet är inte klart');
          await client.sendMessage(t.matrixRoomId, { ...content, body: 'POLIS PÅ PLATS – invänta ny info' } as never);
          setResult((r) => ({ ...r, [t.id]: 'ok' }));
        } catch {
          setResult((r) => ({ ...r, [t.id]: 'fel' }));
        }
      }));
    } catch (e) { setError(e); } finally { setBusy(false); }
  }

  const done = result && !busy;
  const shown = result ? channels.filter((c) => c.id in result) : channels;
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose(); }} title="POLIS PÅ PLATS"
      description="Bilden skickas till alla infokanaler på en gång. Den kan inte tas tillbaka härifrån.">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={POLICE_IMAGE} alt="POLIS PÅ PLATS. Invänta ny info. Lämna fri passage till bilar och gå ej över sträckan." className="mb-4 w-full rounded-md border border-linje" />
      <p className="mb-2 text-sm font-medium">{shown.length === 1 ? 'Går till 1 kanal' : `Går till ${shown.length} kanaler`}</p>
      <ul className="mb-4 grid gap-1 text-sm" aria-label="Kanaler som får larmet">
        {shown.map((c) => (
          <li key={c.id} className="flex items-center gap-2">
            {result?.[c.id] === 'ok' ? <Check size={15} className="text-gront" aria-label="Skickat" />
              : result?.[c.id] === 'fel' ? <X size={15} className="text-brom" aria-label="Kunde inte skickas" />
              : <span className="inline-block size-[15px]" aria-hidden />}
            <span>{c.name}</span>
            {c.kind === 'tavling' ? <span className="text-svag">tävling</span> : null}
          </li>
        ))}
      </ul>
      <ErrorBox error={error} />
      {done && Object.values(result).some((v) => v === 'fel') ? (
        <p role="alert" className="mb-3 text-sm text-brom">Larmet kom inte fram till alla kanaler. Skicka bilden manuellt där det står ett kryss.</p>
      ) : null}
      <div className="mt-2 flex justify-end gap-2">
        {done ? <Button variant="primar" onClick={onClose}>Klar</Button> : (
          <>
            <Button variant="spok" onClick={onClose} disabled={busy}>Avbryt</Button>
            <Button onClick={() => void send()} busy={busy} disabled={!client || !channels.length}
              className="border-[#2b5fd9] bg-[#1d3f8f] font-bold text-white hover:bg-[#1d3f8f] hover:brightness-125">
              <Siren size={16} aria-hidden />Skicka POLIS-larm
            </Button>
          </>
        )}
      </div>
    </Dialog>
  );
}
