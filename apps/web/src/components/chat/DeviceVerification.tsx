'use client';
import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { QrCode, ScanLine, ShieldCheck } from 'lucide-react';
import {
  CryptoEvent, VerificationPhase, VerificationRequestEvent, VerifierEvent,
  type ShowQrCodeCallbacks, type ShowSasCallbacks, type VerificationRequest, type Verifier,
} from 'matrix-js-sdk/lib/crypto-api';
import { useChatClient, useChatManager } from '@/lib/chat/context';
import { Button, Dialog, ErrorBox } from '@/components/ui';
import { useQrCamera } from '@/components/QrScanner';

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
  | { kind: 'valj' }
  | { kind: 'jamfor'; sas: ShowSasCallbacks }
  | { kind: 'qr_bekrafta'; qr: ShowQrCodeCallbacks }
  | { kind: 'qr_skannad' }
  | { kind: 'klar' }
  | { kind: 'avbruten'; message: string };

/** Följer en verifiering från start till klar, oavsett vilken enhet som startade den och vilket sätt som används. */
function useVerification(request: VerificationRequest | null) {
  const [stage, setStage] = useState<Stage>({ kind: 'vantar' });
  useEffect(() => {
    if (!request) return;
    let verifier: Verifier | undefined;
    const attach = (v: Verifier) => {
      if (verifier === v) return;
      verifier = v;
      v.on(VerifierEvent.ShowSas, (sas) => setStage({ kind: 'jamfor', sas }));
      v.on(VerifierEvent.ShowReciprocateQr, (qr) => setStage({ kind: 'qr_bekrafta', qr }));
      const sas = v.getShowSasCallbacks();
      if (sas) setStage({ kind: 'jamfor', sas });
      const qr = v.getReciprocateQrCodeCallbacks();
      if (qr) setStage({ kind: 'qr_bekrafta', qr });
      v.verify().then(() => setStage({ kind: 'klar' })).catch(() => {});
    };
    const onChange = () => {
      if (request.phase === VerificationPhase.Done) setStage({ kind: 'klar' });
      else if (request.phase === VerificationPhase.Cancelled) {
        setStage({ kind: 'avbruten', message: request.cancellingUserId ? 'Verifieringen avbröts.' : 'Verifieringen avbröts eller tog för lång tid.' });
      } else if (request.verifier) attach(request.verifier);
      else if (request.phase === VerificationPhase.Ready) setStage((st) => (st.kind === 'vantar' ? { kind: 'valj' } : st));
    };
    request.on(VerificationRequestEvent.Change, onChange);
    onChange();
    return () => { request.off(VerificationRequestEvent.Change, onChange); };
  }, [request]);
  return [stage, setStage] as const;
}

/** Visar den här enhetens QR-kod, låter en skanna den andra enhetens kod, eller jämföra symboler. */
function ChooseMethod({ request, onScanned }: { request: VerificationRequest; onScanned: () => void }) {
  const [qr, setQr] = useState<string | null | undefined>(undefined);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    void request.generateQRCode().then(async (bytes) => {
      const url = bytes ? await QRCode.toDataURL([{ data: bytes, mode: 'byte' }], { errorCorrectionLevel: 'L', margin: 2, width: 260 }) : null;
      if (live) setQr(url);
    }).catch(() => { if (live) setQr(null); });
    return () => { live = false; };
  }, [request]);
  const canScan = request.otherPartySupportsMethod('m.qr_code.show.v1');

  async function scanned(data: number[]) {
    setError(null);
    try {
      const v = await request.scanQRCode(new Uint8ClampedArray(data));
      onScanned();
      void v.verify().catch(() => {});
    } catch {
      setError(new Error('Koden kunde inte användas. Kontrollera att den kommer från din andra enhet.'));
    }
  }

  return (
    <div className="grid gap-4">
      {scanning ? (
        <QrCamera onData={(d) => void scanned(d)} />
      ) : qr ? (
        <div className="grid justify-items-center gap-2">
          <img src={qr} alt="QR-kod för att verifiera enheten" width={260} height={260} className="rounded-md bg-white" data-testid="verifiering-qr" />
          <p className="text-center text-sm text-dampad">Skanna koden med din andra enhet.</p>
        </div>
      ) : qr === undefined ? <p className="text-dampad">Skapar QR-kod …</p> : null}
      <ErrorBox error={error} />
      <div className="flex flex-wrap gap-2">
        {canScan && !scanning ? <Button variant={qr ? 'spok' : 'primar'} onClick={() => setScanning(true)}><ScanLine size={16} />Skanna den andra enhetens kod</Button> : null}
        {scanning && qr ? <Button variant="spok" onClick={() => setScanning(false)}><QrCode size={16} />Visa min kod i stället</Button> : null}
        <Button variant="spok" busy={busy} onClick={async () => { setBusy(true); try { await request.startVerification('m.sas.v1'); } catch { setBusy(false); } }}>Jämför symboler i stället</Button>
      </div>
    </div>
  );
}

function QrCamera({ onData }: { onData: (data: number[]) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const camera = useQrCamera(video, (hit) => { if (hit.binaryData.length) onData(hit.binaryData); });
  if (camera === 'saknas') return <p className="text-dampad">Kameran kunde inte startas. Tillåt kameran i webbläsaren, eller jämför symboler i stället.</p>;
  return (
    <div className="relative mx-auto aspect-square w-full max-w-72 overflow-hidden rounded-md bg-black">
      <video ref={video} muted playsInline className="size-full object-cover" aria-label="Kamerabild" />
      <div aria-hidden className="pointer-events-none absolute inset-[14%] rounded-lg border-2 border-natrium/80" />
      {camera === 'startar' ? <p className="absolute inset-x-0 bottom-3 text-center text-sm text-white/80">Startar kameran …</p> : null}
    </div>
  );
}

function Progress({ request, stage, setStage, onCancel }: { request: VerificationRequest | null; stage: Stage; setStage: (s: Stage) => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  if (stage.kind === 'vantar') return <p className="text-dampad">Väntar på den andra enheten …</p>;
  if (stage.kind === 'valj') return request ? <ChooseMethod request={request} onScanned={() => setStage({ kind: 'qr_skannad' })} /> : null;
  if (stage.kind === 'qr_skannad') return <p className="text-dampad">Koden är läst. Bekräfta på den andra enheten.</p>;
  if (stage.kind === 'klar') return <p className="flex items-center gap-2 text-gront"><ShieldCheck size={18} />Enheten är verifierad.</p>;
  if (stage.kind === 'avbruten') return <ErrorBox error={new Error(stage.message)} />;
  if (stage.kind === 'qr_bekrafta') {
    return (
      <div className="grid gap-4">
        <p>Din andra enhet har läst QR-koden. Bekräfta bara om det var du som just skannade den.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primar" busy={busy} onClick={() => { setBusy(true); stage.qr.confirm(); }}>Ja, det var jag</Button>
          <Button variant="fara" onClick={() => { stage.qr.cancel(); onCancel(); }}>Nej</Button>
        </div>
      </div>
    );
  }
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
  const [stage, setStage] = useVerification(request);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    let req: VerificationRequest | null = null;
    client.getCrypto()!.requestOwnUserVerification()
      .then((r) => { if (cancelled) void r.cancel(); else { req = r; setRequest(r); } })
      .catch(() => setError(new Error('Kunde inte starta verifieringen.')));
    return () => { cancelled = true; if (req && req.phase !== VerificationPhase.Done) void req.cancel(); };
  }, [client]);

  useEffect(() => { if (stage.kind === 'klar') void manager?.refreshEncryption(); }, [stage.kind, manager]);

  return (
    <div className="grid gap-4">
      {stage.kind === 'vantar' ? (
        <p className="text-dampad">Öppna Trestad Meets på en enhet där du redan är inloggad. Där visas en fråga om att verifiera den här enheten.</p>
      ) : null}
      <ErrorBox error={error} />
      <Progress request={request} stage={stage} setStage={setStage} onCancel={onCancel} />
      {stage.kind !== 'klar' ? <div><Button variant="spok" onClick={onCancel}>Avbryt</Button></div> : null}
    </div>
  );
}

/** På en redan verifierad enhet: svara på förfrågan från ens nya enhet. */
export function IncomingVerification() {
  const client = useChatClient();
  const [request, setRequest] = useState<VerificationRequest | null>(null);
  const [stage, setStage] = useVerification(request);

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
          <Progress request={request} stage={stage} setStage={setStage} onCancel={close} />
          {stage.kind === 'klar' || stage.kind === 'avbruten' ? <div><Button onClick={() => setRequest(null)}>Stäng</Button></div> : null}
        </div>
      )}
    </Dialog>
  );
}
