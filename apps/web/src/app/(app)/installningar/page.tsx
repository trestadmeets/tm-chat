'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { SESSION_KEY, useSession } from '@/lib/session';
import { Button, ErrorBox, Field, Input, cx } from '@/components/ui';

const THEMES = [['mork', 'Mörkt'], ['ljus', 'Ljust'], ['system', 'Följ enheten']] as const;

export default function ProfileSettings() {
  const s = useSession();
  const qc = useQueryClient();
  const [displayName, setDisplayName] = useState(s.user.displayName);
  const [statusText, setStatusText] = useState(s.user.statusText ?? '');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function save(body: Record<string, unknown>) {
    setBusy(true); setError(null); setSaved(false);
    try {
      await api('/me/profile', { method: 'PATCH', body });
      await qc.invalidateQueries({ queryKey: SESSION_KEY });
      setSaved(true);
    } catch (e) { setError(e); } finally { setBusy(false); }
  }

  return (
    <div className="grid gap-10">
      <form method="post" className="grid max-w-[28rem] gap-4" onSubmit={(e) => { e.preventDefault(); void save({ displayName, statusText: statusText || null }); }}>
        <Field label="Alias" hint="Ditt alias är det enda andra ser: i chatten, i tävlingar och på leaderboards. Använd inte ditt riktiga namn.">{(id) => <Input id={id} value={displayName} onChange={(e) => setDisplayName(e.target.value)} minLength={2} maxLength={24} required />}</Field>
        <Field label="Statusrad" hint="Syns bredvid ditt alias, t.ex. ”På väg till träffen”.">{(id) => <Input id={id} value={statusText} onChange={(e) => setStatusText(e.target.value)} maxLength={128} />}</Field>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primar" busy={busy}>Spara profil</Button>
          {saved ? <span className="text-sm text-gront" role="status">Profilen är sparad</span> : null}
        </div>
        <ErrorBox error={error} />
        <p className="text-sm text-svag">Användarnamn: @{s.user.username}{s.user.email ? `, e-post: ${s.user.email}` : ''}. Kontakta en administratör för att ändra dem.</p>
      </form>

      <fieldset>
        <legend className="mb-3 text-sm font-medium">Tema</legend>
        <div className="flex flex-wrap gap-2">
          {THEMES.map(([v, label]) => (
            <button key={v} type="button" onClick={() => save({ theme: v })} aria-pressed={s.user.theme === v}
              className={cx('h-9 rounded-md border px-3.5 text-[0.93rem]', s.user.theme === v ? 'border-natrium bg-natrium/10 text-text' : 'border-linje text-dampad hover:text-text')}>
              {label}
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
