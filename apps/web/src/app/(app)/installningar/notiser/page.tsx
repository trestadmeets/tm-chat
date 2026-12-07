'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { currentSubscription, disablePush, enablePush, guessPlatform, isStandalone, pushSupported } from '@/lib/pwa';
import { Button, Dialog, ErrorBox, Switch } from '@/components/ui';
import { InstallSteps } from '@/components/InstallGuide';

type Category = 'platser' | 'polis' | 'tavling' | 'dm' | 'grupper' | 'infokanaler' | 'kanaler';
type Settings = Record<Category, boolean>;

const CATEGORIES: { key: Category; label: string; hint: string }[] = [
  { key: 'platser', label: 'Nya platser', hint: 'När en plats släpps i en lista du får se. Notisen säger aldrig var.' },
  { key: 'polis', label: 'POLIS-larm', hint: 'När administratörerna larmar i infokanalerna.' },
  { key: 'tavling', label: 'Tävlingar', hint: 'Din betalning, lottningen och när en tävling du är med i avslutas.' },
  { key: 'dm', label: 'Direktmeddelanden', hint: 'Bara vem som skrev, aldrig texten.' },
  { key: 'grupper', label: 'Grupper', hint: 'Nya meddelanden i grupper du är med i.' },
  { key: 'infokanaler', label: 'Infokanaler', hint: 'Meddelanden i Förarlista, Kvällslista, Säsongslista och tävlingskanalerna, om du har tillgång till dem.' },
  { key: 'kanaler', label: 'Övriga kanaler', hint: 'Varje nytt meddelande i de allmänna kanalerna. Avstängt från början.' },
];

type Device = 'laddar' | 'stods-ej' | 'iphone-webblasare' | 'av' | 'nekad' | 'pa';

export default function NotificationSettings() {
  const qc = useQueryClient();
  const [device, setDevice] = useState<Device>('laddar');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [guide, setGuide] = useState(false);
  const [testSent, setTestSent] = useState<number | null>(null);

  const cfg = useQuery({ queryKey: ['push', 'config'], queryFn: () => api<{ enabled: boolean }>('/push/config') });
  const settings = useQuery({ queryKey: ['push', 'settings'], queryFn: () => api<{ settings: Settings; devices: number }>('/push/settings') });

  async function refreshDevice() {
    // På iPhone finns notiser bara i appen på hemskärmen.
    if (guessPlatform() === 'iphone' && !isStandalone()) return setDevice('iphone-webblasare');
    if (!pushSupported()) return setDevice('stods-ej');
    if (Notification.permission === 'denied') return setDevice('nekad');
    setDevice((await currentSubscription()) && Notification.permission === 'granted' ? 'pa' : 'av');
  }
  useEffect(() => { void refreshDevice(); }, []);

  async function turnOn() {
    setBusy(true); setError(null);
    try {
      const r = await enablePush();
      if (r === 'av-pa-servern') setError(new Error('Pushnotiser är inte påslagna på servern ännu.'));
      await refreshDevice();
      await qc.invalidateQueries({ queryKey: ['push', 'settings'] });
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  async function turnOff() {
    setBusy(true); setError(null);
    try { await disablePush(); await refreshDevice(); await qc.invalidateQueries({ queryKey: ['push', 'settings'] }); }
    catch (e) { setError(e); } finally { setBusy(false); }
  }

  const save = useMutation({
    mutationFn: (patch: Partial<Settings>) => api<{ settings: Settings }>('/push/settings', { method: 'PUT', body: patch }),
    onSuccess: (r) => qc.setQueryData(['push', 'settings'], (old: { devices: number } | undefined) => ({ devices: old?.devices ?? 0, settings: r.settings })),
  });
  const test = useMutation({
    mutationFn: () => api<{ sent: number }>('/push/test', { method: 'POST' }),
    onSuccess: (r) => setTestSent(r.sent),
  });

  const s = settings.data?.settings;

  return (
    <div className="grid gap-10">
      <section aria-labelledby="enhet" className="grid gap-3">
        <h2 id="enhet" className="text-[1.05rem] font-medium">Den här enheten</h2>
        {cfg.data && !cfg.data.enabled ? (
          <p className="text-dampad">Pushnotiser är inte påslagna på servern ännu.</p>
        ) : device === 'iphone-webblasare' ? (
          <div className="grid gap-3">
            <p className="text-dampad">På iPhone kommer notiserna bara till appen på hemskärmen. Lägg till den först och öppna den därifrån.</p>
            <Button className="justify-self-start" onClick={() => setGuide(true)}>Visa hur</Button>
          </div>
        ) : device === 'stods-ej' ? (
          <p className="text-dampad">Den här webbläsaren kan inte ta emot pushnotiser. Använd Chrome på Android, eller appen på hemskärmen på iPhone.</p>
        ) : device === 'nekad' ? (
          <p className="text-dampad">Notiser är blockerade för Trestad Meets i webbläsarens eller telefonens inställningar. Tillåt dem där och ladda om sidan.</p>
        ) : device === 'pa' ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-gront" role="status">Notiser är på för den här enheten.</span>
            <Button size="sm" busy={test.isPending} onClick={() => { setTestSent(null); test.mutate(); }}>Skicka en testnotis</Button>
            <Button size="sm" variant="spok" busy={busy} onClick={() => void turnOff()}>Stäng av</Button>
            {testSent === 0 ? <span className="text-sm text-dampad">Testnotisen kom inte fram. Stäng av och slå på igen.</span> : null}
          </div>
        ) : device === 'av' ? (
          <div className="grid gap-2">
            <p className="text-dampad">Få en notis när något händer, även när appen är stängd. Ett tryck på notisen öppnar rätt sida.</p>
            <Button variant="primar" className="justify-self-start" busy={busy} onClick={() => void turnOn()}>Slå på notiser</Button>
          </div>
        ) : null}
        <ErrorBox error={error} />
        {settings.data && settings.data.devices > 0 ? (
          <p className="text-sm text-svag">{settings.data.devices === 1 ? 'En enhet får' : `${settings.data.devices} enheter får`} dina notiser. När du loggar ut på en enhet slutar den få notiser.</p>
        ) : null}
        {device !== 'iphone-webblasare' && !isStandalone() ? (
          <button type="button" onClick={() => setGuide(true)} className="justify-self-start text-sm text-dampad underline underline-offset-2 hover:text-text">
            Lägg appen på hemskärmen
          </button>
        ) : null}
      </section>

      <section aria-labelledby="vad" className="grid gap-1">
        <h2 id="vad" className="text-[1.05rem] font-medium">Vad du får notiser om</h2>
        <p className="mb-3 text-sm text-dampad">Du får bara notiser om det du själv har tillgång till. Inställningarna gäller alla dina enheter.</p>
        <ul className="divide-y divide-linje border-y border-linje">
          {CATEGORIES.map((c) => (
            <li key={c.key} className="flex items-center justify-between gap-4 py-3">
              <span>
                <span className="block">{c.label}</span>
                <span className="block text-sm text-dampad">{c.hint}</span>
              </span>
              <Switch label={c.label} checked={s?.[c.key] ?? false} disabled={!s || save.isPending}
                onChange={(v) => save.mutate({ [c.key]: v })} />
            </li>
          ))}
        </ul>
        <ErrorBox error={save.error} />
      </section>

      <Dialog open={guide} onOpenChange={setGuide} title="Lägg appen på hemskärmen"
        description="Då får Trestad Meets en egen ikon, öppnas som en app och kan skicka notiser även när den är stängd.">
        <InstallSteps initial={guessPlatform()} />
      </Dialog>
    </div>
  );
}
