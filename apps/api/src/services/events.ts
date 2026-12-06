import type { Redis } from 'ioredis';

/** Realtidshändelser till en användares öppna anslutningar (via Redis pub/sub → WebSocket). */
export type UserEvent =
  | { type: 'permissions.changed' }
  | { type: 'session.revoked' }
  | { type: 'account.disabled' };

export class EventBus {
  constructor(private pub: Redis) {}
  async toUser(userId: string, event: UserEvent) {
    await this.pub.publish(`user:${userId}`, JSON.stringify(event));
  }
}
