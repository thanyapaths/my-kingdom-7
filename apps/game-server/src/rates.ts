import { watch, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { Redis } from "ioredis";
import { z } from "zod";
import {
  isEventActive,
  RateEventsFile,
  RatesFile,
  resolveMultiplier,
  type RateContext,
  type RateEvent,
  type RateKey,
} from "@mk7/shared";

const CHANNEL = "mk7:rates";
const Broadcast = z.object({ origin: z.string(), rates: RatesFile, events: RateEventsFile });

export interface RatesServiceOptions {
  ratesPath: string;
  eventsPath: string;
  timezone: string;
  initial: { rates: RatesFile; events: RateEvent[] };
  /** Optional Redis connections (a subscriber connection cannot publish, so two are needed). */
  redis?: { pub: Redis; sub: Redis };
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * GAME_SPEC 3.9 — rate multipliers and rate events that change without a restart.
 * Edits to rates.json / rate_events.json are picked up by fs.watch, validated with Zod (a bad file is logged and
 * ignored, the old values stay), applied locally and broadcast over Redis pub/sub so every process switches together.
 * TODO(phase 10): the admin page will publish events to the same channel.
 */
export class RatesService {
  rates: RatesFile;
  events: RateEvent[];
  private watcher?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private readonly origin = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  private readonly fmt: Intl.DateTimeFormat;
  /** Bumped on every applied change (tests and metrics). */
  version = 0;

  constructor(private readonly o: RatesServiceOptions) {
    this.rates = o.initial.rates;
    this.events = o.initial.events;
    this.fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: o.timezone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  }

  async start() {
    const dir = dirname(this.o.ratesPath);
    const names = new Set([basename(this.o.ratesPath), basename(this.o.eventsPath)]);
    this.watcher = watch(dir, (_event, file) => {
      if (file && !names.has(String(file))) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.reload(), 150); // editors write files in several steps
    });
    if (this.o.redis) {
      await this.o.redis.sub.subscribe(CHANNEL);
      this.o.redis.sub.on("message", (channel, raw) => {
        if (channel !== CHANNEL) return;
        try {
          const msg = Broadcast.parse(JSON.parse(raw));
          if (msg.origin !== this.origin) this.apply(msg.rates, msg.events, "redis");
        } catch (err) {
          this.o.log?.("bad rates broadcast", { err: String(err) });
        }
      });
    }
  }

  async reload(): Promise<boolean> {
    try {
      const [r, e] = await Promise.all([
        readFile(this.o.ratesPath, "utf8"),
        readFile(this.o.eventsPath, "utf8"),
      ]);
      const rates = RatesFile.parse(JSON.parse(r));
      const events = RateEventsFile.parse(JSON.parse(e));
      this.apply(rates, events, "file");
      await this.o.redis?.pub.publish(CHANNEL, JSON.stringify({ origin: this.origin, rates, events }));
      return true;
    } catch (err) {
      this.o.log?.("rates reload rejected; keeping previous values", { err: String(err).slice(0, 300) });
      return false;
    }
  }

  private apply(rates: RatesFile, events: RateEvent[], source: string) {
    this.rates = rates;
    this.events = events;
    this.version++;
    this.o.log?.("rates updated", { source, events: events.map((e) => e.id) });
  }

  private ctx(zoneId: string, level: number, now: Date): RateContext {
    const [h, m] = this.fmt.format(now).split(":").map(Number);
    return { now, zoneId, level, localMinutesOfDay: h! * 60 + m! };
  }

  /** `personalBuff` (an EXP elixir / Insight Pill) is inside the cap, so pill × event never passes rates.json caps. */
  multiplier(key: RateKey, zoneId: string, level: number, now = new Date(), personalBuff = 1): number {
    return resolveMultiplier(key, this.rates, this.events, this.ctx(zoneId, level, now), personalBuff);
  }

  /** Events active right now for this zone and level (shown in the client HUD). */
  activeEvents(zoneId: string, level: number, now = new Date()): RateEvent[] {
    const ctx = this.ctx(zoneId, level, now);
    return this.events.filter((e) => isEventActive(e, ctx));
  }

  stop() {
    this.watcher?.close();
    clearTimeout(this.timer);
  }
}
