'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Car, Pencil, UserPlus } from 'lucide-react';
import { DRIVER_STATUS, SEASON_PARTICIPANT_STATUS, SEASON_STATUS } from '@tm/shared';
import { useCan } from '@/lib/session';
import { KEYS, shortDate, useListMutation, useSeason, useSeasonHistory, type HistoryRow, type ListPerson, type SeasonStatus } from '@/lib/lists';
import { Avatar, Button, Dialog, Empty, ErrorBox, cx } from '@/components/ui';
import { ListShell, PersonPicker, RemoveButton, Select, Status } from '@/components/lists/parts';
import { SeasonDialog } from '@/components/lists/dialogs';

export default function SeasonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const can = useCan();
  const manage = can('season.manage');
  const { data, isLoading, error } = useSeason(id);
  const mutate = useListMutation(KEYS.seasons);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState<'alla' | 'aktiv' | 'inaktiv'>('alla');
  const [actionError, setActionError] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>) => { setActionError(null); try { await fn(); } catch (e) { setActionError(e); } };

  if (isLoading) return <ListShell><p className="text-dampad">Laddar …</p></ListShell>;
  if (error || !data) return <ListShell><Empty>Säsongen finns inte, eller så har du inte tillgång till säsongslistan.</Empty></ListShell>;
  const { season: s, participants } = data;
  const shown = participants.filter((p) => filter === 'alla' || p.status === filter);
  const path = (userId: string) => `/lists/seasons/${id}/participants/${userId}`;

  return (
    <ListShell>
      <Link href="/listor/sasonger" className="mb-4 inline-flex items-center gap-1.5 text-sm text-dampad hover:text-text"><ArrowLeft size={16} />Säsongslistan</Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-dampad">{shortDate(s.startsOn)} till {shortDate(s.endsOn)}</p>
          <h1 className="rubrik mt-0.5 text-[1.6rem] leading-tight">{s.name}</h1>
          {s.description ? <p className="mt-2 max-w-[65ch] whitespace-pre-wrap text-dampad">{s.description}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {manage ? (
            <>
              <Select label="Säsongens status" value={s.status} options={SEASON_STATUS}
                onChange={(v: SeasonStatus) => void run(() => mutate(`/lists/seasons/${id}`, 'PATCH', { status: v }))} />
              <Button variant="sekundar" onClick={() => setEditing(true)}><Pencil size={15} />Ändra</Button>
            </>
          ) : <Status value={s.status} label={SEASON_STATUS[s.status]} />}
        </div>
      </header>
      <div className="mt-4"><ErrorBox error={actionError} /></div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <h2 className="rubrik mr-auto text-lg">Deltagare</h2>
        <div role="radiogroup" aria-label="Visa" className="inline-flex rounded-md border border-linje p-0.5">
          {(['alla', 'aktiv', 'inaktiv'] as const).map((f) => (
            <button key={f} role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}
              className={cx('rounded px-3 py-1 text-sm', filter === f ? 'bg-upphojd text-text' : 'text-dampad hover:text-text')}>
              {f === 'alla' ? `Alla (${participants.length})` : f === 'aktiv' ? `Aktiva (${s.active})` : `Inaktiva (${s.total - s.active})`}
            </button>
          ))}
        </div>
        {manage ? <Button variant="sekundar" onClick={() => setAdding(true)}><UserPlus size={15} />Lägg till</Button> : null}
      </div>

      {shown.length === 0 ? <div className="mt-3"><Empty>Ingen här än.</Empty></div> : (
        <ul className="mt-3 divide-y divide-linje rounded-lg border border-linje bg-panel" aria-label="Deltagare">
          {shown.map((p) => (
            <li key={p.userId} className={cx('flex flex-wrap items-center gap-3 px-3 py-2.5', p.status === 'inaktiv' && 'text-dampad')}>
              <Avatar name={p.alias} size={30} />
              <div className="min-w-0 flex-1">
                {p.driver ? (
                  <Link href={`/listor/forare/${p.userId}`} className="truncate font-medium hover:underline">{p.alias}</Link>
                ) : <p className="truncate font-medium">{p.alias}</p>}
                <p className="flex flex-wrap items-center gap-x-3 text-sm text-dampad">
                  {p.driver ? <span className="inline-flex items-center gap-1"><Car size={13} aria-hidden />{p.driver.car}{p.driver.status !== 'aktiv' ? ` (${DRIVER_STATUS[p.driver.status].toLowerCase()})` : ''}</span> : null}
                  {p.note ? <span className="truncate">{p.note}</span> : null}
                </p>
              </div>
              {manage ? (
                <div className="flex items-center gap-2">
                  <Select label={`Status för ${p.alias}`} value={p.status} options={SEASON_PARTICIPANT_STATUS}
                    onChange={(v) => void run(() => mutate(path(p.userId), 'PATCH', { status: v }))} />
                  <RemoveButton label={`Ta bort ${p.alias}`} onConfirm={() => run(() => mutate(path(p.userId), 'DELETE'))} />
                </div>
              ) : <Status value={p.status} label={SEASON_PARTICIPANT_STATUS[p.status]} />}
            </li>
          ))}
        </ul>
      )}

      {manage ? <History id={id} /> : null}
      {manage ? (
        <>
          <SeasonDialog key={s.name + s.startsOn + s.endsOn + (s.description ?? '')} open={editing} onOpenChange={setEditing} season={s} />
          <AddParticipant open={adding} onOpenChange={setAdding} seasonId={id} exclude={participants.map((p) => p.userId)} />
        </>
      ) : null}
    </ListShell>
  );
}

const ACTION: Record<string, string> = {
  'sasong.skapad': 'skapade säsongen',
  'sasong.andrad': 'ändrade säsongen',
  'sasong.deltagare_tillagd': 'lade till',
  'sasong.deltagare_andrad': 'ändrade',
  'sasong.deltagare_borttagen': 'tog bort',
};
const timeFmt = new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function describe(h: HistoryRow) {
  const status = typeof h.after?.status === 'string' ? (SEASON_PARTICIPANT_STATUS as Record<string, string>)[h.after.status] ?? (SEASON_STATUS as Record<string, string>)[h.after.status] : null;
  const what = ACTION[h.action] ?? h.action;
  return `${h.actor ?? 'Okänd'} ${what}${h.target ? ` ${h.target}` : ''}${status && h.action.endsWith('andrad') ? ` (${status.toLowerCase()})` : ''}`;
}

/** Historiken kommer ur revisionsloggen och kan inte ändras i efterhand. */
function History({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useSeasonHistory(id, open);
  return (
    <section className="mt-10">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="text-sm font-medium text-dampad hover:text-text">
        {open ? 'Dölj historik' : 'Visa historik'}
      </button>
      {open ? (
        <ol className="mt-3 grid gap-1.5 border-l border-linje pl-4 text-sm">
          {isLoading ? <li className="text-dampad">Laddar …</li> : null}
          {data?.map((h, i) => (
            <li key={i}><span className="tabular-nums text-svag">{timeFmt.format(new Date(h.at))}</span> <span>{describe(h)}</span></li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function AddParticipant({ open, onOpenChange, seasonId, exclude }: { open: boolean; onOpenChange: (v: boolean) => void; seasonId: string; exclude: string[] }) {
  const mutate = useListMutation(KEYS.seasons);
  const [error, setError] = useState<unknown>(null);
  async function pick(p: ListPerson) {
    setError(null);
    try {
      await mutate(`/lists/seasons/${seasonId}/participants`, 'POST', { userId: p.id });
      onOpenChange(false);
    } catch (e) { setError(e); }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Lägg till i säsongen" description="Bara verifierade personer kan läggas till. Du kan inte lägga till dig själv.">
      <div className="grid gap-3">
        <PersonPicker onPick={(p) => void pick(p)} exclude={exclude} />
        <ErrorBox error={error} />
      </div>
    </Dialog>
  );
}
