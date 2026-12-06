'use client';
import { createContext, useContext, useEffect, useMemo, useReducer, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ClientEvent, MatrixEventEvent, RoomEvent, RoomMemberEvent, NotificationCountType, type MatrixClient, type MatrixEvent, type Room } from 'matrix-js-sdk';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api';
import { api } from '@/lib/api';
import { ChatManager, type ChatStatus } from './manager';

const Ctx = createContext<ChatManager | null>(null);

/** Startar chatten för den inloggade användaren. Stängs när användaren byts eller loggar ut. */
export function ChatProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const [manager, setManager] = useState<ChatManager | null>(null);
  useEffect(() => {
    const m = new ChatManager(userId);
    setManager(m);
    void m.start();
    return () => m.stop();
  }, [userId]);
  return <Ctx.Provider value={manager}>{children}</Ctx.Provider>;
}

export function useChatManager() {
  return useContext(Ctx);
}

const starting: ChatStatus = { kind: 'startar' };
export function useChatStatus(): ChatStatus {
  const m = useChatManager();
  return useSyncExternalStore(
    (fn) => m?.subscribe(fn) ?? (() => {}),
    () => m?.status ?? starting,
    () => starting,
  );
}

/** Klienten när chatten är startad, annars null. */
export function useChatClient(): MatrixClient | null {
  const m = useChatManager();
  const status = useChatStatus();
  return status.kind === 'klar' ? m?.client ?? null : null;
}

const askedFor = new Set<string>();

export interface Member { matrixUserId: string; displayName: string; username: string; active: boolean }

/** Namn kommer från Trestad, inte från Matrix. */
export function useMembers() {
  const q = useQuery({
    queryKey: ['chatt', 'medlemmar'],
    queryFn: () => api<{ botUserId: string; members: Member[] }>('/matrix/members'),
    staleTime: 60_000,
  });
  return useMemo(() => {
    const byId = new Map((q.data?.members ?? []).map((m) => [m.matrixUserId, m]));
    // En ny deltagare som inte fanns när listan hämtades: hämta om listan en gång per okänt id.
    const missing = (mxid: string) => {
      if (askedFor.has(mxid)) return;
      askedFor.add(mxid);
      void q.refetch();
    };
    return {
      botUserId: q.data?.botUserId ?? null,
      name: (mxid: string) => {
        const m = byId.get(mxid);
        if (!m && q.data) queueMicrotask(() => missing(mxid));
        return m?.displayName ?? 'Okänd användare';
      },
      get: (mxid: string) => byId.get(mxid),
      refetch: q.refetch,
    };
  }, [q]);
}

/** Rummet, när klienten har det. Uppdateras när rummet dyker upp eller ändras. */
export function useRoom(roomId: string | null | undefined): Room | null {
  const client = useChatClient();
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!client) return;
    const on = () => bump();
    client.on(ClientEvent.Room, on);
    client.on(RoomEvent.MyMembership, on);
    return () => { client.off(ClientEvent.Room, on); client.off(RoomEvent.MyMembership, on); };
  }, [client]);
  return client && roomId ? client.getRoom(roomId) : null;
}

/** Räknare som ökar när något i rummets tidslinje ändras (nya, dekrypterade, redigerade eller borttagna meddelanden). */
export function useRoomVersion(room: Room | null) {
  const client = useChatClient();
  const [v, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!room || !client) return;
    const on = () => bump();
    const onDecrypted = (ev: MatrixEvent) => { if (ev.getRoomId() === room.roomId) bump(); };
    const roomEvents = [RoomEvent.Timeline, RoomEvent.Redaction, RoomEvent.LocalEchoUpdated, RoomEvent.TimelineReset, RoomEvent.Receipt, RoomEvent.UnreadNotifications] as const;
    for (const e of roomEvents) room.on(e, on);
    client.on(MatrixEventEvent.Decrypted, onDecrypted);
    client.on(RoomMemberEvent.Typing, on);
    return () => {
      for (const e of roomEvents) room.off(e, on);
      client.off(MatrixEventEvent.Decrypted, onDecrypted);
      client.off(RoomMemberEvent.Typing, on);
    };
  }, [room, client]);
  return v;
}

/** Olästa meddelanden per rum, för kanallistan. */
export function useUnread(roomId: string | null | undefined) {
  const room = useRoom(roomId);
  useRoomVersion(room);
  if (!room) return { count: 0, highlight: 0 };
  return {
    count: room.getUnreadNotificationCount(NotificationCountType.Total) ?? 0,
    highlight: room.getUnreadNotificationCount(NotificationCountType.Highlight) ?? 0,
  };
}

/**
 * Trestads tjänstekonto är medlem i rummen för att kunna styra medlemskap, men har aldrig
 * några enheter och får därför aldrig några nycklar. Dyker en enhet upp har någon med
 * tillgång till servern försökt ta sig in. Då stoppas chatten och användaren varnas.
 */
export function useServiceAccountAlarm(): boolean {
  const client = useChatClient();
  const { botUserId } = useMembers();
  const [alarm, setAlarm] = useState(false);
  useEffect(() => {
    if (!client || !botUserId) return;
    const crypto = client.getCrypto();
    if (!crypto) return;
    let live = true;
    const check = () => {
      void crypto.getUserDeviceInfo([botUserId], true).then((map) => {
        if (live) setAlarm((map.get(botUserId)?.size ?? 0) > 0);
      }).catch(() => {});
    };
    check();
    client.on(CryptoEvent.DevicesUpdated, check);
    return () => { live = false; client.off(CryptoEvent.DevicesUpdated, check); };
  }, [client, botUserId]);
  return alarm;
}

/**
 * Medlemmar i rummet vars krypteringsidentitet har bytts sedan vi senast såg den. Det händer
 * när någon börjar om utan återställningsnyckel – men kan också vara ett försök att avlyssna.
 * Användaren måste bekräfta ändringen innan något skickas till rummet igen.
 */
export function useIdentityChanges(room: Room | null): { userIds: string[]; accept: (userId: string) => Promise<void> } {
  const client = useChatClient();
  const [userIds, setUserIds] = useState<string[]>([]);
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!client || !room) return;
    const crypto = client.getCrypto();
    if (!crypto) return;
    let live = true;
    const me = client.getSafeUserId();
    const check = async () => {
      const ids = room.getJoinedMembers().map((m) => m.userId).filter((id) => id !== me);
      const changed: string[] = [];
      for (const id of ids) {
        try { if ((await crypto.getUserVerificationStatus(id)).needsUserApproval) changed.push(id); } catch { /* okänd användare */ }
      }
      if (live) setUserIds(changed);
    };
    void check();
    const onChange = () => { void check(); };
    client.on(CryptoEvent.UserTrustStatusChanged, onChange);
    client.on(CryptoEvent.KeysChanged, onChange);
    client.on(RoomMemberEvent.Membership, onChange);
    return () => {
      live = false;
      client.off(CryptoEvent.UserTrustStatusChanged, onChange);
      client.off(CryptoEvent.KeysChanged, onChange);
      client.off(RoomMemberEvent.Membership, onChange);
    };
  }, [client, room, tick]);
  return {
    userIds,
    accept: async (userId) => { await client?.getCrypto()?.pinCurrentUserIdentity(userId); bump(); },
  };
}
