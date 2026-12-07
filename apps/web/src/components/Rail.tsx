'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ClipboardList, MessagesSquare, ShieldCheck, Settings, Trophy } from 'lucide-react';
import { useCan, useSession } from '@/lib/session';
import { Avatar, cx } from './ui';

/** Smal ikonlist längst till vänster: chatt, adminpanel och inställningar. */
export function Rail() {
  const path = usePathname();
  const can = useCan();
  const s = useSession();
  const item = (href: string, label: string, icon: React.ReactNode, active: boolean) => (
    <Link
      href={href}
      aria-label={label}
      title={label}
      aria-current={active ? 'page' : undefined}
      className={cx('grid size-11 place-items-center rounded-lg transition-colors', active ? 'bg-upphojd text-natrium' : 'text-dampad hover:bg-upphojd hover:text-text')}
    >
      {icon}
    </Link>
  );
  return (
    <nav aria-label="Huvudmeny" className="flex w-[68px] shrink-0 flex-col items-center gap-2 border-r border-linje bg-asfalt py-3">
      <img src="/icon.svg" alt="Trestad Meets" className="mb-2 size-10" />
      {item('/', 'Chatt', <MessagesSquare size={21} />, path === '/' || path.startsWith('/kanal'))}
      {can('competition.view') ? item('/tavlingar', 'Tävlingar', <Trophy size={21} />, path.startsWith('/tavlingar')) : null}
      {can('evening.view') || can('season.view') || can('driver.registry.view') || can('driver.self.view')
        ? item('/listor', 'Listor', <ClipboardList size={21} />, path.startsWith('/listor')) : null}
      {can('admin.panel.access') ? item('/admin', 'Adminpanel', <ShieldCheck size={21} />, path.startsWith('/admin')) : null}
      <div className="mt-auto flex flex-col items-center gap-2">
        {item('/installningar', 'Inställningar', <Settings size={21} />, path.startsWith('/installningar'))}
        <Link href="/installningar" aria-label="Din profil" title={s.user.displayName}><Avatar name={s.user.displayName} size={34} /></Link>
      </div>
    </nav>
  );
}
