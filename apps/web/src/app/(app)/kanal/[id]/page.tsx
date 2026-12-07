'use client';
import { use, useState } from 'react';
import { Hash, Lock, Search } from 'lucide-react';
import { useChannels } from '@/components/ChannelList';
import { Button, Empty } from '@/components/ui';
import { ChatState } from '@/components/chat/ChatState';
import { RoomView } from '@/components/chat/RoomView';
import { useRoom } from '@/lib/chat/context';
import { AnnouncementPanel } from '@/components/lists/Announcements';

export default function ChannelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, isLoading } = useChannels();
  const channel = data?.categories.flatMap((c) => c.channels).find((c) => c.id === id);
  const room = useRoom(channel?.matrixRoomId);
  const [search, setSearch] = useState(false);

  if (isLoading) return <p className="p-6 text-dampad">Laddar …</p>;
  if (!channel) return <div className="p-6"><Empty>Kanalen finns inte, eller så har du inte tillgång till den.</Empty></div>;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-linje px-5">
        <Hash size={19} className="text-dampad" aria-hidden />
        <h1 className="rubrik truncate">{channel.name}</h1>
        {channel.description ? <p className="ml-3 hidden truncate border-l border-linje pl-3 text-sm text-dampad sm:block">{channel.description}</p> : null}
        {!channel.canWrite ? <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-sm text-dampad"><Lock size={14} /> Endast läsning</span> : null}
        <Button size="sm" variant="spok" className={channel.canWrite ? 'ml-auto' : ''} onClick={() => setSearch((v) => !v)} aria-pressed={search}><Search size={15} />Sök</Button>
      </header>
      {channel.infoList ? <AnnouncementPanel list={channel.infoList} /> : null}
      <ChatState waitingForRoom={!room} roomLabel="kanalen">
        {room ? (
          <RoomView
            room={room} channelId={channel.id} canWrite={channel.canWrite} canModerate={channel.canModerate} searchOpen={search} onSearchClose={() => setSearch(false)}
            emptyText="Inga meddelanden här än. Meddelanden från före du fick tillgång till kanalen visas inte."
          />
        ) : null}
      </ChatState>
    </div>
  );
}
