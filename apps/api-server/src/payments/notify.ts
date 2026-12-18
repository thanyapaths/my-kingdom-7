import type { Redis } from "ioredis";
import { WALLET_CHANNEL, type WalletEvent } from "@mk7/shared";

/**
 * Tells the game servers that a character's wallet changed outside the game (a paid top-up), so the player gets
 * "ยอดเข้าแล้ว" over the WebSocket (GAME_SPEC 3.6 step 5). Best effort: the balance itself is already committed.
 */
export interface WalletNotifier {
  publish(ev: WalletEvent): Promise<void>;
}

export class RedisWalletNotifier implements WalletNotifier {
  constructor(private readonly redis: Redis) {}
  async publish(ev: WalletEvent): Promise<void> {
    await this.redis.publish(WALLET_CHANNEL, JSON.stringify(ev));
  }
}

export class MemoryWalletNotifier implements WalletNotifier {
  readonly events: WalletEvent[] = [];
  publish(ev: WalletEvent): Promise<void> {
    this.events.push(ev);
    return Promise.resolve();
  }
}
