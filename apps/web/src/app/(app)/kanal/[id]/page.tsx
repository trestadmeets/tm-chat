'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { Hash, Lock, LockKeyhole, Search, ShieldAlert } from 'lucide-react';
import { useCan } from '@/lib/session';
import { useChannels } from '@/components/ChannelList';
import { Button, Empty } from '@/components/ui';
import { ChatState } from '@/components/chat/ChatState';
import { RoomView } from '@/components/chat/RoomView';
import { useRoom } from '@/lib/chat/context';
import { RacePanel } from '@/components/race/RacePanel';
import { PoliceAlertButton } from '@/components/race/PoliceAlert';

export default function ChannelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, isLoading } = useChannels();
  const channel = data?.categories.flatMap((c) => c.channels).find((c) => c.id === id);
  const room = useRoom(channel?.matrixRoomId);
  const [search, setSearch] = useState(false);
  const can = useCan();

  if (isLoading) return <p className="p-6 text-dampad">Laddar …</p>;
  if (!channel) return <div className="p-6"><Empty>Kanalen finns inte, eller så har du inte tillgång till den.</Empty></div>;
  // POLIS-larmet nås från infokanalerna (listorna och tävlingarna), bara för administratörer.
  const police = can('alert.police') && Boolean(channel.infoList || channel.competitionId) && !channel.closed;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-linje px-5">
        <Hash size={19} className="text-dampad" aria-hidden />
        <h1 className="rubrik truncate">{channel.name}</h1>
        {channel.description ? <p className="ml-3 hidden truncate border-l border-linje pl-3 text-sm text-dampad sm:block">{channel.description}</p> : null}
        {!channel.canWrite ? <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-sm text-dampad"><Lock size={14} /> Endast läsning</span> : null}
        {channel.closed ? <span className="inline-flex shrink-0 items-center gap-1 rounded bg-brom/20 px-1.5 py-0.5 text-xs font-semibold text-brom"><LockKeyhole size={11} aria-hidden />Stängd efter wipe</span> : null}
        {police ? <span className={channel.canWrite ? 'ml-auto' : ''}><PoliceAlertButton /></span> : null}
        <Button size="sm" variant="spok" className={channel.canWrite && !police ? 'ml-auto' : ''} onClick={() => setSearch((v) => !v)} aria-pressed={search}><Search size={15} />Sök</Button>
        {can('channel.wipe') && !channel.closed ? (
          <Link href={`/admin/kanaler?wipe=${channel.id}`} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-brom px-2.5 text-sm font-semibold text-white hover:brightness-110">
            <ShieldAlert size={14} aria-hidden />Wipe
          </Link>
        ) : null}
      </header>
      {channel.infoList ? <RacePanel scope={{ list: channel.infoList }} /> : channel.competitionId ? <RacePanel scope={{ competition: channel.competitionId }} /> : null}
      <ChatState waitingForRoom={!room} roomLabel="kanalen">
        {room ? (
          <RoomView
            room={room} channelId={channel.id} leakGuard={channel.infoList || channel.competitionId ? null : 'kanal'} canWrite={channel.canWrite} canModerate={channel.canModerate} searchOpen={search} onSearchClose={() => setSearch(false)}
            emptyText="Inga meddelanden här än. Meddelanden från före du fick tillgång till kanalen visas inte."
          />
        ) : null}
      </ChatState>
    </div>
  );
}
