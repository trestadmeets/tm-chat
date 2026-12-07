'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { BellRing, Download, EllipsisVertical, Compass, Globe, Share, SquarePlus } from 'lucide-react';
import { Button, Dialog, cx } from '@/components/ui';
import { canPromptInstall, guessPlatform, installGuideSeen, onInstallChange, promptInstall, shouldShowInstallGuide, type Platform } from '@/lib/pwa';

type Step = { icon: ReactNode; text: ReactNode };

const IPHONE: Step[] = [
  { icon: <Compass size={18} />, text: <>Öppna Trestad Meets i <b>Safari</b>. Andra webbläsare på iPhone kan inte lägga till appen med notiser.</> },
  { icon: <Share size={18} />, text: <>Tryck på <b>Dela</b>, rutan med pilen uppåt, längst ned på skärmen (överst på iPad).</> },
  { icon: <SquarePlus size={18} />, text: <>Bläddra ned och välj <b>Lägg till på hemskärmen</b>. Tryck sedan på <b>Lägg till</b>.</> },
  { icon: <BellRing size={18} />, text: <>Öppna appen från ikonen på hemskärmen och slå på notiserna under <b>Inställningar → Notiser</b>.</> },
];
const ANDROID: Step[] = [
  { icon: <Globe size={18} />, text: <>Öppna Trestad Meets i <b>Chrome</b>.</> },
  { icon: <EllipsisVertical size={18} />, text: <>Tryck på menyn, de tre prickarna uppe till höger.</> },
  { icon: <Download size={18} />, text: <>Välj <b>Installera app</b> eller <b>Lägg till på startskärmen</b>, och bekräfta.</> },
  { icon: <BellRing size={18} />, text: <>Öppna appen från ikonen och slå på notiserna under <b>Inställningar → Notiser</b>.</> },
];

/** Steg för steg: lägg till appen på hemskärmen, för iPhone eller Android. */
export function InstallSteps({ initial }: { initial?: Platform | null }) {
  const [platform, setPlatform] = useState<Platform>(initial ?? 'iphone');
  const [canInstall, setCanInstall] = useState(false);
  useEffect(() => {
    setCanInstall(canPromptInstall());
    return onInstallChange(() => setCanInstall(canPromptInstall()));
  }, []);
  const steps = platform === 'iphone' ? IPHONE : ANDROID;

  return (
    <div className="grid gap-4">
      <div role="radiogroup" aria-label="Din telefon" className="grid grid-cols-2 rounded-md border border-linje p-1">
        {(['iphone', 'android'] as const).map((p) => (
          <button key={p} type="button" role="radio" aria-checked={platform === p} onClick={() => setPlatform(p)}
            className={cx('h-9 rounded-[5px] text-[0.95rem] transition-colors', platform === p ? 'bg-natrium/15 text-text' : 'text-dampad hover:text-text')}>
            {p === 'iphone' ? 'iPhone' : 'Android'}
          </button>
        ))}
      </div>

      {platform === 'android' && canInstall ? (
        <Button variant="primar" className="h-10" onClick={() => void promptInstall()}>
          <Download size={17} aria-hidden /> Installera appen
        </Button>
      ) : null}

      <ol className="grid gap-3" aria-label={platform === 'iphone' ? 'Steg för iPhone' : 'Steg för Android'}>
        {steps.map((s, i) => (
          <li key={i} className="flex gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-linje text-natrium" aria-hidden>{s.icon}</span>
            <span className="pt-1 text-[0.95rem] leading-snug"><span className="sr-only">Steg {i + 1}: </span>{s.text}</span>
          </li>
        ))}
      </ol>

      <p className="text-sm text-dampad">
        {platform === 'iphone'
          ? 'Notiser på iPhone kräver iOS 16.4 eller senare, och fungerar bara när appen öppnas från hemskärmen.'
          : 'Appen får en egen ikon och öppnas utan webbläsarens adressfält.'}
      </p>
    </div>
  );
}

/** Visas en gång efter inloggning, om appen inte redan är öppnad från hemskärmen. */
export function InstallGuideAfterLogin() {
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState<Platform | null>(null);
  useEffect(() => {
    if (shouldShowInstallGuide()) { setPlatform(guessPlatform()); setOpen(true); }
  }, []);
  const close = (forever: boolean) => { installGuideSeen(forever); setOpen(false); };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) close(false); }} title="Lägg appen på hemskärmen"
      description="Då får Trestad Meets en egen ikon, öppnas som en app och kan skicka notiser även när den är stängd.">
      <InstallSteps initial={platform} />
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button variant="spok" onClick={() => close(true)}>Visa inte igen</Button>
        <Button variant="sekundar" onClick={() => close(false)}>Inte nu</Button>
      </div>
    </Dialog>
  );
}
