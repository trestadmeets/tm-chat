'use client';
import { use } from 'react';
import { Hash, Lock, KeyRound } from 'lucide-react';
import { useChannels } from '@/components/ChannelList';
import { Empty } from '@/components/ui';

export default function ChannelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, isLoading } = useChannels();
  const channel = data?.categories.flatMap((c) => c.channels).find((c) => c.id === id);

  if (isLoading) return <p className="p-6 text-dampad">Laddar …</p>;
  if (!channel) return <div className="p-6"><Empty>Kanalen finns inte, eller så har du inte tillgång till den.</Empty></div>;

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-linje px-5">
        <Hash size={19} className="text-dampad" aria-hidden />
        <h1 className="rubrik">{channel.name}</h1>
        {channel.description ? <p className="ml-3 hidden truncate border-l border-linje pl-3 text-sm text-dampad sm:block">{channel.description}</p> : null}
        {!channel.canWrite ? <span className="ml-auto inline-flex items-center gap-1 text-sm text-dampad"><Lock size={14} /> Endast läsning</span> : null}
      </header>
      <div className="grid flex-1 place-items-center p-6">
        <div className="max-w-[30rem] text-center">
          <KeyRound size={28} className="mx-auto mb-4 text-natrium" aria-hidden />
          <h2 className="rubrik text-lg">Krypterad chatt aktiveras i nästa steg</h2>
          <p className="mt-2 text-dampad">
            Du har tillgång till kanalen. Meddelanden kommer att krypteras på din enhet innan de skickas,
            så att servern aldrig kan läsa dem. Den funktionen byggs i fas 3.
          </p>
        </div>
      </div>
    </div>
  );
}
