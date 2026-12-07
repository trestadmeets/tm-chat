'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Menu } from 'lucide-react';
import { RequireSession, useAccountGate, useSession } from '@/lib/session';
import { ChatProvider } from '@/lib/chat/context';
import { IncomingVerification } from '@/components/chat/DeviceVerification';
import { Gate } from '@/components/Gate';
import { AwaitingVerification } from '@/components/AwaitingVerification';
import { Rail } from '@/components/Rail';
import { ChannelList } from '@/components/ChannelList';
import { cx } from '@/components/ui';
import { InstallGuideAfterLogin } from '@/components/InstallGuide';
import { ContentGuard } from '@/components/ContentGuard';
import { resyncPush } from '@/lib/pwa';

/** Kopplar appen till service workern: notiser knyts till inloggningen, och ett tryck på en notis öppnar rätt sida. */
function PwaBridge() {
  const router = useRouter();
  useEffect(() => {
    void resyncPush();
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; url?: unknown };
      if (d?.type === 'oppna' && typeof d.url === 'string' && d.url.startsWith('/') && !d.url.startsWith('//')) router.push(d.url);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [router]);
  return <InstallGuideAfterLogin />;
}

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

/** Chatten startar först när kontot är klart (lösenord bytt och tvåstegsverifiering aktiverad om det krävs). */
function Chat({ children }: { children: ReactNode }) {
  const s = useSession();
  const gate = useAccountGate();
  if (gate) return <>{children}</>;
  return (
    <ChatProvider userId={s.user.id}>
      <IncomingVerification />
      {children}
    </ChatProvider>
  );
}

/**
 * Den som inte är fysiskt verifierad ser bara väntevyn (och, om det krävs, sidan där man byter
 * sitt tillfälliga lösenord). Servern stoppar ändå allt annat; detta är bara vad som visas.
 */
function Verified({ children }: { children: ReactNode }) {
  const s = useSession();
  const gate = useAccountGate();
  if (s.verification === 'verifierad') return <ContentGuard alias={s.user.displayName}><Chat><Shell>{children}</Shell><PwaBridge /></Chat></ContentGuard>;
  if (gate) return <main className="min-h-dvh bg-asfalt">{children}</main>;
  return <AwaitingVerification />;
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <RequireSession>
      <Gate><Verified>{children}</Verified></Gate>
    </RequireSession>
  );
}
