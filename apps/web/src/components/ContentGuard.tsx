'use client';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { EyeOff } from 'lucide-react';

/**
 * Skydd mot att innehållet förs ut ur appen: chatt, kanaler, bilder och allt annat.
 *
 * - Text och bilder kan inte markeras, kopieras, klippas ut, dras ut eller sparas via högerklick
 *   eller långt tryck. Det som man själv skriver (fält) fungerar som vanligt, liksom kopieringsknappar
 *   för ens egna koder (återställningsnyckel, QR-kod som text).
 * - Utskrift ger en tom sida.
 * - När appen inte är i förgrunden (appväxlaren, annat fönster, skärmdelning av ett annat fönster)
 *   döljs innehållet.
 * - En svag vattenstämpel med personens alias och datum ligger över allt. Ingen webbapp kan stoppa
 *   telefonens eller datorns egen skärmdump; vattenstämpeln visar vem en läckt bild kommer från.
 *
 * Det här är ett hinder, inte ett lås: den som har tekniska kunskaper kan komma runt det i sin egen
 * webbläsare. Det som verkligen skyddar är behörigheterna på servern och krypteringen.
 */
const allowed = (t: EventTarget | null) =>
  t instanceof Element && Boolean(t.closest('input, textarea, [contenteditable="true"], .tillat-markering'));

export function ContentGuard({ alias, children }: { alias: string; children: ReactNode }) {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const stop = (e: Event) => { if (!allowed(e.target)) e.preventDefault(); };
    const stopAlways = (e: Event) => e.preventDefault();
    const onCopy = (e: ClipboardEvent) => {
      // Markerad text i ett fält får kopieras, allt annat aldrig.
      if (allowed(e.target)) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', '');
    };
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      // Spara sidan, skriv ut, visa källkod.
      if (mod && (k === 's' || k === 'p' || k === 'u')) { e.preventDefault(); return; }
      if (k === 'printscreen') {
        setHidden(true);
        void navigator.clipboard?.writeText('').catch(() => {});
        setTimeout(() => setHidden(false), 1500);
      }
    };
    const onVisibility = () => setHidden(document.visibilityState === 'hidden');
    const auto = navigator.webdriver; // Automatiserade tester växlar fönster hela tiden.
    const onBlur = () => { if (!auto) setHidden(true); };
    const onFocus = () => setHidden(false);

    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('contextmenu', stop);
    document.addEventListener('dragstart', stopAlways);
    document.addEventListener('selectstart', stop);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pagehide', onBlur);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('contextmenu', stop);
      document.removeEventListener('dragstart', stopAlways);
      document.removeEventListener('selectstart', stop);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pagehide', onBlur);
    };
  }, []);

  // Vattenstämpeln: aliaset och dagens datum, upprepat snett över hela skärmen.
  const watermark = useMemo(() => {
    const text = `${alias} · ${new Date().toLocaleDateString('sv-SE')}`.replace(/[<>&"']/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><text x="0" y="110" transform="rotate(-24 160 90)" font-family="system-ui,sans-serif" font-size="15" fill="#808080" fill-opacity="0.09">${text}</text></svg>`;
    return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
  }, [alias]);

  return (
    <div className="skyddad">
      {children}
      <div aria-hidden className="vattenstampel pointer-events-none fixed inset-0 z-[60]" style={{ backgroundImage: watermark }} />
      {hidden ? (
        // Helt svart: en skärmdump eller appväxlarens miniatyr visar ingenting.
        <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-3 bg-black text-[#555]" data-testid="dolt-innehall"
          onClick={() => setHidden(false)}>
          <EyeOff size={28} aria-hidden />
          <p className="text-sm">Dolt</p>
        </div>
      ) : null}
    </div>
  );
}
