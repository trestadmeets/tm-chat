'use client';
import { Suspense, useEffect, useState } from 'react';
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
  const [invite, setInvite] = useState<'kontrollerar' | 'giltig' | 'ogiltig'>('kontrollerar');
  const [emailLocked, setEmailLocked] = useState(false);
  const [f, setF] = useState({ username: '', displayName: '', email: '', password: '', repeat: '' });
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!code) { setInvite('ogiltig'); return; }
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
        body: { invite: code, username: f.username, displayName: f.displayName, password: f.password, ...(f.email ? { email: f.email } : {}) },
      });
      await qc.fetchQuery({ queryKey: SESSION_KEY, queryFn: fetchSession });
      router.replace('/');
    } catch (err) {
      setError(err instanceof ApiError && err.details && Array.isArray(err.details) ? new Error((err.details as { fel: string }[])[0]!.fel) : err);
    } finally {
      setBusy(false);
    }
  }

  if (invite === 'kontrollerar') return <AuthShell title="Skapa konto" lead="Kontrollerar inbjudan …">{null}</AuthShell>;
  if (invite === 'ogiltig') {
    return (
      <AuthShell title="Inbjudan fungerar inte" lead="Länken är ogiltig, har redan använts eller har gått ut. Be en administratör om en ny inbjudan.">
        <Button variant="sekundar" onClick={() => router.push('/logga-in')}>Till inloggningen</Button>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Skapa konto" lead="Ditt konto får grundbehörighet. Övriga behörigheter ges av en administratör efter att ni har träffats.">
      <form method="post" onSubmit={submit} className="grid gap-4">
        <Field label="Namn" hint="Visas för andra medlemmar.">{(id) => <Input id={id} value={f.displayName} onChange={set('displayName')} required maxLength={64} autoComplete="name" />}</Field>
        <Field label="Användarnamn" hint="a–z, 0–9, punkt, bindestreck och understreck.">{(id) => <Input id={id} value={f.username} onChange={set('username')} required minLength={3} maxLength={32} autoComplete="username" pattern="[a-zA-Z0-9_.\-]{3,32}" />}</Field>
        <Field label={emailLocked ? 'E-post (samma som i inbjudan)' : 'E-post (valfritt)'}>{(id) => <Input id={id} type="email" value={f.email} onChange={set('email')} required={emailLocked} autoComplete="email" />}</Field>
        <Field label="Lösenord" hint="Minst 12 tecken. En mening fungerar bra.">{(id) => <Input id={id} type="password" value={f.password} onChange={set('password')} required minLength={12} autoComplete="new-password" />}</Field>
        <Field label="Upprepa lösenord">{(id) => <Input id={id} type="password" value={f.repeat} onChange={set('repeat')} required autoComplete="new-password" />}</Field>
        <ErrorBox error={error} />
        <Button type="submit" variant="primar" busy={busy} disabled={!hydrated} className="mt-1 h-10">Skapa konto</Button>
      </form>
    </AuthShell>
  );
}

export default function RegisterPage() {
  return <Suspense><RegisterForm /></Suspense>;
}
