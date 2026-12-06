'use client';
import type { ReactNode } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useChatStatus, useServiceAccountAlarm } from '@/lib/chat/context';
import { EncryptionSetup } from './EncryptionSetup';

/** Visar rätt sak medan chatten startar, saknas eller behöver verifiering – annars innehållet. */
export function ChatState({ children, waitingForRoom, roomLabel }: { children: ReactNode; waitingForRoom: boolean; roomLabel: string }) {
  const status = useChatStatus();
  const alarm = useServiceAccountAlarm();
  const center = (text: string, tone = 'text-dampad') => <div className="grid flex-1 place-items-center p-6"><p className={`max-w-[32rem] text-center ${tone}`}>{text}</p></div>;
  if (status.kind === 'startar') return center('Startar den krypterade chatten …');
  if (status.kind === 'avstangd') return center('Chatten är inte i gång på servern just nu.');
  if (status.kind === 'fel') return center(status.message, 'text-brom');
  if (status.encryption !== 'klar') return <div className="flex-1 overflow-y-auto"><EncryptionSetup /></div>;
  if (alarm) {
    return (
      <div className="grid flex-1 place-items-center p-6">
        <div role="alert" className="max-w-[34rem] rounded-lg border border-brom/50 bg-brom/10 p-5">
          <p className="flex items-center gap-2 font-semibold text-brom"><ShieldAlert size={18} />Chatten är stoppad av säkerhetsskäl</p>
          <p className="mt-2">Trestads tjänstekonto har fått en krypteringsenhet. Det ska aldrig hända och kan betyda att någon med tillgång till servern försöker läsa meddelanden. Inga meddelanden skickas från den här enheten. Kontakta en administratör.</p>
        </div>
      </div>
    );
  }
  if (waitingForRoom) return center(`Hämtar ${roomLabel} …`);
  return <>{children}</>;
}
