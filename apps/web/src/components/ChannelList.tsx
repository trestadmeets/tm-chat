'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Hash, Lock, LogOut } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { SESSION_KEY, useAccountGate, useSession } from '@/lib/session';
import { Avatar, cx } from './ui';
import { useChatManager, useUnread } from '@/lib/chat/context';
import { ConversationList } from './chat/Conversations';

export interface Channel { id: string; name: string; description: string | null; canRead: boolean; canWrite: boolean; canModerate: boolean; isLocked: boolean; matrixRoomId: string | null; infoList: 'forare' | 'kvall' | 'sasong' | null; competitionId: string | null; closed: boolean }
export interface Category { id: number; name: string; channels: Channel[] }

export function useChannels(enabled = true) {
  return useQuery({ queryKey: ['channels'], queryFn: () => api<{ categories: Category[] }>('/channels'), enabled });
}

export function ChannelList({ onNavigate }: { onNavigate?: () => void }) {
  const gate = useAccountGate();
  const { data, isLoading, error } = useChannels(!gate);
  const path = usePathname();
  const s = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const chat = useChatManager();

  async function logout() {
    // Chatten först: enheten tas bort på servern och alla nycklar raderas från webbläsaren.
    await chat?.logout().catch(() => {});
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    qc.setQueryData(SESSION_KEY, null);
    qc.clear();
    router.replace('/logga-in');
  }

  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex h-14 items-center border-b border-linje px-4">
        <span className="rubrik">Trestad Meets</span>
      </div>
      <nav aria-label="Kanaler" className="flex-1 overflow-y-auto px-3 py-3">
        {gate ? <p className="px-2 text-sm text-dampad">Kanalerna visas när du har slutfört säkerhetsinställningarna.</p> : null}
        {isLoading && !gate ? <p className="px-2 text-sm text-svag">Laddar kanaler …</p> : null}
        {error ? <p className="px-2 text-sm text-brom">Kunde inte hämta kanalerna.</p> : null}
        {data?.categories.map((cat) => (
          <section key={cat.id} className="mb-5">
            <h2 className="mb-1 px-2 text-[0.78rem] font-semibold text-svag">{cat.name}</h2>
            <ul className="grid gap-px">
              {cat.channels.map((ch) => {
                const active = path === `/kanal/${ch.id}`;
                return (
                  <li key={ch.id}>
                    <Link
                      href={`/kanal/${ch.id}`}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cx('flex h-8 items-center gap-2 rounded-md px-2 text-[0.95rem] transition-[background,color,transform] duration-150', active ? 'aktiv-kanal' : 'text-dampad hover:translate-x-0.5 hover:bg-upphojd/60 hover:text-text')}
                    >
                      <Hash size={16} className="shrink-0 opacity-70" aria-hidden />
                      <span className="truncate">{ch.name}</span>
                      <UnreadBadge roomId={ch.matrixRoomId} active={active} />
                      {!ch.canWrite ? <Lock size={13} className="ml-auto shrink-0 opacity-60" aria-label="Endast läsning" /> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {!gate ? <ConversationList onNavigate={onNavigate} /> : null}
      </nav>
      <div className="flex items-center gap-2.5 border-t border-linje px-3 py-2.5">
        <Avatar name={s.user.displayName} size={32} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{s.user.displayName}</p>
          <p className="truncate text-xs text-svag">@{s.user.username}</p>
        </div>
        <button onClick={logout} className="rounded-md p-1.5 text-dampad hover:bg-upphojd hover:text-text" aria-label="Logga ut" title="Logga ut">
          <LogOut size={17} />
        </button>
      </div>
    </div>
  );
}

/** Antal olästa. Natriumfärgat när någon nämnt dig. */
function UnreadBadge({ roomId, active }: { roomId: string | null; active: boolean }) {
  const { count, highlight } = useUnread(roomId);
  if (active || count === 0) return null;
  return (
    <span key={count > 99 ? 100 : count}
      className={cx('poppa ml-auto min-w-5 rounded-full px-1.5 text-center text-xs font-semibold leading-5', highlight ? 'bg-natrium text-natrium-text' : 'bg-upphojd text-text')}
      aria-label={`${count} olästa${highlight ? ', du har nämnts' : ''}`}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
