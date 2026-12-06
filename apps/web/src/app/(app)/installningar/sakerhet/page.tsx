'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { api } from '@/lib/api';
import { SESSION_KEY, useAccountGate, useSession } from '@/lib/session';
import { dateTime } from '@/lib/text';
import { Button, ErrorBox, Field, Input } from '@/components/ui';
import { ChatDevices } from '@/components/chat/ChatDevices';

function Section({ title, children, lead }: { title: string; lead?: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-linje pb-10 last:border-0">
      <h2 className="rubrik text-lg">{title}</h2>
      {lead ? <p className="mb-5 mt-1 max-w-[60ch] text-dampad">{lead}</p> : <div className="mb-5" />}
      {children}
    </section>
  );
}

function PasswordForm() {
  const qc = useQueryClient();
  const [f, setF] = useState({ currentPassword: '', newPassword: '', repeat: '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (f.newPassword !== f.repeat) { setError(new Error('Lösenorden matchar inte.')); return; }
    setBusy(true); setError(null);
    try {
      await api('/me/password', { method: 'POST', body: { currentPassword: f.currentPassword, newPassword: f.newPassword } });
      setDone(true); setF({ currentPassword: '', newPassword: '', repeat: '' });
      await qc.invalidateQueries({ queryKey: SESSION_KEY });
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <form method="post" onSubmit={submit} className="grid max-w-[26rem] gap-4">
      <Field label="Nuvarande lösenord">{(id) => <Input id={id} type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} required />}</Field>
      <Field label="Nytt lösenord" hint="Minst 12 tecken.">{(id) => <Input id={id} type="password" autoComplete="new-password" minLength={12} value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} required />}</Field>
      <Field label="Upprepa nytt lösenord">{(id) => <Input id={id} type="password" autoComplete="new-password" value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} required />}</Field>
      <ErrorBox error={error} />
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primar" busy={busy}>Byt lösenord</Button>
        {done ? <span className="text-sm text-gront" role="status">Lösenordet är bytt. Dina andra inloggningar har avslutats.</span> : null}
      </div>
    </form>
  );
}

function Mfa() {
  const s = useSession();
  const qc = useQueryClient();
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [disable, setDisable] = useState({ password: '', code: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function start() {
    setBusy(true); setError(null);
    try {
      const r = await api<{ secret: string; uri: string }>('/me/mfa/setup', { method: 'POST' });
      setSetup({ ...r, qr: await QRCode.toDataURL(r.uri, { margin: 1, width: 200 }) });
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  async function confirm(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api<{ recoveryCodes: string[] }>('/me/mfa/enable', { method: 'POST', body: { code } });
      setCodes(r.recoveryCodes); setSetup(null);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  async function turnOff(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      await api('/me/mfa/disable', { method: 'POST', body: disable });
      await qc.invalidateQueries({ queryKey: SESSION_KEY });
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  if (codes) {
    return (
      <div className="grid max-w-[30rem] gap-4">
        <p className="text-gront">Tvåstegsverifiering är aktiverad.</p>
        <p className="text-dampad">Spara de här återställningskoderna på ett säkert ställe. Varje kod fungerar en gång om du tappar telefonen. De visas bara nu.</p>
        <ul className="grid grid-cols-2 gap-2 rounded-lg border border-linje bg-panel p-4 font-medium tracking-wide">
          {codes.map((c) => <li key={c}>{c}</li>)}
        </ul>
        <div><Button variant="primar" onClick={() => qc.invalidateQueries({ queryKey: SESSION_KEY })}>Jag har sparat koderna</Button></div>
      </div>
    );
  }
  if (s.mfa.enabled) {
    if (s.mfa.requiredForRole && !s.mfa.verifiedThisSession) {
      return (
        <div className="grid max-w-[30rem] gap-3">
          <p className="text-dampad">Tvåstegsverifiering är aktiverad, men den här inloggningen gjordes innan din roll krävde det. Logga in igen med koden från appen.</p>
          <div><Button variant="primar" onClick={async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); location.href = '/logga-in'; }}>Logga in igen</Button></div>
        </div>
      );
    }
    if (s.mfa.requiredForRole) return <p className="text-dampad">Aktiverad. Din roll kräver tvåstegsverifiering, så den kan inte stängas av.</p>;
    return (
      <form method="post" onSubmit={turnOff} className="grid max-w-[26rem] gap-4">
        <p className="text-gront">Aktiverad.</p>
        <Field label="Lösenord">{(id) => <Input id={id} type="password" value={disable.password} onChange={(e) => setDisable({ ...disable, password: e.target.value })} required />}</Field>
        <Field label="Kod från appen">{(id) => <Input id={id} inputMode="numeric" value={disable.code} onChange={(e) => setDisable({ ...disable, code: e.target.value.trim() })} required />}</Field>
        <ErrorBox error={error} />
        <div><Button type="submit" variant="fara" busy={busy}>Stäng av tvåstegsverifiering</Button></div>
      </form>
    );
  }
  if (setup) {
    return (
      <form method="post" onSubmit={confirm} className="grid max-w-[30rem] gap-4">
        <ol className="grid list-decimal gap-1 pl-5 text-dampad">
          <li>Öppna en autentiseringsapp, till exempel Google Authenticator, Microsoft Authenticator eller 1Password.</li>
          <li>Skanna QR-koden, eller skriv in nyckeln för hand.</li>
          <li>Ange den sexsiffriga koden som appen visar.</li>
        </ol>
        <div className="flex flex-wrap items-center gap-5">
          <img src={setup.qr} alt="QR-kod för tvåstegsverifiering" className="size-[200px] rounded-md bg-white p-1" />
          <p className="max-w-[16rem] break-all text-sm text-dampad">Nyckel: <span className="text-text">{setup.secret}</span></p>
        </div>
        <Field label="Kod från appen">{(id) => <Input id={id} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.trim())} required placeholder="123456" />}</Field>
        <ErrorBox error={error} />
        <div><Button type="submit" variant="primar" busy={busy}>Aktivera</Button></div>
      </form>
    );
  }
  return (
    <div className="grid gap-3">
      <ErrorBox error={error} />
      <div><Button variant="primar" onClick={start} busy={busy}>Aktivera tvåstegsverifiering</Button></div>
    </div>
  );
}

function Sessions() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['my-sessions'], queryFn: () => api<{ id: string; userAgent: string | null; createdAt: string; lastUsedAt: string; current: boolean }[]>('/me/sessions') });
  const end = async (id: string) => { await api(`/me/sessions/${id}`, { method: 'DELETE' }); await qc.invalidateQueries({ queryKey: ['my-sessions'] }); };
  const device = (ua: string | null) => {
    if (!ua) return 'Okänd enhet';
    const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Okänt system';
    const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Webbläsare';
    return `${br} på ${os}`;
  };
  return (
    <ul className="grid gap-2">
      {data?.map((s) => (
        <li key={s.id} className="flex items-center justify-between gap-4 rounded-md border border-linje bg-panel px-4 py-3">
          <div>
            <p className="font-medium">{device(s.userAgent)} {s.current ? <span className="text-sm font-normal text-gront">(den här enheten)</span> : null}</p>
            <p className="text-sm text-dampad">Senast aktiv {dateTime(s.lastUsedAt)}</p>
          </div>
          {!s.current ? <Button size="sm" variant="spok" onClick={() => end(s.id)}>Logga ut</Button> : null}
        </li>
      ))}
    </ul>
  );
}

export default function SecuritySettings() {
  const gate = useAccountGate();
  return (
    <div className="grid gap-10">
      {gate === 'losenord' ? <p role="alert" className="rounded-md border border-natrium/40 bg-natrium/10 px-4 py-3">Byt till ett eget lösenord innan du fortsätter.</p> : null}
      {gate === 'mfa' ? <p role="alert" className="rounded-md border border-natrium/40 bg-natrium/10 px-4 py-3">Din roll kräver tvåstegsverifiering. Aktivera den för att fortsätta.</p> : null}
      <Section title="Lösenord"><PasswordForm /></Section>
      {gate !== 'losenord' ? (
        <Section title="Tvåstegsverifiering" lead="Kräver en kod från din telefon vid inloggning. Obligatoriskt för moderatorer och administratörer.">
          <Mfa />
        </Section>
      ) : null}
      {!gate ? <Section title="Inloggade enheter" lead="Logga ut enheter du inte känner igen."><Sessions /></Section> : null}
      {!gate ? (
        <Section title="Enheter i chatten" lead="Varje enhet har egna krypteringsnycklar. Bara verifierade enheter får nycklar till nya meddelanden.">
          <ChatDevices />
        </Section>
      ) : null}
    </div>
  );
}
