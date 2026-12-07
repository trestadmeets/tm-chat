'use client';
import Link from 'next/link';
import { use, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, LogOut, Pencil, Power, Trash2, Plus, X, ShieldAlert } from 'lucide-react';
import { VERIFICATION_ACTIONS, type VerificationAction } from '@tm/shared';
import { api } from '@/lib/api';
import { useCan } from '@/lib/session';
import { dateTime, roleName, verificationLabel } from '@/lib/text';
import { Avatar, Button, Dialog, ErrorBox, Field, Input, Roles, Switch, Textarea, VerificationStatus, cx } from '@/components/ui';

interface Detail {
  user: { id: string; username: string; email: string | null; status: string; createdAt: string; lastSeenAt: string | null; mustChangePassword: boolean; displayName: string; statusText: string | null; mfaEnabled: boolean | null; activeSessions: number };
  verification: { status: string; changedAt: string; verifiedAt: string | null; note: string | null; changedByName: string | null; verifiedByName: string | null };
  verificationEvents: { id: number; action: string; oldStatus: string; newStatus: string; note: string | null; createdAt: string; performedByName: string | null }[];
  activeRoles: { id: number; key: string; grantedAt: string; expiresAt: string | null; note: string | null; grantedByName: string | null }[];
  roleHistory: { id: number; key: string; grantedAt: string; note: string | null; revokedAt: string | null; revokeReason: string | null; grantedByName: string | null; revokedByName: string | null }[];
  overrides: { permission: string; label: string; effect: 'allow' | 'deny'; grantedAt: string; grantedByName: string | null }[];
  effectivePermissions: string[];
  effectiveRoles: string[];
  canManage: boolean;
  isSelf: boolean;
}
interface Meta {
  roles: { key: string; name: string; rank: number; requiresVerification: boolean; canAssign: boolean }[];
  permissions: { key: string; label: string; category: string; canAllow: boolean }[];
}

const ROLE_INFO: Record<string, string> = {
  forare: 'Förarkanaler och förarregistret.',
  kvallslista: 'Infokanalen Kvällslista. Tas bort automatiskt efter 24 timmar.',
  sasongslista: 'Infokanalen Säsongslista, hela säsongen. Tas bort för hand.',
  moderator: 'Rapporter, varningar och moderering. Kräver tvåstegsverifiering.',
  administrator: 'Användare, verifiering, kanaler och listor. Utses bara av superadmin.',
  superadmin: 'Hela plattformen, inklusive administratörer och säkerhet.',
};
const ACTION_ORDER: VerificationAction[] = ['verifiera', 'markera_vantande', 'avsla', 'aterkalla'];
const ALLOWED_FROM: Record<VerificationAction, string[]> = {
  markera_vantande: ['ej_verifierad', 'avslagen', 'aterkallad'],
  verifiera: ['ej_verifierad', 'vantar_fysisk_verifiering', 'avslagen', 'aterkallad'],
  avsla: ['ej_verifierad', 'vantar_fysisk_verifiering'],
  aterkalla: ['verifierad'],
};

type Pending =
  | { kind: 'verification'; action: VerificationAction }
  | { kind: 'grant'; role: string }
  | { kind: 'revoke'; role: string }
  | { kind: 'status'; action: 'deactivate' | 'reactivate' | 'delete' | 'sessions/revoke' }
  | null;

export default function UserDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const can = useCan();
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['admin', 'user', id], queryFn: () => api<Detail>(`/admin/users/${id}`) });
  const { data: meta } = useQuery({ queryKey: ['admin', 'meta'], queryFn: () => api<Meta>('/admin/meta') });
  const [pending, setPending] = useState<Pending>(null);
  const [editing, setEditing] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin'] });

  if (error) return <ErrorBox error={error} />;
  if (!data || !meta) return <p className="text-dampad">Laddar …</p>;
  const { user, verification } = data;
  const editable = data.canManage && user.status !== 'raderad';
  const verified = verification.status === 'verifierad';
  const active = new Set(data.activeRoles.map((r) => r.key));

  return (
    <div className="max-w-[60rem]">
      <Link href="/admin/anvandare" className="mb-5 inline-flex items-center gap-1.5 text-sm text-dampad hover:text-text"><ArrowLeft size={15} />Alla användare</Link>

      <header className="mb-8 flex flex-wrap items-start gap-4">
        <Avatar name={user.displayName} size={56} />
        <div className="min-w-0 flex-1">
          <h1 className="rubrik text-[1.6rem] leading-tight">{user.displayName}</h1>
          <p className="text-dampad">@{user.username}{user.email ? `, ${user.email}` : ''}</p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Roles roles={data.activeRoles.map((r) => r.key)} />
            {user.status !== 'aktiv' ? <span className="text-sm font-medium text-brom">{user.status === 'inaktiverad' ? 'Kontot är inaktiverat' : 'Kontot är raderat'}</span> : null}
          </div>
        </div>
        {editable && can('user.manage') ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setEditing(true)}><Pencil size={14} />Redigera</Button>
            <Button size="sm" onClick={() => setPending({ kind: 'status', action: 'sessions/revoke' })} disabled={!user.activeSessions}><LogOut size={14} />Logga ut överallt</Button>
            {user.status === 'aktiv'
              ? <Button size="sm" variant="fara" onClick={() => setPending({ kind: 'status', action: 'deactivate' })}><Power size={14} />Inaktivera</Button>
              : <Button size="sm" onClick={() => setPending({ kind: 'status', action: 'reactivate' })}><Power size={14} />Återaktivera</Button>}
            <Button size="sm" variant="fara" onClick={() => setPending({ kind: 'status', action: 'delete' })}><Trash2 size={14} />Radera</Button>
          </div>
        ) : null}
      </header>

      {data.isSelf ? <Notice>Det här är ditt eget konto. Dina roller och din verifiering kan bara ändras av en annan administratör.</Notice>
        : !data.canManage ? <Notice>Användaren har samma eller högre behörighetsnivå än du. Du kan se uppgifterna men inte ändra dem.</Notice> : null}

      <div className="grid gap-10 lg:grid-cols-[1fr_17rem]">
        <div className="grid content-start gap-10">
          {/* ─────────── Verifiering ─────────── */}
          <Section title="Fysisk verifiering" lead="Verifiera personen efter att ni har träffats. Verifiering ger inga roller i sig; varje roll läggs till separat nedan.">
            <div className="rounded-lg border border-linje bg-panel p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <VerificationStatus status={verification.status} />
                  <p className="mt-1 text-sm text-dampad">
                    {verification.changedByName ? `Senast ändrad av ${verification.changedByName}, ${dateTime(verification.changedAt)}` : `Sedan ${dateTime(verification.changedAt)}`}
                  </p>
                  {verification.note ? <p className="mt-1 text-sm">Anteckning: {verification.note}</p> : null}
                </div>
                {editable && can('verification.manage') && user.status === 'aktiv' ? (
                  <div className="flex flex-wrap gap-2">
                    {ACTION_ORDER.filter((a) => ALLOWED_FROM[a].includes(verification.status)).map((a) => (
                      <Button key={a} size="sm" variant={a === 'verifiera' ? 'primar' : a === 'markera_vantande' ? 'sekundar' : 'fara'}
                        onClick={() => setPending({ kind: 'verification', action: a })}>
                        {VERIFICATION_ACTIONS[a].label}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </Section>

          {/* ─────────── Roller: en strömbrytare per roll ─────────── */}
          <Section title="Roller" lead="Varje roll slås på och av för sig. BAS har alla och kan inte tas bort.">
            <ul className="divide-y divide-linje overflow-hidden rounded-lg border border-linje bg-panel">
              {meta.roles.map((r) => {
                const on = active.has(r.key);
                const grant = data.activeRoles.find((x) => x.key === r.key);
                const blockedByVerification = !on && r.requiresVerification && !verified;
                const disabled = !editable || !r.canAssign || user.status !== 'aktiv' || blockedByVerification;
                const reason = !r.canAssign ? (r.key === 'administrator' || r.key === 'superadmin' ? 'Endast superadmin' : 'Saknar behörighet')
                  : blockedByVerification ? 'Kräver verifiering' : null;
                return (
                  <li key={r.key} className={cx('flex items-center gap-4 px-4 py-3.5', on && 'bg-natrium/[0.04]')}>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{r.name}</p>
                      <p className="text-sm text-dampad">{ROLE_INFO[r.key]}</p>
                      {grant ? <p className="mt-0.5 text-sm text-svag">Tilldelad {dateTime(grant.grantedAt)} av {grant.grantedByName ?? 'systemet'}{grant.note ? `: ”${grant.note}”` : ''}</p> : null}
                      {grant?.expiresAt ? <p className="mt-0.5 text-sm font-medium text-natrium">Tas bort automatiskt {dateTime(grant.expiresAt)}</p> : null}
                    </div>
                    {reason && editable ? <span className="hidden text-sm text-svag sm:block">{reason}</span> : null}
                    <Switch checked={on} disabled={disabled} label={`${r.name} ${on ? 'på' : 'av'}`}
                      onChange={(v) => setPending(v ? { kind: 'grant', role: r.key } : { kind: 'revoke', role: r.key })} />
                  </li>
                );
              })}
            </ul>
          </Section>

          {/* ─────────── Individuella behörigheter ─────────── */}
          {can('permission.override.manage') ? <Overrides data={data} meta={meta} editable={editable} onChange={refresh} /> : null}

          {/* ─────────── Historik ─────────── */}
          <Section title="Historik">
            <History data={data} />
          </Section>
        </div>

        <aside className="grid content-start gap-6 text-[0.95rem]">
          <InfoList rows={[
            ['Konto skapat', dateTime(user.createdAt)],
            ['Senast aktiv', dateTime(user.lastSeenAt)],
            ['Verifierad', verification.verifiedAt ? `${dateTime(verification.verifiedAt)} av ${verification.verifiedByName ?? 'systemet'}` : 'Nej'],
            ['Tvåstegsverifiering', user.mfaEnabled ? 'Aktiverad' : 'Inte aktiverad'],
            ['Inloggade enheter', String(user.activeSessions)],
            ...(user.mustChangePassword ? [['Lösenord', 'Måste bytas vid inloggning'] as [string, string]] : []),
          ]} />
          <details className="rounded-lg border border-linje p-4">
            <summary className="cursor-pointer font-medium">Gällande behörigheter ({data.effectivePermissions.length})</summary>
            <ul className="mt-3 grid gap-1 text-sm text-dampad">
              {data.effectivePermissions.map((p) => <li key={p}>{meta.permissions.find((x) => x.key === p)?.label ?? p}</li>)}
            </ul>
          </details>
        </aside>
      </div>

      <ConfirmAction pending={pending} onClose={() => setPending(null)} userId={id} userName={user.displayName} onDone={refresh} />
      {editing ? <EditDialog user={user} onClose={() => setEditing(false)} onDone={refresh} /> : null}
    </div>
  );
}

function Section({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="rubrik text-lg">{title}</h2>
      {lead ? <p className="mb-4 mt-1 max-w-[62ch] text-dampad">{lead}</p> : <div className="mb-4" />}
      {children}
    </section>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="mb-8 flex items-start gap-2.5 rounded-md border border-linje bg-panel px-4 py-3 text-dampad"><ShieldAlert size={18} className="mt-0.5 shrink-0" />{children}</p>;
}

function InfoList({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid gap-3 rounded-lg border border-linje p-4">
      {rows.map(([k, v]) => <div key={k}><dt className="text-sm text-dampad">{k}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}

function History({ data }: { data: Detail }) {
  const items = [
    ...data.verificationEvents.map((e) => ({
      at: e.createdAt, text: `${VERIFICATION_ACTIONS[e.action as VerificationAction]?.label ?? e.action}: ${verificationLabel(e.oldStatus)} → ${verificationLabel(e.newStatus)}`,
      by: e.performedByName, note: e.note,
    })),
    ...data.roleHistory.filter((r) => r.key !== 'bas').flatMap((r) => [
      { at: r.grantedAt, text: `${roleName(r.key)} tilldelad`, by: r.grantedByName, note: r.note },
      ...(r.revokedAt ? [{ at: r.revokedAt, text: r.revokeReason === 'utgangen' ? `${roleName(r.key)} gick ut` : `${roleName(r.key)} borttagen`, by: r.revokedByName, note: r.revokeReason === 'utgangen' ? null : r.revokeReason }] : []),
    ]),
  ].sort((a, b) => +new Date(b.at) - +new Date(a.at));
  if (!items.length) return <p className="text-dampad">Inga ändringar ännu.</p>;
  return (
    <ol className="grid gap-0 border-l border-linje">
      {items.map((it, i) => (
        <li key={i} className="relative pb-4 pl-5">
          <span className="absolute -left-[4.5px] top-2 size-2 rounded-full bg-linje" aria-hidden />
          <p>{it.text}</p>
          <p className="text-sm text-dampad">{dateTime(it.at)} av {it.by ?? 'systemet'}{it.note ? `, ”${it.note}”` : ''}</p>
        </li>
      ))}
    </ol>
  );
}

function Overrides({ data, meta, editable, onChange }: { data: Detail; meta: Meta; editable: boolean; onChange: () => void }) {
  const [perm, setPerm] = useState('');
  const [effect, setEffect] = useState<'allow' | 'deny'>('allow');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const options = meta.permissions.filter((p) => effect === 'deny' || p.canAllow);
  async function add(e: React.FormEvent) {
    e.preventDefault(); if (!perm) return; setBusy(true); setError(null);
    try { await api(`/admin/users/${data.user.id}/overrides`, { method: 'POST', body: { permission: perm, effect } }); setPerm(''); onChange(); }
    catch (err) { setError(err); } finally { setBusy(false); }
  }
  async function remove(p: string) {
    setError(null);
    try { await api(`/admin/users/${data.user.id}/overrides/${encodeURIComponent(p)}`, { method: 'DELETE' }); onChange(); } catch (err) { setError(err); }
  }
  return (
    <Section title="Individuella behörigheter" lead="Undantag från rollerna för just den här personen. Ett nekande gäller alltid före rollernas behörigheter.">
      {data.overrides.length ? (
        <ul className="mb-4 divide-y divide-linje rounded-lg border border-linje">
          {data.overrides.map((o) => (
            <li key={o.permission} className="flex items-center gap-3 px-4 py-2.5">
              <span className={cx('text-sm font-semibold', o.effect === 'allow' ? 'text-gront' : 'text-brom')}>{o.effect === 'allow' ? 'Tillåts' : 'Nekas'}</span>
              <span className="flex-1">{o.label}</span>
              <span className="hidden text-sm text-svag sm:inline">{o.grantedByName}, {dateTime(o.grantedAt)}</span>
              {editable ? <button onClick={() => remove(o.permission)} className="rounded p-1 text-dampad hover:bg-upphojd hover:text-text" aria-label={`Ta bort undantaget ${o.label}`}><X size={16} /></button> : null}
            </li>
          ))}
        </ul>
      ) : <p className="mb-4 text-dampad">Inga undantag.</p>}
      {editable ? (
        <form method="post" onSubmit={add} className="flex flex-wrap gap-2">
          <select aria-label="Effekt" value={effect} onChange={(e) => { setEffect(e.target.value as 'allow' | 'deny'); setPerm(''); }} className="h-9 rounded-md border border-linje bg-asfalt px-2.5 text-text">
            <option value="allow">Tillåt</option><option value="deny">Neka</option>
          </select>
          <select aria-label="Behörighet" value={perm} onChange={(e) => setPerm(e.target.value)} className="h-9 min-w-[16rem] flex-1 rounded-md border border-linje bg-asfalt px-2.5 text-text">
            <option value="">Välj behörighet …</option>
            {options.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
          <Button type="submit" busy={busy} disabled={!perm}><Plus size={15} />Lägg till</Button>
        </form>
      ) : null}
      <div className="mt-3"><ErrorBox error={error} /></div>
    </Section>
  );
}

function ConfirmAction({ pending, onClose, userId, userName, onDone }: { pending: Pending; onClose: () => void; userId: string; userName: string; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!pending) return null;

  const cfg = (() => {
    switch (pending.kind) {
      case 'verification': {
        const map: Record<VerificationAction, [string, string, string]> = {
          verifiera: ['Verifiera person', `Bekräfta att du har träffat ${userName} och kontrollerat identiteten. Inga roller läggs till automatiskt.`, 'Verifiera'],
          markera_vantande: ['Väntar på fysisk verifiering', `Markera att ett möte med ${userName} är planerat.`, 'Markera'],
          avsla: ['Avslå verifiering', `${userName} förblir BAS-användare.`, 'Avslå'],
          aterkalla: ['Återkalla verifiering', `Alla roller som kräver verifiering (förare, listor, moderator, administratör) tas bort från ${userName} direkt. BAS finns kvar.`, 'Återkalla'],
        };
        const [t, d, b] = map[pending.action];
        return { title: t, desc: d, button: b, danger: pending.action === 'avsla' || pending.action === 'aterkalla', noteLabel: 'Intern anteckning (valfritt)',
          run: () => api(`/admin/users/${userId}/verification`, { method: 'POST', body: { action: pending.action, ...(note ? { note } : {}) } }) };
      }
      case 'grant':
        return { title: `Lägg till ${roleName(pending.role)}`, desc: `${userName} får behörigheterna direkt. Övriga roller påverkas inte.`, button: 'Lägg till', danger: false, noteLabel: 'Intern anteckning (valfritt)',
          run: () => api(`/admin/users/${userId}/roles`, { method: 'POST', body: { role: pending.role, ...(note ? { note } : {}) } }) };
      case 'revoke':
        return { title: `Ta bort ${roleName(pending.role)}`, desc: `${userName} förlorar åtkomsten direkt. Övriga roller finns kvar.`, button: 'Ta bort', danger: true, noteLabel: 'Orsak (valfritt)',
          run: () => api(`/admin/users/${userId}/roles/${pending.role}`, { method: 'DELETE', body: note ? { reason: note } : {} }) };
      case 'status': {
        const map = {
          deactivate: ['Inaktivera konto', `${userName} loggas ut överallt och kan inte logga in. Roller och historik sparas.`, 'Inaktivera', true],
          reactivate: ['Återaktivera konto', `${userName} kan logga in igen med samma roller som tidigare.`, 'Återaktivera', false],
          delete: ['Radera konto', `Kontot avidentifieras, alla roller tas bort och personen loggas ut. Revisionshistoriken sparas. Det går inte att ångra.`, 'Radera konto', true],
          'sessions/revoke': ['Logga ut överallt', `${userName} loggas ut från alla enheter.`, 'Logga ut', false],
        } as const;
        const [t, d, b, danger] = map[pending.action];
        return { title: t, desc: d, button: b, danger, noteLabel: pending.action === 'sessions/revoke' ? null : 'Orsak (valfritt)',
          run: () => api(`/admin/users/${userId}/${pending.action}`, { method: 'POST', body: note && pending.action !== 'sessions/revoke' ? { reason: note } : {} }) };
      }
    }
  })();

  async function confirm(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { await cfg.run(); setNote(''); onDone(); onClose(); } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(v) => { if (!v) { setNote(''); setError(null); onClose(); } }} title={cfg.title} description={cfg.desc}>
      <form method="post" onSubmit={confirm} className="grid gap-4">
        {cfg.noteLabel ? <Field label={cfg.noteLabel} hint="Syns bara för administratörer och sparas i historiken.">{(id) => <Textarea id={id} rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field> : null}
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="spok" onClick={onClose}>Avbryt</Button>
          <Button type="submit" variant={cfg.danger ? 'fara' : 'primar'} busy={busy} autoFocus>{cfg.button}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function EditDialog({ user, onClose, onDone }: { user: Detail['user']; onClose: () => void; onDone: () => void }) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [email, setEmail] = useState(user.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { await api(`/admin/users/${user.id}`, { method: 'PATCH', body: { displayName, email: email || null } }); onDone(); onClose(); }
    catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Redigera uppgifter">
      <form method="post" onSubmit={submit} className="grid gap-4">
        <Field label="Alias" hint="Det enda andra medlemmar ser. Inte personens riktiga namn.">{(id) => <Input id={id} value={displayName} onChange={(e) => setDisplayName(e.target.value)} required minLength={2} maxLength={24} />}</Field>
        <Field label="E-post">{(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="spok" onClick={onClose}>Avbryt</Button>
          <Button type="submit" variant="primar" busy={busy}>Spara ändringar</Button>
        </div>
      </form>
    </Dialog>
  );
}
