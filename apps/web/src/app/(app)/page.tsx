'use client';
import { ShieldCheck } from 'lucide-react';
import { useSession } from '@/lib/session';
import { Roles, VerificationStatus } from '@/components/ui';

export default function Home() {
  const s = useSession();
  const onlyBas = s.roles.length === 1 && s.roles[0] === 'bas';
  return (
    <div className="mx-auto w-full max-w-[42rem] px-6 py-14">
      <h1 className="rubrik text-[2rem] leading-tight">Hej {s.user.displayName.split(' ')[0]}</h1>
      <p className="mt-2 text-dampad">Välj en kanal i listan för att komma igång.</p>

      <section className="mt-10 rounded-lg border border-linje bg-panel p-5">
        <h2 className="rubrik mb-3 flex items-center gap-2 text-base"><ShieldCheck size={18} className="text-dampad" /> Ditt konto</h2>
        <dl className="grid grid-cols-[9rem_1fr] gap-y-2.5 text-[0.95rem]">
          <dt className="text-dampad">Roller</dt><dd><Roles roles={s.roles} /></dd>
          <dt className="text-dampad">Verifiering</dt><dd><VerificationStatus status={s.verification} /></dd>
        </dl>
        {onlyBas ? (
          <p className="mt-4 max-w-[60ch] text-sm text-dampad">
            Du har tillgång till de allmänna kanalerna. Förarkanaler, kvällslistan och säsongslistan öppnas först när en
            administratör har träffat dig och lagt till behörigheterna.
          </p>
        ) : null}
      </section>
    </div>
  );
}
