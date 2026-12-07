'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { cx } from '@/components/ui';

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const tab = (href: string, label: string) => (
    <Link href={href} aria-current={path === href ? 'page' : undefined}
      className={cx('border-b-2 px-1 pb-2.5 text-[0.95rem]', path === href ? 'border-natrium text-text' : 'border-transparent text-dampad hover:text-text')}>
      {label}
    </Link>
  );
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[44rem] px-6 py-10">
        <h1 className="rubrik mb-6 text-[1.6rem]">Inställningar</h1>
        <nav className="mb-8 flex gap-6 border-b border-linje">{tab('/installningar', 'Profil')}{tab('/installningar/notiser', 'Notiser')}{tab('/installningar/sakerhet', 'Säkerhet')}</nav>
        {children}
      </div>
    </div>
  );
}
