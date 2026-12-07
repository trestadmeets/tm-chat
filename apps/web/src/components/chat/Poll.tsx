'use client';
import { useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Check, Lock, Plus, ShieldAlert, X } from 'lucide-react';
import type { MatrixClient } from 'matrix-js-sdk';
import { POLL_DURATIONS, POLL_MAX_OPTIONS } from '@tm/shared';
import { api } from '@/lib/api';
import { castVote, createPoll, hasPendingVote, submitPending, tally, type Ballot, type PollContent, type PollInfo } from '@/lib/chat/polls';
import { Button, Dialog, ErrorBox, Field, Input, cx } from '@/components/ui';

const closesLabel = (d: Date) => d.toLocaleString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const votesLabel = (n: number) => `${n} ${n === 1 ? 'röst' : 'röster'}`;

/** Omröstningen i tidslinjen. */
export function PollView({ content, sender }: { content: PollContent; sender: string }) {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['omrostning', content.id], queryFn: () => api<{ poll: PollInfo }>(`/polls/${content.id}`).then((r) => r.poll), retry: false });
  const poll = info.data;
  const [choice, setChoice] = useState<number | null>(null);
  const [stage, setStage] = useState<'biljett' | 'vantar' | 'skickar' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  // Två steg: välj, sedan bekräfta. En röst kan inte ändras, så ett felklick ska inte räcka.
  const [confirming, setConfirming] = useState(false);
  const groupName = useId();

  // En röst som inte hann skickas (t.ex. sidan laddades om under pausen) skickas nu.
  useEffect(() => {
    if (!hasPendingVote(content.id)) return;
    setPending(true);
    submitPending(content.id, setStage)
      .then(() => qc.invalidateQueries({ queryKey: ['omrostning', content.id] }))
      .catch(setError)
      .finally(() => { setStage(null); setPending(hasPendingVote(content.id)); });
  }, [content.id, qc]);

  // Frågan måste komma från den som skapade omröstningen, med lika många alternativ som servern känner till.
  const authentic = poll && poll.creatorMatrixId === sender && poll.optionCount === content.options.length;
  const voted = !!poll?.hasToken && !pending && stage === null;
  // Resultatet visas efter att man röstat, eller när omröstningen är stängd.
  const showResults = !!poll && (voted || !poll.open);

  const ballots = useQuery({
    queryKey: ['omrostning-roster', content.id],
    queryFn: () => api<{ ballots: Ballot[] }>(`/polls/${content.id}/ballots`).then((r) => r.ballots),
    enabled: !!authentic && showResults,
  });
  const result = useQuery({
    queryKey: ['omrostning-resultat', content.id, ballots.dataUpdatedAt],
    queryFn: () => tally(content, ballots.data ?? []),
    enabled: !!ballots.data,
  });

  async function vote() {
    if (!poll || choice === null) return;
    setConfirming(false);
    setError(null);
    try {
      await castVote(poll, content, choice, setStage);
    } catch (e) { setError(e); }
    setStage(null);
    setPending(hasPendingVote(content.id));
    void qc.invalidateQueries({ queryKey: ['omrostning', content.id] });
  }
  async function close() {
    setError(null);
    try {
      await api(`/polls/${content.id}/close`, { method: 'POST' });
      void qc.invalidateQueries({ queryKey: ['omrostning', content.id] });
    } catch (e) { setError(e); }
  }

  if (info.isError) return <p className="italic text-svag">Omröstningen finns inte längre eller går inte att visa.</p>;
  if (poll && !authentic) {
    return <p className="flex items-center gap-1.5 text-brom"><ShieldAlert size={15} aria-hidden />Omröstningen kunde inte bekräftas och visas inte.</p>;
  }

  const total = result.data?.total ?? 0;
  const busy = stage !== null;
  return (
    <section aria-label={`Omröstning: ${content.question}`} data-testid="omrostning"
      className="my-1 w-full max-w-md rounded-lg border border-linje bg-panel">
      <header className="flex items-start gap-2.5 border-b border-linje px-4 py-3">
        <BarChart3 size={18} className="mt-0.5 shrink-0 text-natrium" aria-hidden />
        <h3 className="font-semibold leading-snug">{content.question}</h3>
      </header>

      {showResults && result.data ? (
        <ol className="grid gap-2.5 px-4 py-3" aria-label="Resultat">
          {content.options.map((o, i) => {
            const n = result.data.counts[i] ?? 0;
            const pct = total ? Math.round((n / total) * 100) : 0;
            const lead = total > 0 && n === Math.max(...result.data.counts);
            return (
              <li key={i} className="grid gap-1">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className={cx(lead && 'font-semibold')}>{o}</span>
                  <span className="shrink-0 tabular-nums text-dampad">{pct} %<span className="sr-only">, {votesLabel(n)}</span></span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-upphojd" aria-hidden>
                  <div className={cx('h-full rounded-full transition-[width] duration-500', lead ? 'bg-natrium' : 'bg-dampad/60')} style={{ width: `${pct}%` }} />
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <fieldset className="grid gap-1 px-2 py-2" disabled={!poll?.open || busy || voted || confirming}>
          <legend className="sr-only">Välj ett alternativ</legend>
          {content.options.map((o, i) => (
            <label key={i} className={cx('flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-upphojd', choice === i && 'bg-upphojd')}>
              <input type="radio" name={groupName} className="size-4 accent-[var(--c-natrium)]" checked={choice === i} onChange={() => setChoice(i)} />
              <span>{o}</span>
            </label>
          ))}
        </fieldset>
      )}

      {confirming && choice !== null ? (
        <div role="alertdialog" aria-labelledby={`${groupName}-bekrafta`} className="mx-2 mb-2 rounded-md border border-natrium/40 bg-natrium/10 px-3 py-2.5">
          <p id={`${groupName}-bekrafta`} className="text-sm">
            Rösta på <span className="font-semibold">{content.options[choice]}</span>? Rösten är anonym och kan inte ändras efteråt.
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="spok" onClick={() => setConfirming(false)}>Avbryt</Button>
            <Button size="sm" variant="primar" autoFocus onClick={() => void vote()}>Bekräfta röst</Button>
          </div>
        </div>
      ) : null}
      {error ? <div className="px-4 pb-2"><ErrorBox error={error} /></div> : null}

      <footer className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-linje px-4 py-2.5 text-sm text-dampad">
        <span className="inline-flex items-center gap-1"><Lock size={13} aria-hidden />Anonym</span>
        {poll ? <span data-testid="omrostning-antal">{votesLabel(poll.ballotCount)}</span> : null}
        {poll ? <span>{poll.open ? `Stänger ${closesLabel(new Date(poll.closesAt))}` : 'Stängd'}</span> : null}
        <span className="ml-auto flex items-center gap-2">
          {poll?.open && !voted && !showResults && !confirming ? (
            <Button size="sm" variant="primar" disabled={choice === null} busy={busy} onClick={() => setConfirming(true)}>
              {stage === 'biljett' ? 'Hämtar röstbiljett' : stage === 'vantar' || stage === 'skickar' ? 'Skickar anonymt' : 'Rösta'}
            </Button>
          ) : null}
          {poll?.open && voted ? <span className="inline-flex items-center gap-1 text-gront"><Check size={14} aria-hidden />Du har röstat</span> : null}
          {poll?.open && poll.mine ? <Button size="sm" variant="spok" onClick={() => void close()}>Avsluta</Button> : null}
        </span>
      </footer>
    </section>
  );
}

/** Dialog för administratörer: fråga, alternativ och hur länge omröstningen är öppen. */
export function CreatePollDialog({ open, onOpenChange, client, roomId, channelId }: {
  open: boolean; onOpenChange: (v: boolean) => void; client: MatrixClient; roomId: string; channelId: string;
}) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [duration, setDuration] = useState<number>(POLL_DURATIONS[2].minutes);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const filled = options.map((o) => o.trim()).filter(Boolean);
  const valid = question.trim().length > 0 && filled.length >= 2 && new Set(filled.map((o) => o.toLocaleLowerCase('sv'))).size === filled.length;

  useEffect(() => { if (!open) { setQuestion(''); setOptions(['', '']); setError(null); } }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true); setError(null);
    try {
      const content = await createPoll(channelId, question.trim(), filled, duration);
      await client.sendMessage(roomId, content as never);
      onOpenChange(false);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Skapa omröstning"
      description="Alla som kan läsa kanalen kan rösta en gång. Rösterna är anonyma och krypterade. Ingen, inte heller servern, kan se vem som röstade på vad.">
      <form onSubmit={(e) => void submit(e)} className="grid gap-4">
        <Field label="Fråga">{(id) => <Input id={id} value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)} placeholder="Vilken kväll passar bäst?" autoFocus />}</Field>
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-sm font-medium">Alternativ</legend>
          {options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input aria-label={`Alternativ ${i + 1}`} value={o} maxLength={100}
                onChange={(e) => setOptions((all) => all.map((x, j) => (j === i ? e.target.value : x)))} />
              {options.length > 2 ? (
                <button type="button" aria-label={`Ta bort alternativ ${i + 1}`} onClick={() => setOptions((all) => all.filter((_, j) => j !== i))}
                  className="grid size-9 shrink-0 place-items-center rounded-md text-dampad hover:bg-upphojd hover:text-text"><X size={16} /></button>
              ) : null}
            </div>
          ))}
          {options.length < POLL_MAX_OPTIONS ? (
            <Button type="button" size="sm" variant="spok" className="justify-self-start" onClick={() => setOptions((all) => [...all, ''])}><Plus size={14} />Lägg till alternativ</Button>
          ) : null}
        </fieldset>
        <Field label="Öppen i">{(id) => (
          <select id={id} value={duration} onChange={(e) => setDuration(Number(e.target.value))}
            className="h-10 rounded-md border border-linje bg-asfalt px-3 text-text focus:border-natrium focus:outline-none">
            {POLL_DURATIONS.map((d) => <option key={d.minutes} value={d.minutes}>{d.label}</option>)}
          </select>
        )}</Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="spok" onClick={() => onOpenChange(false)}>Avbryt</Button>
          <Button type="submit" variant="primar" busy={busy} disabled={!valid}>Skapa omröstning</Button>
        </div>
      </form>
    </Dialog>
  );
}
