'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Search } from 'lucide-react';
import { usePeople, type ListPerson } from '@/lib/lists';
import { useCan } from '@/lib/session';
import { Avatar, Button, Input, cx } from '@/components/ui';

/** Sidram för listorna: rubrik och flikar för de listor personen får se. */
export function ListShell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const can = useCan();
  const path = usePathname();
  const tabs = [
    can('evening.view') ? { href: '/listor/kvallar', label: 'Kvällslistan' } : null,
    can('season.view') ? { href: '/listor/sasonger', label: 'Säsongslistan' } : null,
    can('driver.registry.view') || can('driver.self.view') ? { href: '/listor/forare', label: 'Förarregistret' } : null,
  ].filter((t): t is { href: string; label: string } => !!t);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={cx('mx-auto w-full p-5 sm:p-8', wide ? 'max-w-[60rem]' : 'max-w-[52rem]')}>
        {tabs.length > 1 ? (
          <nav aria-label="Listor" className="mb-6 flex gap-1 border-b border-linje">
            {tabs.map((t) => {
              const on = path.startsWith(t.href);
              return (
                <Link key={t.href} href={t.href} aria-current={on ? 'page' : undefined}
                  className={cx('-mb-px border-b-2 px-3 py-2 text-[0.93rem]', on ? 'border-natrium text-text' : 'border-transparent text-dampad hover:text-text')}>
                  {t.label}
                </Link>
              );
            })}
          </nav>
        ) : null}
        {children}
      </div>
    </div>
  );
}

/** Status som en liten prick och text. Färgen är bara ett komplement till texten. */
const TONE: Record<string, string> = {
  planerad: 'bg-dampad', bekraftad: 'bg-gront', genomford: 'bg-svag', installd: 'bg-brom',
  anmald_av_admin: 'bg-dampad', reserv: 'bg-varning', franvarande: 'bg-brom',
  kommande: 'bg-dampad', aktiv: 'bg-gront', avslutad: 'bg-svag', inaktiv: 'bg-svag',
  vilande: 'bg-varning', avstangd: 'bg-brom',
};
export function Status({ value, label }: { value: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm">
      <span className={cx('size-2 rounded-full', TONE[value] ?? 'bg-svag')} aria-hidden />{label}
    </span>
  );
}

export function Select<T extends string>({ value, onChange, options, label, className, disabled }: {
  value: T; onChange: (v: T) => void; options: Record<T, string>; label: string; className?: string; disabled?: boolean;
}) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}
      className={cx('h-9 rounded-md border border-linje bg-asfalt px-2.5 text-[0.93rem] text-text focus:border-natrium focus:outline-none disabled:opacity-50', className)}>
      {(Object.keys(options) as T[]).map((k) => <option key={k} value={k}>{options[k]}</option>)}
    </select>
  );
}

/** Sök bland verifierade personer att lägga till. Den inloggade personen visas aldrig: ingen lägger till sig själv. */
export function PersonPicker({ onPick, exclude = [], role, disabled }: {
  onPick: (p: ListPerson) => void; exclude?: string[]; role?: 'forare'; disabled?: (p: ListPerson) => string | null;
}) {
  const [q, setQ] = useState('');
  const { data, isLoading } = usePeople(q, role);
  const people = (data ?? []).filter((p) => !exclude.includes(p.id));
  return (
    <div className="grid gap-2">
      <label className="relative">
        <span className="sr-only">Sök person</span>
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-svag" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Sök på alias" className="pl-9" autoFocus />
      </label>
      <ul className="max-h-64 overflow-y-auto rounded-md border border-linje" aria-label="Personer">
        {isLoading ? <li className="px-3 py-2 text-sm text-dampad">Söker …</li> : null}
        {!isLoading && people.length === 0 ? <li className="px-3 py-2 text-sm text-dampad">Ingen träff.</li> : null}
        {people.map((p) => {
          const why = disabled?.(p) ?? null;
          return (
            <li key={p.id}>
              <button type="button" onClick={() => onPick(p)} disabled={!!why}
                className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-upphojd disabled:cursor-not-allowed disabled:opacity-50">
                <Avatar name={p.alias} size={28} />
                <span className="min-w-0 flex-1 truncate">{p.alias}</span>
                {why ? <span className="text-xs text-svag">{why}</span> : p.isDriver ? <span className="text-xs text-dampad">Förare</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Ta bort med ett andra klick för att bekräfta. */
export function RemoveButton({ label, onConfirm }: { label: string; onConfirm: () => Promise<unknown> }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!armed) return <Button size="sm" variant="spok" onClick={() => setArmed(true)} aria-label={label}>Ta bort</Button>;
  return (
    <span className="inline-flex gap-1">
      <Button size="sm" variant="spok" onClick={() => setArmed(false)}>Avbryt</Button>
      <Button size="sm" variant="fara" busy={busy} onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); setArmed(false); } }}>
        Bekräfta
      </Button>
    </span>
  );
}

export function Count({ n, one, many }: { n: number; one: string; many: string }) {
  return <>{n} {n === 1 ? one : many}</>;
}
