'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FlaskConical, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useHydrated } from '@/lib/useHydrated';
import { cx } from '@/components/ui';

/**
 * ENDAST LOKAL TESTNING. Visas bara när API:t har snabbinloggningen påslagen
 * (DEV_SNABBINLOGGNING=på, NODE_ENV=development). I produktion finns /dev inte och komponenten
 * ritar ingenting.
 */
interface Account { username: string; alias: string; roles: string[]; verification: string }

const ROLE_NAMES: Record<string, string> = {
  superadmin: 'Superadmin', administrator: 'Administratör', moderator: 'Moderator',
  forare: 'Förare', kvallslista: 'Kvällslista', sasongslista: 'Säsongslista',
};
function describe(a: Account) {
  if (a.verification !== 'verifierad') return a.verification === 'vantar_fysisk_verifiering' ? 'Väntar på verifiering' : 'Inte verifierad';
  return a.roles.length ? a.roles.map((r) => ROLE_NAMES[r] ?? r).join(', ') : 'Bara BAS';
}

export function useTestAccounts() {
  const hydrated = useHydrated();
  return useQuery({
    queryKey: ['dev', 'konton'],
    queryFn: () => api<{ accounts: Account[] }>('/dev/accounts').then((r) => r.accounts).catch(() => null),
    // I produktion svarar /dev med 404; fråga då bara en gång per sidladdning.
    enabled: hydrated, staleTime: Infinity, refetchOnWindowFocus: false, retry: false,
  });
}

async function loginAs(username: string) {
  await api('/dev/login', { method: 'POST', body: { username } });
  // Ladda om helt så att chatten, krypteringen och allt annat startar om som det nya kontot.
  window.location.href = '/';
}

export function TestAccountList({ current }: { current?: string }) {
  const { data } = useTestAccounts();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!data) return null;
  return (
    <div>
      <ul className="grid gap-1.5">
        {data.map((a) => (
          <li key={a.username}>
            <button disabled={busy !== null || a.username === current}
              onClick={() => { setBusy(a.username); setError(null); loginAs(a.username).catch((e: Error) => { setError(e.message); setBusy(null); }); }}
              className={cx('flex w-full items-baseline gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors',
                a.username === current ? 'border-natrium bg-upphojd' : 'border-linje hover:border-natrium disabled:opacity-60')}>
              <span className="font-semibold">{a.username}</span>
              <span className="text-svag">{a.alias}</span>
              <span className="ml-auto text-right text-dampad">{busy === a.username ? 'Loggar in …' : describe(a)}</span>
            </button>
          </li>
        ))}
      </ul>
      {error ? <p className="mt-2 text-sm text-brom">{error}</p> : null}
    </div>
  );
}

/** På inloggningssidan. */
export function TestAccountsPanel() {
  const { data } = useTestAccounts();
  if (!data) return null;
  return (
    <section aria-labelledby="testkonton" className="mt-8 rounded-lg border border-dashed border-natrium/60 p-4">
      <h2 id="testkonton" className="flex items-center gap-2 font-semibold"><FlaskConical size={16} className="text-natrium" aria-hidden />Testkonton</h2>
      <p className="mb-3 mt-1 text-sm text-dampad">Bara i lokal testmiljö. Logga in som en roll med ett klick, utan lösenord och tvåstegskod.</p>
      <TestAccountList />
    </section>
  );
}

/**
 * Inne i appen: en smal flik i högerkanten, mitt på skärmen, där den inte täcker skrivfältet,
 * sidhuvudet eller menyn.
 */
export function TestAccountSwitcher({ current }: { current: string }) {
  const { data } = useTestAccounts();
  const [open, setOpen] = useState(false);
  if (!data) return null;
  return (
    <div className="fixed right-0 top-1/2 z-50 flex -translate-y-1/2 items-center">
      {open ? (
        <div className="mr-1 w-[22rem] max-w-[calc(100vw-3rem)] rounded-lg border border-natrium/60 bg-panel p-3 shadow-xl">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-semibold"><FlaskConical size={16} className="text-natrium" aria-hidden />Byt testkonto</h2>
            <button onClick={() => setOpen(false)} aria-label="Stäng" className="rounded p-1 text-dampad hover:bg-upphojd"><X size={16} /></button>
          </div>
          <TestAccountList current={current} />
        </div>
      ) : null}
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`Testkonto: ${current}. Byt konto`} title={`Testkonto: ${current}`}
        className="flex flex-col items-center gap-1.5 rounded-l-md border border-r-0 border-natrium/60 bg-panel px-1 py-2.5 text-xs shadow-lg hover:border-natrium">
        <FlaskConical size={14} className="text-natrium" aria-hidden />
        <span className="font-semibold [writing-mode:vertical-rl]">{current}</span>
      </button>
    </div>
  );
}
