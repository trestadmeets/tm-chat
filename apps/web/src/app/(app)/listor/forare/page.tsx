'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Lock, Plus, Search } from 'lucide-react';
import { DRIVER_STATUS } from '@tm/shared';
import { useCan } from '@/lib/session';
import { useDrivers, useMyDriver, type Driver, type ListPerson } from '@/lib/lists';
import { Avatar, Button, Dialog, Empty, ErrorBox, Input } from '@/components/ui';
import { ListShell, PersonPicker, Status } from '@/components/lists/parts';
import { DriverDialog } from '@/components/lists/dialogs';

export default function DriversPage() {
  const can = useCan();
  const seeRegistry = can('driver.registry.view');
  const sensitive = can('driver.sensitive.read');
  const manage = can('driver.registry.manage');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState<ListPerson | null>(null);
  const mine = useMyDriver(can('driver.self.view'));
  const { data, isLoading, error } = useDrivers({ q: q.trim() || undefined, status: status || undefined });
  const list = seeRegistry ? data ?? [] : [];

  return (
    <ListShell wide>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="rubrik text-[1.6rem] leading-tight">Förarregistret</h1>
          <p className="mt-1 text-dampad">Förare och deras bilar. Bara administratörer lägger till och ändrar.</p>
        </div>
        {manage ? <Button variant="primar" onClick={() => setPicking(true)}><Plus size={16} />Lägg till förare</Button> : null}
      </header>

      {mine.data ? <MyProfile d={mine.data} /> : null}

      {seeRegistry ? (
        <>
          <div className="mt-6 flex flex-wrap gap-3">
            <label className="relative min-w-[14rem] flex-1">
              <span className="sr-only">Sök förare</span>
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-svag" aria-hidden />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={sensitive ? 'Sök alias, bil eller registreringsnummer' : 'Sök alias eller bil'} className="h-9 pl-9" />
            </label>
            <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}
              className="h-9 rounded-md border border-linje bg-asfalt px-2.5 text-[0.93rem] focus:border-natrium focus:outline-none">
              <option value="">Alla statusar</option>
              {Object.entries(DRIVER_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <ErrorBox error={error} />
          {isLoading ? <p className="mt-6 text-dampad">Laddar …</p> : null}
          {!isLoading && list.length === 0 ? <div className="mt-6"><Empty>{q ? 'Ingen förare matchar sökningen.' : 'Registret är tomt.'}</Empty></div> : null}
          {list.length ? (
            <div className="mt-6 overflow-x-auto rounded-lg border border-linje">
              <table className="w-full text-left text-[0.93rem]">
                <caption className="sr-only">Förare</caption>
                <thead className="bg-panel text-sm text-dampad">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">Förare</th>
                    <th scope="col" className="px-3 py-2 font-medium">Bil</th>
                    {sensitive ? <th scope="col" className="px-3 py-2 font-medium"><span className="inline-flex items-center gap-1"><Lock size={12} aria-hidden />Reg.nr</span></th> : null}
                    <th scope="col" className="px-3 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-linje">
                  {list.map((d) => (
                    <tr key={d.userId} className="hover:bg-panel">
                      <td className="px-3 py-2">
                        <Link href={`/listor/forare/${d.userId}`} className="inline-flex items-center gap-2.5 font-medium hover:underline">
                          <Avatar name={d.alias} size={26} />{d.alias}
                        </Link>
                      </td>
                      <td className="px-3 py-2">{d.vehicle} {d.vehicleModel}</td>
                      {sensitive ? <td className="px-3 py-2 font-mono tabular-nums">{d.regNumber ?? <span className="text-svag">Saknas</span>}</td> : null}
                      <td className="px-3 py-2"><Status value={d.status} label={DRIVER_STATUS[d.status]} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : null}

      {manage ? (
        <>
          <Dialog open={picking} onOpenChange={setPicking} title="Lägg till förare" description="Bara personer med rollen FÖRARE kan läggas till. Du kan inte lägga till dig själv.">
            <PersonPicker role="forare" onPick={(p) => { setPicking(false); setAdding(p); }} disabled={(p) => (p.hasProfile ? 'Finns redan' : null)} />
          </Dialog>
          {adding ? <DriverDialog key={adding.id} open onOpenChange={(v) => { if (!v) setAdding(null); }} person={{ id: adding.id, alias: adding.alias }} /> : null}
        </>
      ) : null}
    </ListShell>
  );
}

/** Föraren ser sina egna uppgifter men kan inte ändra dem. */
function MyProfile({ d }: { d: Driver }) {
  return (
    <section aria-label="Min förarprofil" className="mt-6 rounded-lg border border-linje bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Min förarprofil</h2>
        <Status value={d.status} label={DRIVER_STATUS[d.status]} />
      </div>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div><dt className="text-dampad">Bil</dt><dd>{d.vehicle} {d.vehicleModel}</dd></div>
        <div><dt className="text-dampad">Registreringsnummer</dt><dd className="font-mono">{d.regNumber ?? 'Saknas'}</dd></div>
        <div><dt className="text-dampad">Kontakt</dt><dd>{d.contact ?? 'Saknas'}</dd></div>
      </dl>
      <p className="mt-3 text-sm text-svag">Stämmer något inte? Prata med en administratör, som ändrar det åt dig.</p>
    </section>
  );
}
