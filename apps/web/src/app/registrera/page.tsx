'use client';
import { RememberMe } from '@/components/RememberMe';
import { requestInstallGuide } from '@/lib/pwa';
import { Suspense, useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, fetchSession } from '@/lib/api';
import { SESSION_KEY } from '@/lib/session';
import { AuthShell } from '@/components/AuthShell';
import { useHydrated } from '@/lib/useHydrated';
import { Button, ErrorBox, Field, Input } from '@/components/ui';

function RegisterForm() {
  const code = useSearchParams().get('kod') ?? '';
  const router = useRouter();
  const qc = useQueryClient();
  const [invite, setInvite] = useState<'kontrollerar' | 'giltig' | 'ogiltig' | 'ingen'>('kontrollerar');
  const [emailLocked, setEmailLocked] = useState(false);
  const [f, setF] = useState({ username: '', displayName: '', email: '', password: '', repeat: '' });
  const [remember, setRemember] = useState(false);
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!code) {
      // Utan inbjudan: går bara om öppen registrering är påslagen.
      api<{ open: boolean }>('/auth/registration').then((r) => setInvite(r.open ? 'ingen' : 'ogiltig')).catch(() => setInvite('ogiltig'));
      return;
    }
    api<{ emailLocked: boolean }>(`/auth/invite/${encodeURIComponent(code)}`)
      .then((r) => { setInvite('giltig'); setEmailLocked(r.emailLocked); })
      .catch(() => setInvite('ogiltig'));
  }, [code]);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (f.password !== f.repeat) { setError(new Error('Lösenorden matchar inte.')); return; }
    setBusy(true);
    setError(null);
    try {
      await api('/auth/register', {
        method: 'POST',
        body: { ...(code ? { invite: code } : {}), username: f.username, displayName: f.displayName, password: f.password, remember, ...(f.email ? { email: f.email } : {}) },
      });
      await qc.fetchQuery({ queryKey: SESSION_KEY, queryFn: fetchSession });
      // Guiden för hemskärmen visas när appen öppnas.
      requestInstallGuide();
      router.replace('/');
    } catch (err) {
      setError(err instanceof ApiError && err.details && Array.isArray(err.details) ? new Error((err.details as { fel: string }[])[0]!.fel) : err);
    } finally {
      setBusy(false);
    }
  }

  if (invite === 'kontrollerar') return <AuthShell title="Skapa konto" lead={code ? 'Kontrollerar inbjudan …' : ' '}>{null}</AuthShell>;
  if (invite === 'ogiltig') {
    return (
      <AuthShell title={code ? 'Inbjudan fungerar inte' : 'Konton skapas via inbjudan'}
        lead={code ? 'Länken är ogiltig, har redan använts eller har gått ut. Be en administratör om en ny inbjudan.' : 'Be en administratör om en inbjudan.'}>
        <Button variant="sekundar" onClick={() => router.push('/logga-in')}>Till inloggningen</Button>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Skapa konto" lead={invite === 'ingen'
      ? 'Du ser ingenting i appen förrän en administratör har träffat dig och verifierat ditt konto. Efter att du skapat kontot får du en QR-kod att visa upp.'
      : 'Ditt konto får grundbehörighet. Övriga behörigheter ges av en administratör efter att ni har träffats.'}>
      <form method="post" onSubmit={submit} className="grid gap-4">
        <div role="note" className="flex gap-3 rounded-lg border border-natrium/50 bg-natrium/10 p-3.5 text-[0.95rem]">
          <AlertTriangle className="mt-0.5 shrink-0 text-natrium" size={19} />
          <p><strong className="text-natrium">Välj ett alias.</strong> Ditt alias är det enda andra ser: i chatten, i tävlingar och på leaderboards. Använd inte ditt riktiga namn.</p>
        </div>
        <Field label="Alias" hint="2–24 tecken, till exempel Nattugglan. Kan inte vara samma som användarnamnet.">{(id) => <Input id={id} value={f.displayName} onChange={set('displayName')} required minLength={2} maxLength={24} autoComplete="off" placeholder="Ditt alias" />}</Field>
        <Field label="Användarnamn" hint="Används för inloggning och syns som @användarnamn. Inte heller ditt riktiga namn. a–z, 0–9, punkt, bindestreck och understreck.">{(id) => <Input id={id} value={f.username} onChange={set('username')} required minLength={3} maxLength={32} autoComplete="username" pattern="[a-zA-Z0-9_.\-]{3,32}" />}</Field>
        <Field label={emailLocked ? 'E-post (samma som i inbjudan)' : 'E-post (valfritt)'}>{(id) => <Input id={id} type="email" value={f.email} onChange={set('email')} required={emailLocked} autoComplete="email" />}</Field>
        <Field label="Lösenord" hint="Minst 8 tecken. Längre är säkrare.">{(id) => <Input id={id} type="password" value={f.password} onChange={set('password')} required minLength={8} autoComplete="new-password" />}</Field>
        <Field label="Upprepa lösenord">{(id) => <Input id={id} type="password" value={f.repeat} onChange={set('repeat')} required autoComplete="new-password" />}</Field>
        <RememberMe checked={remember} onChange={setRemember} />
        <ErrorBox error={error} />
        <Button type="submit" variant="primar" busy={busy} disabled={!hydrated} className="mt-1 h-10">Skapa konto</Button>
        <p className="text-sm text-dampad">Har du redan ett konto? <Link href="/logga-in" className="font-medium text-text underline underline-offset-2">Logga in</Link></p>
      </form>
    </AuthShell>
  );
}

export default function RegisterPage() {
  return <Suspense><RegisterForm /></Suspense>;
}
