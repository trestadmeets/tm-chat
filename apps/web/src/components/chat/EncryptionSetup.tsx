'use client';
import { useState } from 'react';
import { Copy, Download, KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { useChatManager, useChatStatus } from '@/lib/chat/context';
import { Button, ErrorBox, Field, Input } from '@/components/ui';
import { DeviceVerification } from './DeviceVerification';

/**
 * Visas tills den här enheten kan läsa och skicka krypterade meddelanden.
 *  - Första gången: skapa återställningsnyckel.
 *  - Ny enhet: verifiera med återställningsnyckeln eller med en annan inloggad enhet.
 */
export function EncryptionSetup() {
  const status = useChatStatus();
  if (status.kind !== 'klar') return null;
  if (status.encryption === 'ny') return <CreateRecoveryKey />;
  if (status.encryption === 'overifierad') return <VerifyThisDevice />;
  if (status.encryption === 'nycklar') return <WaitForBackupKey />;
  return null;
}

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-[34rem] p-6">{children}</div>;
}

function CreateRecoveryKey() {
  const m = useChatManager()!;
  const [key, setKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  async function create() {
    setBusy(true); setError(null);
    try { setKey(await m.setupEncryption()); } catch (e) { console.error(e); setError(new Error('Det gick inte att skapa nyckeln. Försök igen.')); } finally { setBusy(false); }
  }
  function download() {
    const blob = new Blob([`Trestad Meets – återställningsnyckel\n\n${key}\n\nFörvara den här nyckeln säkert. Den behövs för att läsa dina meddelanden på en ny enhet.\n`], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'trestad-meets-aterstallningsnyckel.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  if (done) return null;
  return (
    <Panel>
      <KeyRound size={26} className="mb-3 text-natrium" aria-hidden />
      {!key ? (
        <>
          <h2 className="rubrik text-xl">Skapa din återställningsnyckel</h2>
          <p className="mt-2 text-dampad">
            Dina meddelanden krypteras på din enhet innan de skickas. Inte ens Trestad Meets kan läsa dem.
            Återställningsnyckeln låter dig läsa dina meddelanden om du loggar in på en ny telefon eller dator.
          </p>
          <p className="mt-2 text-dampad">Tappar du både nyckeln och alla dina inloggade enheter går gamla meddelanden inte att få tillbaka. Det kan ingen administratör hjälpa till med.</p>
          <ErrorBox error={error} />
          <Button variant="primar" className="mt-5" busy={busy} onClick={create}>Skapa återställningsnyckel</Button>
        </>
      ) : (
        <>
          <h2 className="rubrik text-xl">Spara nyckeln nu</h2>
          <p className="mt-2 text-dampad">Den visas bara en gång. Spara den i en lösenordshanterare eller skriv ut den. Dela den aldrig med någon.</p>
          <p className="tillat-markering mt-4 select-all break-words rounded-md border border-linje bg-asfalt px-3 py-3 font-medium tracking-wide" data-testid="aterstallningsnyckel">{key}</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="spok" onClick={() => navigator.clipboard.writeText(key)}><Copy size={15} />Kopiera</Button>
            <Button size="sm" variant="spok" onClick={download}><Download size={15} />Ladda ner</Button>
          </div>
          <label className="mt-5 flex items-start gap-2.5">
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-1 size-4 accent-[var(--c-natrium)]" />
            <span>Jag har sparat nyckeln på ett säkert ställe.</span>
          </label>
          <Button variant="primar" className="mt-4" disabled={!saved} onClick={() => { setDone(true); void m.recoveryKeySaved(); }}>Fortsätt till chatten</Button>
        </>
      )}
    </Panel>
  );
}

function ResetIdentity({ onBack }: { onBack: () => void }) {
  const m = useChatManager()!;
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { setKey(await m.resetIdentity(password)); setPassword(''); } catch (err) { setError(err); } finally { setBusy(false); }
  }

  if (key) {
    return (
      <div className="mt-5 grid gap-3">
        <p>Klart. Här är din nya återställningsnyckel. Den visas bara en gång.</p>
        <p className="select-all break-words rounded-md border border-linje bg-asfalt px-3 py-3 font-medium tracking-wide" data-testid="aterstallningsnyckel">{key}</p>
        <div><Button size="sm" variant="spok" onClick={() => navigator.clipboard.writeText(key)}><Copy size={15} />Kopiera</Button></div>
        <label className="flex items-start gap-2.5">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-1 size-4 accent-[var(--c-natrium)]" />
          <span>Jag har sparat nyckeln på ett säkert ställe.</span>
        </label>
        <div><Button variant="primar" disabled={!saved} onClick={() => void m.recoveryKeySaved()}>Fortsätt till chatten</Button></div>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={submit} className="mt-5 grid gap-4">
      <p className="text-dampad">Utan återställningsnyckeln eller en annan inloggad enhet går äldre meddelanden inte att låsa upp. Det är priset för att ingen annan heller kan läsa dem.</p>
      <p className="text-dampad">Du kan börja om med en ny krypteringsidentitet. Dina roller och kanaler påverkas inte, men <strong className="text-text">alla äldre meddelanden blir oläsbara</strong> för dig, och de du chattar med får se att din identitet har bytts.</p>
      <label className="flex items-start gap-2.5">
        <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-1 size-4 accent-[var(--c-natrium)]" />
        <span>Jag förstår att äldre meddelanden inte går att få tillbaka.</span>
      </label>
      <Field label="Ditt lösenord för Trestad Meets">{(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}</Field>
      <ErrorBox error={error} />
      <div className="flex gap-2">
        <Button type="button" variant="spok" onClick={onBack}>Tillbaka</Button>
        <Button type="submit" variant="fara" busy={busy} disabled={!confirm}>Börja om</Button>
      </div>
    </form>
  );
}

/**
 * Enheten är verifierad men saknar nyckeln till säkerhetskopian. Efter en verifiering med
 * en annan enhet skickas nyckeln oftast inom några sekunder. Annars: återställningsnyckeln.
 */
function WaitForBackupKey() {
  const m = useChatManager()!;
  const [mode, setMode] = useState<'vanta' | 'nyckel'>('vanta');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { await m.verifyWithRecoveryKey(key); } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <Panel>
      <ShieldCheck size={26} className="mb-3 text-natrium" aria-hidden />
      <h2 className="rubrik text-xl">Enheten är verifierad</h2>
      {mode === 'vanta' ? (
        <>
          <p className="mt-2 flex items-center gap-2 text-dampad" role="status">
            <Loader2 size={16} className="animate-spin" aria-hidden />
            Hämtar nyckeln till äldre meddelanden från din andra enhet …
          </p>
          <p className="mt-2 text-dampad">Håll den andra enheten inloggad och öppen en liten stund. Händer inget kan du använda återställningsnyckeln i stället.</p>
          <div className="mt-5 grid gap-2">
            <Button onClick={() => setMode('nyckel')}>Använd återställningsnyckeln</Button>
            <button className="mt-2 text-sm text-dampad underline-offset-2 hover:underline" onClick={() => void m.continueWithoutBackup()}>
              Fortsätt utan äldre meddelanden
            </button>
          </div>
        </>
      ) : (
        <form method="post" onSubmit={submit} className="mt-5 grid gap-4">
          <Field label="Återställningsnyckel" hint="48 tecken i grupper om fyra. Mellanslag spelar ingen roll.">
            {(id) => <Input id={id} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} required />}
          </Field>
          <ErrorBox error={error} />
          <div className="flex gap-2">
            <Button type="button" variant="spok" onClick={() => setMode('vanta')}>Tillbaka</Button>
            <Button type="submit" variant="primar" busy={busy}>Använd nyckeln</Button>
          </div>
        </form>
      )}
    </Panel>
  );
}

function VerifyThisDevice() {
  const m = useChatManager()!;
  const [mode, setMode] = useState<'val' | 'nyckel' | 'enhet' | 'tappat'>('val');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { await m.verifyWithRecoveryKey(key); } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <Panel>
      <ShieldCheck size={26} className="mb-3 text-natrium" aria-hidden />
      <h2 className="rubrik text-xl">Verifiera den här enheten</h2>
      <p className="mt-2 text-dampad">
        Du har loggat in på en ny enhet. Innan den får läsa och skicka krypterade meddelanden behöver du bekräfta att det är du.
      </p>
      {mode === 'val' ? (
        <div className="mt-5 grid gap-2">
          <Button variant="primar" onClick={() => setMode('enhet')}>Verifiera med en annan inloggad enhet</Button>
          <Button onClick={() => setMode('nyckel')}>Använd återställningsnyckeln</Button>
          <button className="mt-2 text-sm text-dampad underline-offset-2 hover:underline" onClick={() => setMode('tappat')}>Jag har inte tillgång till någon av dem</button>
        </div>
      ) : mode === 'nyckel' ? (
        <form method="post" onSubmit={submit} className="mt-5 grid gap-4">
          <Field label="Återställningsnyckel" hint="48 tecken i grupper om fyra. Mellanslag spelar ingen roll.">
            {(id) => <Input id={id} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} required />}
          </Field>
          <ErrorBox error={error} />
          <div className="flex gap-2">
            <Button type="button" variant="spok" onClick={() => setMode('val')}>Tillbaka</Button>
            <Button type="submit" variant="primar" busy={busy}>Verifiera</Button>
          </div>
        </form>
      ) : mode === 'enhet' ? (
        <div className="mt-5"><DeviceVerification onCancel={() => setMode('val')} /></div>
      ) : (
        <ResetIdentity onBack={() => setMode('val')} />
      )}
    </Panel>
  );
}
