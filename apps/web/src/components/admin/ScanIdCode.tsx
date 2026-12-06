'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import jsQR from 'jsqr';
import { ScanLine } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, Dialog, ErrorBox, Field, Input } from '@/components/ui';

interface Scanned { id: string; username: string; displayName: string; verification: string }

/**
 * Skannar personens QR-kod med kameran (eller tar emot koden inklistrad) och öppnar personens sida.
 * Skanningen verifierar ingen – administratören kontrollerar personen och verifierar där.
 */
export function ScanIdCodeButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primar" onClick={() => setOpen(true)}><ScanLine size={16} />Skanna QR-kod</Button>
      <Dialog open={open} onOpenChange={setOpen} title="Skanna QR-kod" description="Be personen visa sin kod i appen. Kontrollera sedan att det är rätt person innan du verifierar.">
        {open ? <Scanner /> : null}
      </Dialog>
    </>
  );
}

function Scanner() {
  const router = useRouter();
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<'startar' | 'pa' | 'saknas'>('startar');
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const handled = useRef(false);

  async function lookup(code: string) {
    if (handled.current) return;
    handled.current = true;
    setBusy(true); setError(null);
    try {
      const { user } = await api<{ user: Scanned }>('/admin/verifications/scan', { method: 'POST', body: { code } });
      router.push(`/admin/anvandare/${user.id}`);
    } catch (e) {
      setError(e);
      handled.current = false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let lastTried = '';
    const tick = () => {
      if (stopped) return;
      const v = video.current;
      if (v && ctx && v.readyState >= 2 && v.videoWidth) {
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const hit = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        // Samma ogiltiga kod prövas inte om och om igen.
        if (hit?.data && hit.data !== lastTried) { lastTried = hit.data; void lookup(hit.data); }
      }
      raf = requestAnimationFrame(tick);
    };
    if (!navigator.mediaDevices?.getUserMedia) { setCamera('saknas'); return; }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then((s) => {
        if (stopped) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        if (video.current) { video.current.srcObject = s; void video.current.play(); }
        setCamera('pa');
        raf = requestAnimationFrame(tick);
      })
      .catch(() => setCamera('saknas'));
    return () => { stopped = true; cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="grid gap-4">
      {camera !== 'saknas' ? (
        <div className="relative aspect-square w-full overflow-hidden rounded-md bg-black">
          <video ref={video} muted playsInline className="size-full object-cover" aria-label="Kamerabild" />
          <div aria-hidden className="pointer-events-none absolute inset-[18%] rounded-lg border-2 border-natrium/80" />
          {camera === 'startar' ? <p className="absolute inset-x-0 bottom-3 text-center text-sm text-white/80">Startar kameran …</p> : null}
          {busy ? <p className="absolute inset-x-0 bottom-3 text-center text-sm text-white">Söker upp personen …</p> : null}
        </div>
      ) : (
        <p className="text-dampad">Kameran kunde inte startas. Tillåt kameran i webbläsaren, eller klistra in koden nedan.</p>
      )}
      <form method="post" onSubmit={(e) => { e.preventDefault(); handled.current = false; void lookup(manual); }} className="grid gap-2">
        <Field label="Eller klistra in koden">{(id) => <Input id={id} value={manual} onChange={(e) => setManual(e.target.value)} autoComplete="off" spellCheck={false} />}</Field>
        <div><Button type="submit" busy={busy} disabled={!manual.trim()}>Sök upp</Button></div>
      </form>
      <ErrorBox error={error} />
    </div>
  );
}
