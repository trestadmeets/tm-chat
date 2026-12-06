'use client';
import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  CryptoEvent, VerificationPhase, VerificationRequestEvent, VerifierEvent,
  type ShowSasCallbacks, type VerificationRequest, type Verifier,
} from 'matrix-js-sdk/lib/crypto-api';
import { useChatClient, useChatManager } from '@/lib/chat/context';
import { Button, Dialog, ErrorBox } from '@/components/ui';

/** Emoji-namnen enligt Matrix-specifikationen, på svenska. */
const SV: Record<string, string> = {
  Dog: 'Hund', Cat: 'Katt', Lion: 'Lejon', Horse: 'Häst', Unicorn: 'Enhörning', Pig: 'Gris', Elephant: 'Elefant', Rabbit: 'Kanin',
  Panda: 'Panda', Rooster: 'Tupp', Penguin: 'Pingvin', Turtle: 'Sköldpadda', Fish: 'Fisk', Octopus: 'Bläckfisk', Butterfly: 'Fjäril',
  Flower: 'Blomma', Tree: 'Träd', Cactus: 'Kaktus', Mushroom: 'Svamp', Globe: 'Jordglob', Moon: 'Måne', Cloud: 'Moln', Fire: 'Eld',
  Banana: 'Banan', Apple: 'Äpple', Strawberry: 'Jordgubbe', Corn: 'Majs', Pizza: 'Pizza', Cake: 'Tårta', Heart: 'Hjärta',
  Smiley: 'Smiley', Robot: 'Robot', Hat: 'Hatt', Glasses: 'Glasögon', Spanner: 'Skiftnyckel', Santa: 'Tomte', 'Thumbs Up': 'Tummen upp',
  Umbrella: 'Paraply', Hourglass: 'Timglas', Clock: 'Klocka', Gift: 'Present', 'Light Bulb': 'Glödlampa', Book: 'Bok', Pencil: 'Penna',
  Paperclip: 'Gem', Scissors: 'Sax', Lock: 'Lås', Key: 'Nyckel', Hammer: 'Hammare', Telephone: 'Telefon', Flag: 'Flagga', Train: 'Tåg',
  Bicycle: 'Cykel', Aeroplane: 'Flygplan', Rocket: 'Raket', Trophy: 'Pokal', Ball: 'Boll', Guitar: 'Gitarr', Trumpet: 'Trumpet',
  Bell: 'Bjällra', Anchor: 'Ankare', Headphones: 'Hörlurar', Folder: 'Mapp', Pin: 'Häftstift',
};

type Stage =
  | { kind: 'vantar' }
  | { kind: 'jamfor'; sas: ShowSasCallbacks }
  | { kind: 'klar' }
  | { kind: 'avbruten'; message: string };

/** Följer en verifiering från start till klar, oavsett vilken enhet som startade den. */
function useVerification(request: VerificationRequest | null) {
  const [stage, setStage] = useState<Stage>({ kind: 'vantar' });
  useEffect(() => {
    if (!request) return;
    let verifier: Verifier | undefined;
    const attach = (v: Verifier) => {
      if (verifier === v) return;
      verifier = v;
      v.on(VerifierEvent.ShowSas, (sas) => setStage({ kind: 'jamfor', sas }));
      v.verify().then(() => setStage({ kind: 'klar' })).catch(() => {});
    };
    const onChange = () => {
      if (request.phase === VerificationPhase.Done) setStage({ kind: 'klar' });
      else if (request.phase === VerificationPhase.Cancelled) {
        setStage({ kind: 'avbruten', message: request.cancellingUserId ? 'Verifieringen avbröts.' : 'Verifieringen avbröts eller tog för lång tid.' });
      } else if (request.verifier) attach(request.verifier);
    };
    request.on(VerificationRequestEvent.Change, onChange);
    onChange();
    return () => { request.off(VerificationRequestEvent.Change, onChange); };
  }, [request]);
  return stage;
}

function Compare({ stage, onCancel }: { stage: Stage; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  if (stage.kind === 'vantar') return <p className="text-dampad">Väntar på den andra enheten …</p>;
  if (stage.kind === 'klar') return <p className="flex items-center gap-2 text-gront"><ShieldCheck size={18} />Enheten är verifierad.</p>;
  if (stage.kind === 'avbruten') return <ErrorBox error={new Error(stage.message)} />;
  const emoji = stage.sas.sas.emoji ?? [];
  return (
    <div className="grid gap-4">
      <p>Kontrollera att samma symboler visas i samma ordning på båda enheterna.</p>
      <ol className="grid grid-cols-4 gap-2 sm:grid-cols-7" aria-label="Symboler att jämföra">
        {emoji.map(([e, name], i) => (
          <li key={i} className="grid place-items-center gap-1 rounded-md border border-linje bg-asfalt px-1 py-2 text-center">
            <span className="text-2xl" aria-hidden>{e}</span>
            <span className="text-xs text-dampad">{SV[name] ?? name}</span>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button variant="primar" busy={busy} onClick={async () => { setBusy(true); await stage.sas.confirm(); }}>De stämmer</Button>
        <Button variant="fara" onClick={() => { stage.sas.mismatch(); onCancel(); }}>De stämmer inte</Button>
      </div>
    </div>
  );
}

/** På den nya enheten: be en annan av ens egna enheter att bekräfta. */
export function DeviceVerification({ onCancel }: { onCancel: () => void }) {
  const client = useChatClient();
  const manager = useChatManager();
  const [request, setRequest] = useState<VerificationRequest | null>(null);
  const [error, setError] = useState<unknown>(null);
  const stage = useVerification(request);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    let req: VerificationRequest | null = null;
    client.getCrypto()!.requestOwnUserVerification()
      .then((r) => { if (cancelled) void r.cancel(); else { req = r; setRequest(r); } })
      .catch(() => setError(new Error('Kunde inte starta verifieringen.')));
    return () => { cancelled = true; if (req && req.phase !== VerificationPhase.Done) void req.cancel(); };
  }, [client]);

  // När den andra enheten har svarat startar den här enheten jämförelsen.
  useEffect(() => {
    if (!request) return;
    const onChange = () => {
      if (request.phase === VerificationPhase.Ready && request.initiatedByMe && !request.verifier) {
        void request.startVerification('m.sas.v1').catch(() => {});
      }
    };
    request.on(VerificationRequestEvent.Change, onChange);
    onChange();
    return () => { request.off(VerificationRequestEvent.Change, onChange); };
  }, [request]);

  useEffect(() => { if (stage.kind === 'klar') void manager?.refreshEncryption(); }, [stage.kind, manager]);

  return (
    <div className="grid gap-4">
      {stage.kind === 'vantar' ? (
        <p className="text-dampad">Öppna Trestad Meets på en enhet där du redan är inloggad. Där visas en fråga om att verifiera den här enheten.</p>
      ) : null}
      <ErrorBox error={error} />
      <Compare stage={stage} onCancel={onCancel} />
      {stage.kind !== 'klar' ? <div><Button variant="spok" onClick={onCancel}>Avbryt</Button></div> : null}
    </div>
  );
}

/** På en redan verifierad enhet: svara på förfrågan från ens nya enhet. */
export function IncomingVerification() {
  const client = useChatClient();
  const [request, setRequest] = useState<VerificationRequest | null>(null);
  const stage = useVerification(request);

  useEffect(() => {
    if (!client) return;
    const on = (r: VerificationRequest) => {
      // Bara förfrågningar mellan ens egna enheter hanteras här.
      if (r.isSelfVerification && !r.initiatedByMe) setRequest(r);
    };
    client.on(CryptoEvent.VerificationRequestReceived, on);
    return () => { client.off(CryptoEvent.VerificationRequestReceived, on); };
  }, [client]);

  const close = () => {
    if (request && request.phase !== VerificationPhase.Done && request.phase !== VerificationPhase.Cancelled) void request.cancel();
    setRequest(null);
  };
  const accepted = request && request.phase !== VerificationPhase.Requested;

  return (
    <Dialog open={!!request} onOpenChange={(v) => { if (!v) close(); }} title="Verifiera din nya enhet" description="En av dina enheter vill få tillgång till dina krypterade meddelanden.">
      {!accepted ? (
        <div className="grid gap-4">
          <p>Var det du som loggade in på en ny enhet just nu? Godkänn bara om du själv startade verifieringen.</p>
          <div className="flex gap-2">
            <Button variant="primar" onClick={() => void request?.accept()}>Det var jag – fortsätt</Button>
            <Button variant="spok" onClick={close}>Neka</Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-4">
          <Compare stage={stage} onCancel={close} />
          {stage.kind === 'klar' || stage.kind === 'avbruten' ? <div><Button onClick={() => setRequest(null)}>Stäng</Button></div> : null}
        </div>
      )}
    </Dialog>
  );
}
