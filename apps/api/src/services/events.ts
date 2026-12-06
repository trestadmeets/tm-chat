import type { Redis } from 'ioredis';

/** Realtidshändelser till en användares öppna anslutningar (via Redis pub/sub → WebSocket). */
export type UserEvent =
  | { type: 'permissions.changed' }
  | { type: 'session.revoked' }
  | { type: 'account.disabled' };

type Listener = (userId: string, event: UserEvent) => void;

export class EventBus {
  private listeners: Listener[] = [];
  constructor(private pub: Redis) {}

  /** Lyssnare i samma process, t.ex. synken av rumsmedlemskap i Matrix. */
  onUserEvent(fn: Listener) {
    this.listeners.push(fn);
  }

  /**
   * Till alla inloggade: något i en tävling har ändrats. Innehåller bara id – klienten hämtar
   * det nya läget själv, med sina egna behörigheter.
   */
  async competitionChanged(competitionId: string) {
    await this.pub.publish('broadcast', JSON.stringify({ type: 'competition.changed', id: competitionId }));
  }

  async toUser(userId: string, event: UserEvent) {
    for (const fn of this.listeners) fn(userId, event);
    await this.pub.publish(`user:${userId}`, JSON.stringify(event));
  }
}
