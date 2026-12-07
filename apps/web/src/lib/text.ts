import { ROLES, VERIFICATION_LABELS, type RoleKey, type VerificationStatus } from '@tm/shared';

export const roleName = (k: string) => ROLES[k as RoleKey]?.name ?? k;
export const verificationLabel = (s: string) => VERIFICATION_LABELS[s as VerificationStatus] ?? s;

const dtf = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeStyle: 'short' });
const df = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium' });
export const dateTime = (v: string | Date | null | undefined) => (v ? dtf.format(new Date(v)) : '–');
export const date = (v: string | Date | null | undefined) => (v ? df.format(new Date(v)) : '–');

/** Läsbara namn på händelser i revisionsloggen. */
export const AUDIT_LABELS: Record<string, string> = {
  'roll.tilldelad': 'Roll tilldelad',
  'roll.aterkallad': 'Roll återkallad',
  'verifiering.andrad': 'Verifiering ändrad',
  'behorighet.undantag_satt': 'Individuell behörighet satt',
  'behorighet.undantag_borttaget': 'Individuell behörighet borttagen',
  'konto.registrerat': 'Konto registrerat via inbjudan',
  'konto.registrerat_oppet': 'Konto registrerat utan inbjudan',
  'konto.skapat_av_admin': 'Konto skapat av administratör',
  'konto.uppgifter_andrade': 'Kontouppgifter ändrade',
  'konto.inaktiverat': 'Konto inaktiverat',
  'konto.ateraktiverat': 'Konto återaktiverat',
  'konto.raderat': 'Konto raderat',
  'konto.sessioner_aterkallade': 'Alla inloggningar avslutade',
  'session.utloggad': 'Inloggning avslutad',
  'inbjudan.skapad': 'Inbjudan skapad',
  'inbjudan.aterkallad': 'Inbjudan återkallad',
  'system.forsta_superadmin': 'Första superadmin skapad',
  'race.plats_skapad': 'Race hub: plats tillagd',
  'race.plats_andrad': 'Race hub: plats ändrad',
  'race.plats_arkiverad': 'Race hub: plats arkiverad',
  'race.plats_aterstalld': 'Race hub: plats återställd',
  'race.slappt': 'Race hub: plats släppt',
  'race.slappt_till_publik': 'Race hub: släppt till publiken i förtid',
  'kanal.wipe': 'Kanal wipead',
  'kanal.oppnad': 'Kanal öppnad igen',
  'dm.forfragan_godkand': 'Meddelandeförfrågan godkänd',
  'dm.forfragan_avbojd': 'Meddelandeförfrågan avböjd',
  'larm.polis': 'Skickade POLIS-larm till infokanalerna',
  'plats.lackforsok': 'Försökte dela en plats utanför infokanalerna (stoppat)',
};
export const auditLabel = (a: string) => AUDIT_LABELS[a] ?? a;
