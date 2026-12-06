'use client';
import { useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { Menu } from 'lucide-react';
import { RequireSession } from '@/lib/session';
import { Gate } from '@/components/Gate';
import { Rail } from '@/components/Rail';
import { ChannelList } from '@/components/ChannelList';
import { cx } from '@/components/ui';

function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  // På mobil är startsidan själva kanallistan; övriga sidor visar innehåll med en menyknapp.
  const isHome = path === '/';
  return (
    <div className="flex h-dvh overflow-hidden">
      <div className={cx('fixed inset-0 z-30 bg-black/60 md:hidden', open ? 'block' : 'hidden')} onClick={() => setOpen(false)} aria-hidden />
      <div className={cx(
        'z-40 h-full shrink-0 md:static md:flex',
        isHome ? 'flex w-full md:w-auto' : open ? 'fixed inset-y-0 left-0 flex w-[88vw] max-w-[340px]' : 'hidden',
      )}>
        <Rail />
        <div className="w-full md:w-[248px]"><ChannelList onNavigate={() => setOpen(false)} /></div>
      </div>
      <main className={cx('min-w-0 flex-1 flex-col bg-asfalt', isHome ? 'hidden md:flex' : 'flex')}>
        <button onClick={() => setOpen(true)} className="m-2 mb-0 self-start rounded-md p-2 text-dampad hover:bg-upphojd md:hidden" aria-label="Öppna menyn">
          <Menu size={20} />
        </button>
        {children}
      </main>
    </div>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <RequireSession>
      <Gate><Shell>{children}</Shell></Gate>
    </RequireSession>
  );
}
