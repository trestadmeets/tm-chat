'use client';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, LockKeyhole, ShieldAlert, Unlock } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, cx, Dialog, ErrorBox, Field, Input, PageHeader } from '@/components/ui';

interface WipeChannel {
  id: string; name: string; category: string | null; closed: boolean; closedAt: string | null;
  wipe: { kind: 'roller' | 'stang'; roles: { key: string; name: string; people: number }[] };
}
const KEY = ['admin', 'kanaler'];

/** Vad en wipe gör, i klartext. */
function consequence(c: WipeChannel) {
  if (c.wipe.kind === 'stang') return 'Alla verifierade kan läsa kanalen. Den stängs för alla utom administratörer tills ni öppnar den igen.';
  if (!c.wipe.roles.length) return 'Bara administratörer har tillgång. Individuella undantag tas bort.';
  return c.wipe.roles.map((r) => `${r.name} tas bort från ${r.people} ${r.people === 1 ? 'person' : 'personer'}`).join('. ') + '.';
}

export default function ChannelsPage() {
  return <Suspense><Channels /></Suspense>;
}

function Channels() {
  const params = useSearchParams();
  const { data, isLoading } = useQuery({ queryKey: KEY, queryFn: () => api<{ channels: WipeChannel[] }>('/admin/channels').then((r) => r.channels) });
  const [target, setTarget] = useState<WipeChannel | null>(null);
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);

  // Från wipe-knappen i en kanal: öppna direkt.
  const fromChannel = params.get('wipe');
  useEffect(() => {
    if (fromChannel && data) setTarget(data.find((c) => c.id === fromChannel) ?? null);
  }, [fromChannel, data]);

  async function reopen(c: WipeChannel) {
    setError(null);
    try { await api(`/admin/channels/${c.id}/reopen`, { method: 'POST', body: {} }); await qc.invalidateQueries(); } catch (e) { setError(e); }
  }

  const groups = new Map<string, WipeChannel[]>();
  for (const c of data ?? []) groups.set(c.category ?? 'Övrigt', [...(groups.get(c.category ?? 'Övrigt') ?? []), c]);

  return (
    <>
      <PageHeader title="Kanaler" description="Har någon tagit sig in i en kanal som inte ska vara där? Wipe tar bort åtkomsten för alla utom administratörer på en gång. Allt loggas." />
      {isLoading ? <p className="text-dampad">Laddar …</p> : null}
      <ErrorBox error={error} />
      {[...groups].map(([cat, chans]) => (
        <section key={cat} className="mb-7" aria-label={cat}>
          <h2 className="mb-2 text-sm font-semibold text-dampad">{cat}</h2>
          <ul className="divide-y divide-linje rounded-lg border border-linje bg-panel">
            {chans.map((c) => (
              <li key={c.id} className={cx('flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3', c.closed && 'bg-brom/[0.06]')}>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 font-medium">
                    <Hash size={15} className="text-dampad" aria-hidden />{c.name}
                    {c.closed ? <span className="ml-1 inline-flex items-center gap-1 rounded bg-brom/20 px-1.5 py-0.5 text-xs font-semibold text-brom"><LockKeyhole size={11} aria-hidden />Stängd</span> : null}
                  </p>
                  <p className="mt-0.5 text-sm text-dampad">{c.closed ? 'Bara administratörer ser kanalen.' : consequence(c)}</p>
                </div>
                {c.closed ? (
                  <Button size="sm" variant="sekundar" onClick={() => void reopen(c)}><Unlock size={14} />Öppna igen</Button>
                ) : (
                  <button onClick={() => setTarget(c)} aria-label={`Wipe ${c.name}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brom px-3 text-sm font-semibold text-white hover:brightness-110">
                    <ShieldAlert size={15} aria-hidden />Wipe
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {target ? <WipeDialog key={target.id} channel={target} onClose={() => setTarget(null)} /> : null}
    </>
  );
}

/** Tre steg: förstå vad som händer, skriv kanalens namn, bekräfta med en ny kod från tvåstegsappen. */
function WipeDialog({ channel: c, onClose }: { channel: WipeChannel; onClose: () => void }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [understood, setUnderstood] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<{ people: number; closed: boolean } | null>(null);

  async function wipe(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await api<{ people: number; closed: boolean }>(`/admin/channels/${c.id}/wipe`, { method: 'POST', body: { confirm, code } });
      setDone(r);
      await qc.invalidateQueries();
    } catch (err) { setError(err); setCode(''); } finally { setBusy(false); }
  }

  const red = 'inline-flex h-10 items-center justify-center gap-2 rounded-md bg-brom px-4 font-semibold text-white hover:brightness-110 disabled:pointer-events-none disabled:opacity-40';
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }} title={done ? `${c.name} är wipead` : `Wipe ${c.name}`}
      description={done ? undefined : `Steg ${step} av 3`}>
      {done ? (
        <div className="grid gap-4">
          <p>{done.closed ? 'Kanalen är stängd för alla utom administratörer.' : 'Rollerna är borttagna.'} {done.people} {done.people === 1 ? 'person har' : 'personer har'} förlorat åtkomsten och tagits bort ur chattrummet.</p>
          <p className="text-sm text-dampad">Ge tillbaka åtkomst till dem som ska ha den, en i taget, under Användare. Wipen finns i revisionsloggen.</p>
          <Button variant="sekundar" className="justify-self-end" onClick={onClose}>Stäng</Button>
        </div>
      ) : step === 1 ? (
        <div className="grid gap-4">
          <div className="rounded-md border border-brom/40 bg-brom/10 px-3.5 py-3">
            <p className="font-semibold text-brom">Det här går inte att ångra med en knapp.</p>
            <p className="mt-1">{consequence(c)}</p>
            {c.wipe.kind === 'roller' && c.wipe.roles.length ? (
              <p className="mt-1 text-sm text-dampad">Rollerna försvinner helt för dem, även tillgången till andra kanaler som rollen ger. Administratörer påverkas inte.</p>
            ) : null}
          </div>
          <label className="flex items-start gap-2.5">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1 size-4 accent-brom" />
            <span>Jag förstår att alla som påverkas förlorar åtkomsten direkt.</span>
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="spok" onClick={onClose}>Avbryt</Button>
            <button className={red} disabled={!understood} onClick={() => setStep(2)}>Fortsätt</button>
          </div>
        </div>
      ) : step === 2 ? (
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (confirm === c.name) setStep(3); }}>
          <Field label={`Skriv kanalens namn: ${c.name}`}>
            {(id) => <Input id={id} autoFocus autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="spok" onClick={onClose}>Avbryt</Button>
            <button type="submit" className={red} disabled={confirm !== c.name}>Fortsätt</button>
          </div>
        </form>
      ) : (
        <form className="grid gap-4" onSubmit={(e) => void wipe(e)}>
          <Field label="Kod från tvåstegsappen" hint="Eller en av dina återställningskoder.">
            {(id) => <Input id={id} autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className="tabular-nums tracking-widest" />}
          </Field>
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="spok" onClick={onClose}>Avbryt</Button>
            <button type="submit" className={red} disabled={code.trim().length < 6 || busy}>
              {busy ? <span className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden /> : <ShieldAlert size={16} aria-hidden />}
              Wipe {c.name}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
