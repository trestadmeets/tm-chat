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
};
export const auditLabel = (a: string) => AUDIT_LABELS[a] ?? a;
