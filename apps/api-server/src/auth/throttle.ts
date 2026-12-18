import type { Redis } from "ioredis";

/**
 * Failed-login counter keyed by IP + account (GAME_SPEC 3.1: 5 failures / 15 minutes → temporary lock).
 */
export interface LoginThrottle {
  /** Seconds until the key unlocks, or 0 when not locked. */
  lockedFor(key: string): Promise<number>;
  recordFailure(key: string): Promise<void>;
  reset(key: string): Promise<void>;
}

export interface ThrottleOptions {
  maxFailures: number;
  windowSeconds: number;
}

export class MemoryLoginThrottle implements LoginThrottle {
  private failures = new Map<string, number[]>();
  constructor(
    private readonly opts: ThrottleOptions,
    private readonly now: () => number = Date.now,
  ) {}

  private recent(key: string): number[] {
    const cutoff = this.now() - this.opts.windowSeconds * 1000;
    const list = (this.failures.get(key) ?? []).filter((t) => t > cutoff);
    this.failures.set(key, list);
    return list;
  }

  async lockedFor(key: string): Promise<number> {
    const list = this.recent(key);
    if (list.length < this.opts.maxFailures) return 0;
    const oldest = list[list.length - this.opts.maxFailures]!;
    return Math.max(1, Math.ceil((oldest + this.opts.windowSeconds * 1000 - this.now()) / 1000));
  }

  async recordFailure(key: string): Promise<void> {
    this.recent(key).push(this.now());
  }

  async reset(key: string): Promise<void> {
    this.failures.delete(key);
  }
}

/** Fixed window counter in Redis, shared by every api-server process. */
export class RedisLoginThrottle implements LoginThrottle {
  constructor(
    private readonly redis: Redis,
    private readonly opts: ThrottleOptions,
  ) {}

  private k(key: string) {
    return `mk7:loginfail:${key}`;
  }

  async lockedFor(key: string): Promise<number> {
    const [count, ttl] = await Promise.all([this.redis.get(this.k(key)), this.redis.ttl(this.k(key))]);
    return Number(count ?? 0) >= this.opts.maxFailures ? Math.max(1, ttl) : 0;
  }

  async recordFailure(key: string): Promise<void> {
    const k = this.k(key);
    const count = await this.redis.incr(k);
    if (count === 1) await this.redis.expire(k, this.opts.windowSeconds);
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(this.k(key));
  }
}
