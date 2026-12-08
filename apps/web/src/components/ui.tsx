'use client';
import * as RDialog from '@radix-ui/react-dialog';
import * as RSwitch from '@radix-ui/react-switch';
import { X } from 'lucide-react';
import { forwardRef, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { ROLES, type RoleKey } from '@tm/shared';
import { roleName, verificationLabel } from '@/lib/text';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

type Variant = 'primar' | 'sekundar' | 'fara' | 'spok';
const variants: Record<Variant, string> = {
  primar: 'bg-natrium text-natrium-text hover:brightness-110 font-semibold',
  sekundar: 'bg-upphojd text-text hover:bg-linje border border-linje',
  fara: 'bg-brom/15 text-brom hover:bg-brom/25 border border-brom/30',
  spok: 'text-dampad hover:text-text hover:bg-upphojd',
};

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean; size?: 'sm' | 'md' }>(
  function Button({ variant = 'sekundar', busy, size = 'md', className, children, disabled, ...rest }, ref) {
    return (
      <button
        ref={ref}
        disabled={disabled || busy}
        className={cx(
          'knapp-tryck inline-flex items-center justify-center gap-2 rounded-md transition-[background,filter,color,transform] duration-150 disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap',
          size === 'md' ? 'h-9 px-3.5 text-[0.93rem]' : 'h-7 px-2.5 text-sm',
          variants[variant], className,
        )}
        {...rest}
      >
        {busy ? <span className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden /> : null}
        {children}
      </button>
    );
  },
);

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={cx('h-10 w-full rounded-md border border-linje bg-asfalt px-3 text-text placeholder:text-svag focus:border-natrium focus:outline-none', className)}
      {...rest}
    />
  );
});

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cx('w-full rounded-md border border-linje bg-asfalt px-3 py-2 text-text placeholder:text-svag focus:border-natrium focus:outline-none', props.className)} />;
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-text">{label}</label>
      {children(id)}
      {error ? <p className="text-sm text-brom">{error}</p> : hint ? <p className="text-sm text-svag">{hint}</p> : null}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  return <p role="alert" key={msg} className="skaka rounded-md border border-brom/30 bg-brom/10 px-3 py-2 text-sm text-brom">{msg}</p>;
}

export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?';
  return (
    <span
      aria-hidden
      className="inline-grid shrink-0 place-items-center rounded-full bg-upphojd font-semibold text-dampad ring-1 ring-linje"
      style={{ width: size, height: size, fontSize: size * 0.38 }}
    >
      {initials}
    </span>
  );
}

const roleTone: Record<string, string> = {
  bas: 'text-svag border-linje',
  forare: 'text-text border-dampad/50',
  kvallslista: 'text-text border-dampad/50',
  sasongslista: 'text-text border-dampad/50',
  moderator: 'text-varning border-varning/40',
  administrator: 'text-natrium border-natrium/50',
  superadmin: 'text-natrium border-natrium bg-natrium/10',
};
export function RoleBadge({ role }: { role: string }) {
  return <span className={cx('inline-flex h-5 items-center rounded-sm border px-1.5 text-[0.72rem] font-semibold', roleTone[role] ?? 'border-linje')}>{roleName(role)}</span>;
}
export function Roles({ roles }: { roles: string[] }) {
  // Högsta rollen först, BAS sist – samma ordning överallt.
  const sorted = [...roles].sort((a, b) => (ROLES[b as RoleKey]?.rank ?? 0) - (ROLES[a as RoleKey]?.rank ?? 0) || a.localeCompare(b));
  return <span className="flex flex-wrap gap-1">{sorted.map((r) => <RoleBadge key={r} role={r} />)}</span>;
}

const statusDot: Record<string, string> = {
  ej_verifierad: 'bg-svag',
  vantar_fysisk_verifiering: 'bg-varning',
  verifierad: 'bg-gront',
  avslagen: 'bg-brom',
  aterkallad: 'bg-brom',
};
export function VerificationStatus({ status }: { status: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <span className={cx('size-2 rounded-full', statusDot[status] ?? 'bg-svag')} aria-hidden />
      {verificationLabel(status)}
    </span>
  );
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <RSwitch.Root
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={label}
      className="relative h-6 w-11 shrink-0 rounded-full border border-linje bg-asfalt transition-colors data-[state=checked]:border-natrium data-[state=checked]:bg-natrium/25 disabled:opacity-40"
    >
      <RSwitch.Thumb className="block size-4 translate-x-[3px] rounded-full bg-dampad transition-transform duration-150 data-[state=checked]:translate-x-[23px] data-[state=checked]:bg-natrium" />
    </RSwitch.Root>
  );
}

export function Dialog({ open, onOpenChange, title, description, children }: {
  open: boolean; onOpenChange: (v: boolean) => void; title: string; description?: string; children: ReactNode;
}) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="overlay-in fixed inset-0 z-40 bg-black/60" />
        <RDialog.Content className="dialog-in fixed left-1/2 top-[12vh] z-50 max-h-[84vh] w-[min(94vw,30rem)] overflow-y-auto overscroll-contain -translate-x-1/2 rounded-lg border border-linje bg-panel p-5 shadow-2xl">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <RDialog.Title className="rubrik text-lg">{title}</RDialog.Title>
              {description ? <RDialog.Description className="mt-1 text-sm text-dampad">{description}</RDialog.Description> : <RDialog.Description className="sr-only">{title}</RDialog.Description>}
            </div>
            <RDialog.Close className="rounded-md p-1 text-dampad hover:bg-upphojd hover:text-text" aria-label="Stäng"><X size={18} /></RDialog.Close>
          </div>
          {children}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="rubrik text-[1.6rem] leading-tight">{title}</h1>
        {description ? <p className="mt-1 max-w-[65ch] text-dampad">{description}</p> : null}
      </div>
      {actions ? <div className="flex gap-2">{actions}</div> : null}
    </header>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="tona-in rounded-lg border border-dashed border-linje px-5 py-10 text-center text-dampad">{children}</div>;
}
