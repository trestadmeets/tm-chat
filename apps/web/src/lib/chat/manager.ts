'use client';
/**
 * Den krypterade chatten (Matrix).
 *
 * Kryptering och dekryptering sker här i webbläsaren med vodozemac (Rust/WebAssembly)
 * via matrix-js-sdk. Servern får bara chiffertext. Privata nycklar sparas i webbläsarens
 * IndexedDB och lämnar aldrig enheten okrypterade.
 *
 * Inloggning: Trestad-API:t ger en engångsbiljett (60 s) som byts mot en egen
 * Matrix-inloggning för just den här enheten.
 */
import type { MatrixClient, MatrixEvent } from 'matrix-js-sdk';
import { clearAttachmentCache } from './attachments';
import type { GeneratedSecretStorageKey } from 'matrix-js-sdk/lib/crypto-api';
import { api, ApiError } from '@/lib/api';

/** Nekade för att avsändarens enhet eller identitet inte var känd (än). */
const TRUST_FAILURES = new Set(['UNSIGNED_SENDER_DEVICE', 'UNKNOWN_SENDER_DEVICE']);

export type ChatStatus =
  | { kind: 'startar' }
  | { kind: 'avstangd' } // chatten är inte konfigurerad på servern
  | { kind: 'fel'; message: string }
  | { kind: 'klar'; encryption: EncryptionState };

/**
 * ny        : kontot har ingen krypteringsidentitet än – återställningsnyckel ska skapas
 * overifierad: identiteten finns, men den här enheten är inte verifierad
 * nycklar   : enheten är verifierad men har ännu inte nyckeln till säkerhetskopian
 *             (väntar på den från en annan enhet, eller på återställningsnyckeln)
 * klar      : enheten är verifierad och kan läsa och skicka
 */
export type EncryptionState = 'ny' | 'overifierad' | 'nycklar' | 'klar';

interface StoredLogin { userId: string; deviceId: string; accessToken: string; baseUrl: string }

const storageKey = (trestadUserId: string) => `tm.chatt.${trestadUserId}`;
/** Användaren har valt att använda enheten utan äldre meddelanden från säkerhetskopian. */
const skipBackupKey = (trestadUserId: string) => `tm.chatt.${trestadUserId}.utan-kopia`;

function deviceName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Webbläsare';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return `Trestad Meets – ${browser}${os ? ` på ${os}` : ''}`;
}

type Listener = () => void;

/**
 * Ett direktmeddelande som väntar på att mottagaren ska kunna läsa det. Ett meddelande krypteras
 * bara till de enheter som finns när det skickas; har mottagaren ännu ingen verifierad enhet skulle
 * det aldrig gå att läsa. Det sparas därför här och skickas när mottagaren har en.
 */
export interface QueuedMessage { id: string; roomId: string; to: string; body: string; at: number }
const outboxKey = (trestadUserId: string) => `tm.chatt.${trestadUserId}.utkorg`;

export class ChatManager {
  client: MatrixClient | null = null;
  status: ChatStatus = { kind: 'startar' };
  private listeners = new Set<Listener>();
  /** Nyckeln till den krypterade nyckellagringen. Finns bara i minnet medan den behövs. */
  private secretKey: Uint8Array<ArrayBuffer> | null = null;
  private stopped = false;
  /** Sätts bara medan en ny krypteringsidentitet laddas upp (se fetchFn nedan). */
  private resetPassword: string | null = null;
  /** Medan en ny återställningsnyckel visas ska vyn inte hoppa vidare till chatten. */
  private showingRecoveryKey = false;
  /** Hämtning från säkerhetskopian pågår (med omförsök). */
  private restoring = false;

  /** Meddelanden som väntar på att mottagaren ska kunna läsa dem. Byts ut vid varje ändring (för React). */
  outbox: QueuedMessage[] = [];
  private flushing = false;
  private outboxTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private trestadUserId: string) {
    try { this.outbox = JSON.parse(localStorage.getItem(outboxKey(trestadUserId)) ?? '[]') as QueuedMessage[]; } catch { this.outbox = []; }
  }

  private saveOutbox(list: QueuedMessage[]) {
    this.outbox = list;
    if (list.length) localStorage.setItem(outboxKey(this.trestadUserId), JSON.stringify(list));
    else localStorage.removeItem(outboxKey(this.trestadUserId));
    this.notify();
  }

  /** Har personen minst en enhet som hen själv har verifierat? Då kan hen läsa det vi skickar. */
  async recipientReady(mxid: string): Promise<boolean> {
    const crypto = this.client?.getCrypto();
    if (!crypto) return false;
    const devices = (await crypto.getUserDeviceInfo([mxid], true)).get(mxid);
    for (const deviceId of devices?.keys() ?? []) {
      if ((await crypto.getDeviceVerificationStatus(mxid, deviceId))?.signedByOwner) return true;
    }
    return false;
  }

  queueMessage(roomId: string, to: string, body: string) {
    this.saveOutbox([...this.outbox, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, roomId, to, body, at: Date.now() }]);
    void this.flushOutbox();
  }
  removeQueued(id: string) { this.saveOutbox(this.outbox.filter((q) => q.id !== id)); }

  /** Skickar det som väntar, i ordning, till dem som nu kan läsa det. */
  async flushOutbox() {
    const client = this.client;
    if (!client || this.flushing || !this.outbox.length) return;
    this.flushing = true;
    try {
      const ready = new Map<string, boolean>();
      for (const q of this.outbox) {
        if (!client.getRoom(q.roomId)) continue;
        if (!ready.has(q.to)) ready.set(q.to, await this.recipientReady(q.to).catch(() => false));
        if (!ready.get(q.to)) continue;
        await client.sendMessage(q.roomId, { msgtype: 'm.text', body: q.body } as never);
        this.saveOutbox(this.outbox.filter((x) => x.id !== q.id));
      }
    } catch (e) {
      console.warn('Kunde inte skicka väntande meddelanden', e);
    } finally {
      this.flushing = false;
    }
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
  private set(status: ChatStatus) {
    this.status = status;
    for (const fn of this.listeners) fn();
  }
  /** För React: säger till när något i chatten har ändrats som påverkar visningen. */
  notify() { for (const fn of this.listeners) fn(); }

  private readStored(): StoredLogin | null {
    try { return JSON.parse(localStorage.getItem(storageKey(this.trestadUserId)) ?? 'null') as StoredLogin | null; } catch { return null; }
  }

  private async login(): Promise<StoredLogin> {
    const t = await api<{ homeserverUrl: string; userId: string; loginToken: string }>('/matrix/login', { method: 'POST' });
    const baseUrl = t.homeserverUrl.replace(/\/$/, '');
    const res = await fetch(`${baseUrl}/_matrix/client/v3/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'org.matrix.login.jwt', token: t.loginToken, initial_device_display_name: deviceName() }),
    });
    const body = await res.json() as { user_id?: string; device_id?: string; access_token?: string; error?: string };
    if (!res.ok || !body.access_token || !body.device_id || body.user_id !== t.userId) {
      throw new Error('Inloggningen i chatten misslyckades. Försök igen om en stund.');
    }
    const stored = { userId: t.userId, deviceId: body.device_id, accessToken: body.access_token, baseUrl };
    localStorage.setItem(storageKey(this.trestadUserId), JSON.stringify(stored));
    return stored;
  }

  async start(): Promise<void> {
    try {
      const sdk = await import('matrix-js-sdk');
      const { OnlySignedDevicesIsolationMode, CryptoEvent } = await import('matrix-js-sdk/lib/crypto-api');
      let login = this.readStored();
      if (!login) login = await this.login();
      if (this.stopped) return;

      const client = sdk.createClient({
        baseUrl: login.baseUrl,
        userId: login.userId,
        deviceId: login.deviceId,
        accessToken: login.accessToken,
        timelineSupport: true,
        // Egna enheter verifieras med QR-kod eller genom att jämföra symboler.
        verificationMethods: ['m.sas.v1', 'm.qr_code.show.v1', 'm.qr_code.scan.v1', 'm.reciprocate.v1'],
        // Chatten har inga lösenord. När en ny krypteringsidentitet ska laddas upp går den
        // i stället via Trestad-API:t, som kontrollerar lösenordet först.
        fetchFn: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (this.resetPassword !== null && url.includes('/keys/device_signing/upload')) {
            const { auth: _auth, ...keys } = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            try {
              await api('/matrix/reset-identity', { method: 'POST', body: { password: this.resetPassword, keys } });
              return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
            } catch (e) {
              return new Response(JSON.stringify({ errcode: 'M_FORBIDDEN', error: e instanceof Error ? e.message : 'Nekad' }), { status: 403, headers: { 'content-type': 'application/json' } });
            }
          }
          return fetch(input, init);
        },
        cryptoCallbacks: {
          getSecretStorageKey: async ({ keys }) => {
            const keyId = Object.keys(keys)[0];
            if (!keyId || !this.secretKey) throw new Error('Återställningsnyckeln behövs');
            return [keyId, this.secretKey];
          },
          cacheSecretStorageKey: (_keyId, _info, key) => { this.secretKey = key; },
        },
      });
      this.client = client;
      // Varje enhet har sin egen nyckeldatabas i webbläsaren.
      await client.initRustCrypto({ cryptoDatabasePrefix: `tm-${login.deviceId}` });
      const crypto = client.getCrypto()!;
      // Skicka aldrig nycklar till enheter som ägaren inte har verifierat.
      crypto.setDeviceIsolationMode(new OnlySignedDevicesIsolationMode());

      client.on(sdk.HttpApiEvent.SessionLoggedOut, () => {
        // Enheten är borttagen på servern (utloggad, återkallad eller inaktiverat konto).
        void this.wipe().then(() => this.set({ kind: 'fel', message: 'Du har loggats ut från chatten. Ladda om sidan för att logga in igen.' }));
      });
      client.on(CryptoEvent.KeysChanged, () => { void this.refreshEncryption(); this.retryUndecryptable(); });
      client.on(CryptoEvent.UserTrustStatusChanged, () => { void this.refreshEncryption(); this.retryUndecryptable(); });
      // Avsändarens enheter och identitet är hämtade: meddelanden som nekades för att avsändaren
      // ännu var okänd kan läsas nu.
      client.on(CryptoEvent.DevicesUpdated, () => { this.retryUndecryptable(); void this.flushOutbox(); });
      // När enheten fått nyckeln till säkerhetskopian (t.ex. efter emoji-verifiering från en annan
      // enhet): hämta äldre meddelandenycklar direkt i stället för att vänta på enstaka försök.
      client.on(CryptoEvent.KeyBackupDecryptionKeyCached, () => {
        void this.refreshEncryption();
        void client.getCrypto()?.checkKeyBackupAndEnable().then(() => this.restoreFromBackup());
      });
      // Ett meddelande som inte gick att läsa: nyckeln kan finnas i säkerhetskopian, eller hamna där strax.
      client.on(sdk.MatrixEventEvent.Decrypted, (event) => {
        if (!event.isDecryptionFailure()) return;
        this.restoreFromBackup();
        // Nyckeln finns ofta redan, men avsändarens identitet var inte hämtad när meddelandet kom
        // (t.ex. när det skickades medan man var borta). Försök igen när den har hunnit hämtas.
        if (TRUST_FAILURES.has(event.decryptionFailureReason ?? '')) this.retryUndecryptable(2_000);
      });

      await new Promise<void>((resolve, reject) => {
        const onSync = (state: string, _prev: unknown, data?: { error?: Error }) => {
          if (state === 'PREPARED' || state === 'SYNCING') { client.off(sdk.ClientEvent.Sync, onSync); resolve(); }
          if (state === 'ERROR' && data?.error && 'httpStatus' in data.error && (data.error as { httpStatus: number }).httpStatus === 401) {
            client.off(sdk.ClientEvent.Sync, onSync); reject(data.error);
          }
        };
        client.on(sdk.ClientEvent.Sync, onSync);
        void client.startClient({ initialSyncLimit: 40, lazyLoadMembers: true });
      });
      if (this.stopped) return;
      this.set({ kind: 'klar', encryption: await this.encryptionState() });
      // Väntande direktmeddelanden: skicka så fort mottagaren har en verifierad enhet.
      void this.flushOutbox();
      this.outboxTimer ??= setInterval(() => void this.flushOutbox(), 20_000);
    } catch (e) {
      if (e instanceof ApiError && e.status === 503) return this.set({ kind: 'avstangd' });
      const status = (e as { httpStatus?: number }).httpStatus;
      if (status === 401) {
        // Sparad inloggning gäller inte längre. Rensa och försök en gång till.
        await this.wipe();
        if (!this.stopped && !sessionStorage.getItem('tm.chatt.omstart')) {
          sessionStorage.setItem('tm.chatt.omstart', '1');
          return this.start();
        }
      }
      console.error(e);
      this.set({ kind: 'fel', message: e instanceof Error && /[åäö]/i.test(e.message) ? e.message : 'Chatten kunde inte startas. Ladda om sidan och försök igen.' });
    } finally {
      sessionStorage.removeItem('tm.chatt.omstart');
    }
  }

  private async encryptionState(): Promise<EncryptionState> {
    const client = this.client!;
    const crypto = client.getCrypto()!;
    const userId = client.getSafeUserId();
    if (!(await crypto.userHasCrossSigningKeys(userId, true))) return 'ny';
    const status = await crypto.getDeviceVerificationStatus(userId, client.getDeviceId()!);
    if (!status?.crossSigningVerified) return 'overifierad';
    if (localStorage.getItem(skipBackupKey(this.trestadUserId))) return 'klar';
    if (await crypto.getSessionBackupPrivateKey()) return 'klar';
    // Finns ingen säkerhetskopia på servern finns inget att vänta på.
    try { if (!(await crypto.getKeyBackupInfo())) return 'klar'; } catch { return 'klar'; }
    return 'nycklar';
  }

  /** Använd enheten utan äldre meddelanden (nya meddelanden fungerar som vanligt). */
  async continueWithoutBackup() {
    localStorage.setItem(skipBackupKey(this.trestadUserId), '1');
    await this.refreshEncryption();
  }

  async refreshEncryption() {
    if (this.status.kind !== 'klar' || !this.client || this.showingRecoveryKey) return;
    const encryption = await this.encryptionState();
    if (encryption !== this.status.encryption) this.set({ kind: 'klar', encryption });
  }

  /**
   * Första gången: skapar kontots krypteringsidentitet, en återställningsnyckel och en
   * krypterad säkerhetskopia av meddelandenycklarna. Returnerar återställningsnyckeln,
   * som bara visas för användaren och aldrig sparas någonstans av oss.
   */
  async setupEncryption(): Promise<string> {
    const crypto = this.client!.getCrypto()!;
    const recovery: GeneratedSecretStorageKey = await crypto.createRecoveryKeyFromPassphrase();
    this.secretKey = recovery.privateKey;
    this.showingRecoveryKey = true;
    try {
      await crypto.bootstrapCrossSigning({ authUploadDeviceSigningKeys: async (makeRequest) => { await makeRequest(null); } });
      await crypto.bootstrapSecretStorage({ createSecretStorageKey: async () => recovery, setupNewSecretStorage: true, setupNewKeyBackup: true });
    } catch (e) {
      this.showingRecoveryKey = false;
      throw e;
    } finally {
      this.secretKey = null;
    }
    return recovery.encodedPrivateKey!;
  }

  /** Användaren har sparat återställningsnyckeln – visa chatten. */
  async recoveryKeySaved() {
    this.showingRecoveryKey = false;
    await this.refreshEncryption();
  }

  /** Verifierar den här enheten med återställningsnyckeln och hämtar äldre meddelandenycklar från säkerhetskopian. */
  async verifyWithRecoveryKey(input: string) {
    const { decodeRecoveryKey } = await import('matrix-js-sdk/lib/crypto-api');
    const client = this.client!;
    const crypto = client.getCrypto()!;
    let key: Uint8Array<ArrayBuffer>;
    try { key = decodeRecoveryKey(input.trim()); } catch { throw new Error('Det ser inte ut som en återställningsnyckel. Kontrollera att du skrivit av den rätt.'); }
    const def = await client.secretStorage.getKey();
    if (!def || !(await client.secretStorage.checkKey(key, def[1]))) throw new Error('Fel återställningsnyckel.');
    this.secretKey = key;
    try {
      await crypto.bootstrapCrossSigning({});
      await crypto.loadSessionBackupPrivateKeyFromSecretStorage();
    } finally {
      this.secretKey = null;
    }
    await crypto.checkKeyBackupAndEnable();
    await this.refreshEncryption();
    this.restoreFromBackup();
  }

  /**
   * Försöker läsa olästa meddelanden igen. SDK:n gör det själv när en ny nyckel kommer, men inte när
   * avsändarens identitet blir känd, och meddelanden från okända eller osignerade enheter nekas.
   * Varje meddelande provas några gånger; en enhet som faktiskt är osignerad förblir oläsbar.
   */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = new WeakMap<object, number>();
  private retryUndecryptable(delay = 500) {
    const client = this.client;
    if (!client || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.client !== client || this.stopped) return;
      // getCrypto() är RustCrypto, som också är SDK:ns CryptoBackend för attemptDecryption.
      const backend = client.getCrypto() as unknown as Parameters<MatrixEvent['attemptDecryption']>[0] | undefined;
      if (!backend) return;
      for (const room of client.getRooms()) {
        for (const ev of room.getLiveTimeline().getEvents()) {
          if (!ev.isDecryptionFailure()) continue;
          const n = this.retries.get(ev) ?? 0;
          if (n >= 5) continue;
          this.retries.set(ev, n + 1);
          void ev.attemptDecryption(backend, { isRetry: true }).catch(() => {});
        }
      }
    }, delay);
  }

  /**
   * Hämtar äldre meddelandenycklar från säkerhetskopian. Försöker igen en stund senare, eftersom
   * en annan enhet kan ha nycklar som ännu inte hunnit laddas upp (det sker med några sekunders fördröjning).
   */
  private restoreFromBackup() {
    const client = this.client;
    if (!client || this.restoring) return;
    this.restoring = true;
    const delays = [1_000, 10_000, 30_000, 60_000];
    delays.forEach((delay, i) => {
      setTimeout(() => {
        if (i === delays.length - 1) this.restoring = false;
        if (this.client !== client || this.stopped) return;
        const crypto = client.getCrypto();
        void crypto?.getSessionBackupPrivateKey().then((key) => (key ? crypto.restoreKeyBackup() : undefined))
          .catch((e) => console.warn('Kunde inte hämta äldre nycklar', e));
      }, delay);
    });
  }

  /**
   * Börja om: ny krypteringsidentitet och ny återställningsnyckel. Äldre meddelanden går inte
   * längre att läsa, och andra ser att identiteten har bytts. Kräver Trestad-lösenordet.
   */
  async resetIdentity(password: string): Promise<string> {
    const crypto = this.client!.getCrypto()!;
    this.resetPassword = password;
    this.showingRecoveryKey = true;
    try {
      await crypto.resetEncryption(async (makeRequest) => { await makeRequest(null); });
    } catch (e) {
      this.showingRecoveryKey = false;
      const msg = (e as { data?: { error?: string } }).data?.error;
      throw new Error(msg === 'Fel lösenord.' ? msg : 'Det gick inte att börja om. Kontrollera lösenordet och försök igen.');
    } finally {
      this.resetPassword = null;
    }
    const recovery = await crypto.createRecoveryKeyFromPassphrase();
    this.secretKey = recovery.privateKey;
    this.showingRecoveryKey = true;
    try {
      await crypto.bootstrapSecretStorage({ createSecretStorageKey: async () => recovery, setupNewSecretStorage: true });
    } catch (e) {
      this.showingRecoveryKey = false;
      throw e;
    } finally {
      this.secretKey = null;
    }
    return recovery.encodedPrivateKey!;
  }

  /** Utloggning från chatten på den här enheten: enheten tas bort och alla lokala nycklar raderas. */
  async logout() {
    this.stopped = true;
    try { await this.client?.logout(true); } catch { /* servern kan redan ha tagit bort enheten */ }
    await this.wipe();
  }

  /** Raderar allt lokalt: inloggning, nycklar och cache. */
  async wipe() {
    const client = this.client;
    this.client = null;
    client?.stopClient();
    try { await client?.clearStores(); } catch { /* finns inget att rensa */ }
    localStorage.removeItem(storageKey(this.trestadUserId));
    localStorage.removeItem(skipBackupKey(this.trestadUserId));
    localStorage.removeItem(outboxKey(this.trestadUserId));
    this.outbox = [];
  }

  stop() {
    // Dekrypterade bilagor ligger bara i minnet och släpps när chatten stängs.
    clearAttachmentCache();
    this.stopped = true;
    if (this.outboxTimer) clearInterval(this.outboxTimer);
    this.client?.stopClient();
  }
}
