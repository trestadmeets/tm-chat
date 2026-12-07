'use client';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { TestAccountSwitcher } from '@/components/dev/TestAccounts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import type { Permission, SessionInfo } from '@tm/shared';
import { fetchSession } from './api';

const Ctx = createContext<SessionInfo | null>(null);

export const SESSION_KEY = ['session'] as const;

export function useSessionQuery() {
  return useQuery({ queryKey: SESSION_KEY, queryFn: fetchSession, staleTime: 60_000 });
}

/** Kräver inloggning. Visar inget innehåll förrän sessionen är bekräftad av servern. */
export function RequireSession({ children }: { children: ReactNode }) {
  const { data, isFetching, isError } = useSessionQuery();
  const router = useRouter();
  useEffect(() => {
    if (!isFetching && !isError && !data) router.replace('/logga-in');
  }, [data, isFetching, isError, router]);
  if (isError) return <Centered>Kunde inte nå servern. Kontrollera anslutningen och ladda om sidan.</Centered>;
  if (!data) return <Centered>Laddar …</Centered>;
  return (
    <Ctx.Provider value={data}>
      <LiveEvents userId={data.user.id} />
      {children}
      <TestAccountSwitcher current={data.user.username} />
    </Ctx.Provider>
  );
}

export function useSession(): SessionInfo {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession utanför RequireSession');
  return s;
}

export function useCan() {
  const s = useSession();
  return (p: Permission) => s.permissions.includes(p);
}

/** Konton som måste byta lösenord eller aktivera MFA skickas till säkerhetsinställningarna. */
export function useAccountGate(): 'losenord' | 'mfa' | null {
  const s = useSession();
  if (s.user.mustChangePassword) return 'losenord';
  if (s.mfa.requiredForRole && !s.mfa.verifiedThisSession) return 'mfa';
  return null;
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="grid min-h-dvh place-items-center p-6 text-dampad">{children}</div>;
}

/**
 * Lyssnar på serverhändelser. När en administratör ändrar behörigheter
 * hämtas sessionen och kanalerna om direkt; vid utloggning skickas man till inloggningen.
 */
function LiveEvents({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const router = useRouter();
  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const url = process.env.NEXT_PUBLIC_WS_URL ?? `${location.origin.replace(/^http/, 'ws')}/api/ws`;
    const connect = () => {
      ws = new WebSocket(url);
      ws.onmessage = (m) => {
        const ev = JSON.parse(String(m.data)) as { type: string; id?: string };
        if (ev.type === 'permissions.changed') {
          void qc.invalidateQueries();
        } else if (ev.type === 'competition.changed' && ev.id) {
          // Live: potten, platser och betalningar uppdateras hos alla som har tävlingen öppen.
          void qc.invalidateQueries({ queryKey: ['tavlingar'] });
          void qc.invalidateQueries({ queryKey: ['tavling', ev.id] });
          void qc.invalidateQueries({ queryKey: ['tavling-deltagare', ev.id] });
          void qc.invalidateQueries({ queryKey: ['tavling-tabell', ev.id] });
          void qc.invalidateQueries({ queryKey: ['tavling-ar'] });
        } else if (ev.type === 'race.changed') {
          // En plats har släppts: hämtas om med mina egna behörigheter.
          void qc.invalidateQueries({ queryKey: ['race'] });
        } else if (ev.type === 'list.changed' && 'list' in ev) {
          // En lista har ändrats: den hämtas om med mina egna behörigheter.
          void qc.invalidateQueries({ queryKey: ['listor', (ev as { list: string }).list] });
        } else if (ev.type === 'poll.changed' && ev.id) {
          // Någon har röstat: antalet och (för den som röstat) resultatet uppdateras.
          void qc.invalidateQueries({ queryKey: ['omrostning', ev.id] });
          void qc.invalidateQueries({ queryKey: ['omrostning-roster', ev.id] });
        } else if (ev.type === 'session.revoked' || ev.type === 'account.disabled') {
          qc.setQueryData(SESSION_KEY, null);
          router.replace('/logga-in');
        }
      };
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 5000); };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); ws?.close(); };
  }, [userId, qc, router]);
  return null;
}
