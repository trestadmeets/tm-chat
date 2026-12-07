'use client';
import { useState, type FormEvent } from 'react';
import { Clock, MapPin, Send } from 'lucide-react';
import { ANNOUNCEMENT_DELAYS } from '@tm/shared';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { longDate, useAnnouncements, useEveningAnnouncements, whenLabel, type Announcement, type InfoList } from '@/lib/lists';
import { Button, ErrorBox, Textarea } from '@/components/ui';

const EMPTY: Record<InfoList, string> = {
  forare: 'Ingen platsinfo just nu. Den hamnar här så fort en administratör skickar ut den.',
  kvall: 'Ingen platsinfo just nu. Den syns här när den släpps till publiken.',
  sasong: 'Ingen platsinfo just nu. Den syns här när den släpps till publiken.',
};

/** Platsinfo överst i Förarlista, Kvällslista och Säsongslista. Servern avgör vem som får se vad och när. */
export function AnnouncementPanel({ list }: { list: InfoList }) {
  const { data, isLoading } = useAnnouncements(list);
  if (isLoading) return null;
  const rows = data ?? [];
  return (
    <section aria-label="Platsinfo" className="shrink-0 border-b border-linje bg-panel px-5 py-3">
      {rows.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-dampad"><MapPin size={15} aria-hidden />{EMPTY[list]}</p>
      ) : (
        <ul className="grid max-h-[40vh] gap-3 overflow-y-auto">
          {rows.map((a) => <li key={a.id}><AnnouncementItem a={a} /></li>)}
        </ul>
      )}
    </section>
  );
}

function AnnouncementItem({ a, showEvening = true }: { a: Announcement; showEvening?: boolean }) {
  return (
    <div className="rounded-md border border-natrium/40 bg-asfalt px-3.5 py-2.5">
      {showEvening ? (
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <MapPin size={15} className="text-natrium" aria-hidden />
          <span className="first-letter:uppercase">{a.evening.title}, {longDate(a.evening.date)} kl. {a.evening.startsAt}</span>
        </p>
      ) : null}
      <p className="mt-1 whitespace-pre-wrap">{a.body}</p>
      <p className="mt-1.5 text-xs text-svag">
        Skickad {whenLabel(a.createdAt)}{a.author ? ` av ${a.author}` : ''}
        {a.publicAt ? (a.isPublic ? '. Publiken ser den.' : `. Publiken får den ${whenLabel(a.publicAt)}.`) : ''}
      </p>
    </div>
  );
}

/** Administratörens del på kvällssidan: skriv platsinfo en gång, förarna får den direkt, publiken efter vald fördröjning. */
export function EveningAnnouncements({ eveningId, open }: { eveningId: string; open: boolean }) {
  const qc = useQueryClient();
  const { data } = useEveningAnnouncements(eveningId, true);
  const [body, setBody] = useState('');
  const [delay, setDelay] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['platsinfo'] });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true); setError(null);
    try {
      await api(`/lists/evenings/${eveningId}/announcements`, { method: 'POST', body: { body, delayMinutes: delay } });
      setBody('');
      await refresh();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  async function release(id: string) {
    setError(null);
    try { await api(`/lists/announcements/${id}/release`, { method: 'POST', body: {} }); await refresh(); } catch (err) { setError(err); }
  }

  const rows = data ?? [];
  return (
    <section className="mt-8" aria-labelledby="platsinfo">
      <h2 id="platsinfo" className="rubrik flex items-center gap-2 text-lg"><MapPin size={17} className="text-natrium" aria-hidden />Platsinfo</h2>
      <p className="mt-1 max-w-[65ch] text-sm text-dampad">
        Skriv var racet är. Förarna får det direkt i Förarlista. Publiken med köpt kväll eller säsong får det i Kvällslista och Säsongslista efter fördröjningen.
      </p>
      {open ? (
        <form onSubmit={(e) => void submit(e)} className="mt-3 grid gap-2">
          <label htmlFor="ny-platsinfo" className="sr-only">Platsinfo</label>
          <Textarea id="ny-platsinfo" rows={3} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Adress, infart, vad man ska tänka på" />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <label className="flex items-center gap-2 text-sm text-dampad">
              <Clock size={15} aria-hidden />Publiken får den
              <select value={delay} onChange={(e) => setDelay(Number(e.target.value))}
                className="h-9 rounded-md border border-linje bg-asfalt px-2.5 text-[0.93rem] text-text focus:border-natrium focus:outline-none">
                {ANNOUNCEMENT_DELAYS.map((d) => <option key={d.minutes} value={d.minutes}>{d.label.toLowerCase()}</option>)}
              </select>
            </label>
            <Button type="submit" variant="primar" busy={busy} disabled={!body.trim()}><Send size={15} />Skicka till förarna</Button>
          </div>
        </form>
      ) : <p className="mt-3 text-sm text-svag">Kvällen är över eller inställd. Ingen ny platsinfo kan skickas.</p>}
      <div className="mt-2"><ErrorBox error={error} /></div>
      {rows.length ? (
        <ul className="mt-4 grid gap-3">
          {rows.map((a) => (
            <li key={a.id} className="grid gap-1.5">
              <AnnouncementItem a={a} showEvening={false} />
              {!a.isPublic && open ? (
                <Button variant="sekundar" size="sm" className="justify-self-end" onClick={() => void release(a.id)}>Släpp till publiken nu</Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
