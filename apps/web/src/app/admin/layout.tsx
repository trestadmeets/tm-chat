'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { ArrowLeft, Gauge, Users, BadgeCheck, MailPlus, ScrollText, Trophy, Flag, Hash } from 'lucide-react';
import type { Permission } from '@tm/shared';
import { RequireSession, useCan, useSession } from '@/lib/session';
import { ContentGuard } from '@/components/ContentGuard';
import { Gate } from '@/components/Gate';
import { cx, Empty } from '@/components/ui';

const NAV: { href: string; label: string; icon: ReactNode; perm: Permission }[] = [
  { href: '/admin', label: 'Översikt', icon: <Gauge size={18} />, perm: 'admin.panel.access' },
  { href: '/admin/anvandare', label: 'Användare', icon: <Users size={18} />, perm: 'user.view' },
  { href: '/admin/verifieringar', label: 'Verifieringar', icon: <BadgeCheck size={18} />, perm: 'verification.manage' },
  { href: '/admin/inbjudningar', label: 'Inbjudningar', icon: <MailPlus size={18} />, perm: 'invitation.manage' },
  { href: '/admin/racehub', label: 'Race hub', icon: <Flag size={18} />, perm: 'race.manage' },
  { href: '/admin/tavlingar', label: 'Tävlingar', icon: <Trophy size={18} />, perm: 'competition.payments' },
  { href: '/admin/kanaler', label: 'Kanaler och wipe', icon: <Hash size={18} />, perm: 'channel.wipe' },
  { href: '/admin/logg', label: 'Revisionslogg', icon: <ScrollText size={18} />, perm: 'audit.view' },
];

function AdminShell({ children }: { children: ReactNode }) {
  const can = useCan();
  const path = usePathname();
  if (!can('admin.panel.access')) {
    return <div className="mx-auto max-w-[30rem] p-10"><Empty>Du har inte tillgång till adminpanelen. <Link href="/" className="text-natrium underline">Tillbaka till chatten</Link></Empty></div>;
  }
  const items = NAV.filter((n) => can(n.perm));
  const active = (href: string) => (href === '/admin' ? path === '/admin' : path.startsWith(href));
  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <aside className="shrink-0 border-b border-linje bg-panel md:sticky md:top-0 md:h-dvh md:w-[232px] md:border-b-0 md:border-r">
        <div className="flex h-14 items-center gap-2.5 px-4">
          <img src="/mark.png" alt="" className="size-7 rounded-md bg-black p-0.5" />
          <span className="rubrik">Adminpanel</span>
        </div>
        <nav aria-label="Adminmeny" className="flex gap-1 overflow-x-auto px-3 pb-3 md:flex-col md:pb-0">
          {items.map((n) => (
            <Link key={n.href} href={n.href} aria-current={active(n.href) ? 'page' : undefined}
              className={cx('flex h-9 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-[0.95rem]', active(n.href) ? 'aktiv-kanal ml-2 md:ml-2' : 'text-dampad hover:bg-upphojd/60 hover:text-text')}>
              {n.icon}{n.label}
            </Link>
          ))}
          <Link href="/" className="flex h-9 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-[0.95rem] text-dampad hover:bg-upphojd/60 hover:text-text md:mt-6">
            <ArrowLeft size={18} />Till chatten
          </Link>
        </nav>
      </aside>
      <main className="min-w-0 flex-1 px-5 py-8 md:px-10">{children}</main>
    </div>
  );
}

function Guarded({ children }: { children: ReactNode }) {
  const s = useSession();
  return <ContentGuard alias={s.user.displayName}>{children}</ContentGuard>;
}

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <RequireSession><Gate><Guarded><AdminShell>{children}</AdminShell></Guarded></Gate></RequireSession>;
}
