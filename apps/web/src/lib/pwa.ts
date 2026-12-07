'use client';
import { api } from '@/lib/api';

/**
 * Appläget (hemskärmen) och pushnotiser.
 *
 * Service workern (/sw.js) tar emot notiserna och öppnar rätt sida när man trycker på en. Den cachar
 * ingenting. Prenumerationen skickas till servern, som binder den till inloggningen: loggar man ut
 * får enheten inga fler notiser.
 */

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };
let installEvent: InstallEvent | null = null;
const installListeners = new Set<() => void>();

/** Körs en gång när appen startar. */
export function startPwa() {
  if (typeof window === 'undefined') return;
  // Android/Chrome: webbläsaren erbjuder installation. Händelsen sparas så att guiden kan visa en knapp.
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e as InstallEvent;
    installListeners.forEach((f) => f());
  });
  window.addEventListener('appinstalled', () => { installEvent = null; installListeners.forEach((f) => f()); });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
}

export const canPromptInstall = () => installEvent !== null;
export function onInstallChange(f: () => void) { installListeners.add(f); return () => { installListeners.delete(f); }; }
export async function promptInstall(): Promise<boolean> {
  if (!installEvent) return false;
  const e = installEvent;
  await e.prompt();
  const { outcome } = await e.userChoice;
  installEvent = null;
  installListeners.forEach((f) => f());
  return outcome === 'accepted';
}

/** Öppnad från hemskärmen, i eget appläge. */
export function isStandalone() {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export type Platform = 'iphone' | 'android';
/** Gissning utifrån webbläsaren. Personen kan alltid välja själv. */
export function guessPlatform(): Platform | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iphone';
  if (/Android/i.test(ua)) return 'android';
  return null;
}

// ─────────── Installationsguiden ───────────
const GUIDE_AFTER_LOGIN = 'tm:installguide-visa';
const GUIDE_HIDDEN = 'tm:installguide-dold';
/** Inloggnings- och registreringssidan ber om att guiden visas när appen öppnas. */
export function requestInstallGuide() { try { sessionStorage.setItem(GUIDE_AFTER_LOGIN, '1'); } catch { /* privat läge */ } }
export function shouldShowInstallGuide() {
  try {
    // Bara på mobilen, och inte om appen redan är öppnad från hemskärmen.
    if (isStandalone() || navigator.webdriver || !guessPlatform()) return false;
    return sessionStorage.getItem(GUIDE_AFTER_LOGIN) === '1' && localStorage.getItem(GUIDE_HIDDEN) !== '1';
  } catch { return false; }
}
export function installGuideSeen(forever: boolean) {
  try {
    sessionStorage.removeItem(GUIDE_AFTER_LOGIN);
    if (forever) localStorage.setItem(GUIDE_HIDDEN, '1');
  } catch { /* privat läge */ }
}

// ─────────── Pushnotiser ───────────
export function pushSupported() {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function keyBytes(base64url: string) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ?? navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

async function send(sub: PushSubscription) {
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  const platform = guessPlatform();
  await api('/push/subscribe', {
    method: 'POST',
    body: { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }, device: platform === 'iphone' ? 'iPhone' : platform === 'android' ? 'Android' : 'Dator' },
  });
}

/** Måste anropas från ett tryck på en knapp: annars frågar inte webbläsaren (särskilt Safari). */
export async function enablePush(): Promise<'pa' | 'nekad' | 'stods-ej' | 'av-pa-servern'> {
  if (!pushSupported()) return 'stods-ej';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'nekad';
  const cfg = await api<{ enabled: boolean; publicKey: string | null }>('/push/config');
  if (!cfg.enabled || !cfg.publicKey) return 'av-pa-servern';
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.publicKey) });
  await send(sub);
  return 'pa';
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/**
 * Efter en ny inloggning: enheten har redan en prenumeration och tillåtelse, så den knyts till den
 * nya inloggningen utan att personen behöver göra något.
 */
export async function resyncPush() {
  try {
    if (!pushSupported() || Notification.permission !== 'granted') return;
    const sub = await currentSubscription();
    if (sub) await send(sub);
  } catch { /* nästa gång */ }
}
