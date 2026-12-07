'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Search as SearchIcon, X } from 'lucide-react';
import type { Message } from '@/lib/chat/timeline';
import { Button } from '@/components/ui';

/**
 * Sökning i det krypterade rummet. Servern kan inte läsa meddelandena, så sökningen sker här,
 * bland de meddelanden som redan är dekrypterade i minnet. Inget index sparas på disk,
 * och sökorden lämnar aldrig enheten.
 */

const norm = (s: string) => s.toLocaleLowerCase('sv');

function snippet(text: string, q: string) {
  const i = norm(text).indexOf(norm(q));
  if (i < 0) return { before: text.slice(0, 120), hit: '', after: '' };
  const start = Math.max(0, i - 40);
  return {
    before: (start > 0 ? '… ' : '') + text.slice(start, i),
    hit: text.slice(i, i + q.length),
    after: text.slice(i + q.length, i + q.length + 80),
  };
}

export function SearchPanel({ messages, name, canLoadOlder, loadOlder, onJump, onClose }: {
  messages: Message[]; name: (mxid: string) => string;
  canLoadOlder: boolean; loadOlder: () => Promise<void>;
  onJump: (id: string) => void; onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const query = q.trim();
  const readable = messages.filter((m) => m.state === 'ok');
  const hits = useMemo(() => {
    if (query.length < 2) return [];
    const nq = norm(query);
    return readable
      .filter((m) => norm(m.body).includes(nq) || (m.attachment && norm(m.attachment.name).includes(nq)) || norm(name(m.sender)).includes(nq))
      .reverse();
  }, [readable, query, name]);

  async function older() {
    setLoading(true);
    try { await loadOlder(); } finally { setLoading(false); }
  }

  return (
    <div className="border-b border-linje bg-panel/60 px-3 py-2 sm:px-5" role="search">
      <div className="flex items-center gap-2">
        <SearchIcon size={16} className="shrink-0 text-dampad" aria-hidden />
        <label htmlFor="sok-i-rummet" className="sr-only">Sök i meddelanden</label>
        <input
          id="sok-i-rummet" ref={input} value={q} onChange={(e) => setQ(e.target.value)} maxLength={100}
          onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
          placeholder="Sök i meddelanden"
          className="h-8 min-w-0 flex-1 bg-transparent text-text placeholder:text-svag focus:outline-none"
        />
        <button className="rounded p-1 text-dampad hover:bg-upphojd hover:text-text" aria-label="Stäng sökningen" onClick={onClose}><X size={16} /></button>
      </div>
      <p className="text-xs text-svag">Sökningen sker bara på den här enheten, bland {readable.length} inlästa meddelanden. Servern ser varken meddelandena eller vad du söker efter.</p>
      {query.length >= 2 ? (
        <div className="mt-2 max-h-[40vh] overflow-y-auto">
          <p className="mb-1 text-sm text-dampad" aria-live="polite" data-testid="sokresultat-antal">
            {hits.length === 0 ? 'Inga träffar.' : hits.length === 1 ? '1 träff' : `${hits.length} träffar`}
          </p>
          <ul className="grid gap-0.5" data-testid="sokresultat">
            {hits.slice(0, 100).map((m) => {
              const text = m.attachment ? `${m.attachment.kind === 'bild' ? 'Bild' : 'Fil'}: ${m.attachment.name}` : m.body;
              const s = snippet(text, query);
              return (
                <li key={m.id}>
                  <button className="w-full rounded px-2 py-1 text-left hover:bg-upphojd" onClick={() => onJump(m.id)}>
                    <span className="text-sm font-medium">{name(m.sender)}</span>
                    <span className="ml-2 text-xs text-svag">{new Date(m.ts).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })}</span>
                    <span className="block truncate text-sm text-dampad">
                      {s.before}<mark className="rounded bg-natrium/30 px-0.5 text-text">{s.hit}</mark>{s.after}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {canLoadOlder ? (
        <div className="mt-1.5">
          <Button size="sm" variant="spok" busy={loading} onClick={() => void older()}>Sök längre bakåt</Button>
        </div>
      ) : query.length >= 2 ? <p className="mt-1 text-xs text-svag">Hela historiken som du kan läsa är genomsökt.</p> : null}
    </div>
  );
}
