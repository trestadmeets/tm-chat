'use client';
import { RememberMe } from '@/components/RememberMe';
import { requestInstallGuide } from '@/lib/pwa';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fetchSession } from '@/lib/api';
import { SESSION_KEY } from '@/lib/session';
import { AuthShell } from '@/components/AuthShell';
import { useHydrated } from '@/lib/useHydrated';
import { Button, ErrorBox, Field, Input } from '@/components/ui';
import { TestAccountsPanel } from '@/components/dev/TestAccounts';

export default function LoginPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [remember, setRemember] = useState(false);
  const hydrated = useHydrated();
  const open = useQuery({ queryKey: ['registrering'], queryFn: () => api<{ open: boolean }>('/auth/registration').then((r) => r.open) }).data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ ok?: true; mfaRequired?: true }>('/auth/login', {
        method: 'POST', body: { username, password, remember, ...(needsCode ? { totp: code } : {}) },
      });
      if (r.mfaRequired) { setNeedsCode(true); return; }
      await qc.fetchQuery({ queryKey: SESSION_KEY, queryFn: fetchSession });
      // Guiden för hemskärmen visas när appen öppnas.
      requestInstallGuide();
      router.replace('/');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Logga in" lead={needsCode ? 'Ange koden från din autentiseringsapp, eller en av dina återställningskoder.' : 'Välkommen tillbaka.'}>
      <form method="post" onSubmit={submit} className="grid gap-4">
        {!needsCode ? (
          <>
            <Field label="Användarnamn">{(id) => <Input id={id} autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} required />}</Field>
            <Field label="Lösenord">{(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}</Field>
            <RememberMe checked={remember} onChange={setRemember} />
          </>
        ) : (
          <Field label="Verifieringskod">{(id) => <Input id={id} inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value.trim())} required placeholder="123456" />}</Field>
        )}
        <ErrorBox error={error} />
        <Button type="submit" variant="primar" busy={busy} disabled={!hydrated} className="mt-1 h-10">Logga in</Button>
        {needsCode ? <Button type="button" variant="spok" onClick={() => { setNeedsCode(false); setCode(''); }}>Tillbaka</Button> : null}
      </form>
      {open ? (
        <p className="mt-8 text-sm text-dampad">Inget konto? <Link href="/registrera" className="font-medium text-text underline underline-offset-2">Skapa konto</Link></p>
      ) : open === false ? <p className="mt-8 text-sm text-svag">Konton skapas via inbjudan från en administratör.</p> : null}
      <TestAccountsPanel />
    </AuthShell>
  );
}
