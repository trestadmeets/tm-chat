'use client';
import { useEffect, useRef, useState } from 'react';
import jsQR, { type QRCode } from 'jsqr';
import { Button, ErrorBox, Field, Input } from '@/components/ui';

/**
 * Kameraskanner för QR-koder (bakre kameran på mobilen), med inklistring som reserv.
 * onCode anropas en gång per kod; kastar den ett fel visas felet och skannern fortsätter.
 */
export function QrScanner({ onCode, paused = false }: { onCode: (code: string) => Promise<void>; paused?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const handling = useRef(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  async function handle(code: string) {
    if (handling.current) return;
    handling.current = true;
    setBusy(true); setError(null);
    try { await onCodeRef.current(code.trim()); } catch (e) { setError(e); } finally { setBusy(false); handling.current = false; }
  }

  const camera = useQrCamera(video, (hit) => void handle(hit.data), pausedRef);

  return (
    <div className="grid gap-4">
      {camera !== 'saknas' ? (
        <div className="relative aspect-square w-full overflow-hidden rounded-md bg-black">
          <video ref={video} muted playsInline className="size-full object-cover" aria-label="Kamerabild" />
          <div aria-hidden className="pointer-events-none absolute inset-[18%] rounded-lg border-2 border-natrium/80" />
          {camera === 'startar' ? <p className="absolute inset-x-0 bottom-3 text-center text-sm text-white/80">Startar kameran …</p> : null}
          {busy ? <p className="absolute inset-x-0 bottom-3 text-center text-sm text-white">Söker …</p> : null}
        </div>
      ) : (
        <p className="text-dampad">Kameran kunde inte startas. Tillåt kameran i webbläsaren, eller klistra in koden nedan.</p>
      )}
      <form method="post" onSubmit={(e) => { e.preventDefault(); void handle(manual); }} className="grid gap-2">
        <Field label="Eller klistra in koden">{(id) => <Input id={id} value={manual} onChange={(e) => setManual(e.target.value)} autoComplete="off" spellCheck={false} />}</Field>
        <div><Button type="submit" busy={busy} disabled={!manual.trim()}>Sök upp</Button></div>
      </form>
      <ErrorBox error={error} />
    </div>
  );
}

/**
 * Startar kameran och läser QR-koder ur bilden. onHit får hela träffen, så att binära koder
 * (t.ex. vid verifiering av enheter) också kan läsas. Samma kod rapporteras inte om och om igen.
 */
export function useQrCamera(video: React.RefObject<HTMLVideoElement | null>, onHit: (hit: QRCode) => void, paused?: React.RefObject<boolean>) {
  const [camera, setCamera] = useState<'startar' | 'pa' | 'saknas'>('startar');
  const onHitRef = useRef(onHit);
  onHitRef.current = onHit;
  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let last = '';
    let lastAt = 0;
    const tick = () => {
      if (stopped) return;
      const v = video.current;
      if (!paused?.current && v && ctx && v.readyState >= 2 && v.videoWidth) {
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const hit = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        const key = hit ? hit.binaryData.join(',') : '';
        if (hit && key && (key !== last || Date.now() - lastAt > 5000)) { last = key; lastAt = Date.now(); onHitRef.current(hit); }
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
  return camera;
}
