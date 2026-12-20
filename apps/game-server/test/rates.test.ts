import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { gameData } from "@mk7/shared";
import { RatesService } from "../src/rates.ts";

const data = gameData();
const services: RatesService[] = [];
const conns: Redis[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
  for (const c of conns.splice(0)) c.disconnect();
});

async function setup(redis?: { pub: Redis; sub: Redis }) {
  const dir = await mkdtemp(join(tmpdir(), "mk7-rates-"));
  const ratesPath = join(dir, "rates.json");
  const eventsPath = join(dir, "rate_events.json");
  await writeFile(ratesPath, JSON.stringify(data.rates));
  await writeFile(eventsPath, "[]");
  const svc = new RatesService({
    ratesPath,
    eventsPath,
    timezone: "Asia/Bangkok",
    initial: { rates: data.rates, events: [] },
    redis,
  });
  await svc.start();
  services.push(svc);
  return { svc, ratesPath, eventsPath };
}

const event = {
  id: "double_exp",
  name: { th: "EXP x2", en: "Double EXP" },
  start: "2020-01-01T00:00:00Z",
  end: "2099-01-01T00:00:00Z",
  multipliers: { exp: 2, drop: 1.5 },
};

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe("rate multipliers reload without a restart (GAME_SPEC 3.9)", () => {
  it("picks up a new event from rate_events.json", async () => {
    const { svc, eventsPath } = await setup();
    expect(svc.multiplier("exp", "changan_outskirts", 5)).toBe(1);
    await writeFile(eventsPath, JSON.stringify([event]));
    await until(() => svc.version > 0);
    expect(svc.multiplier("exp", "changan_outskirts", 5)).toBe(2);
    expect(svc.multiplier("drop", "changan_outskirts", 5)).toBe(1.5);
    expect(svc.activeEvents("changan_outskirts", 5).map((e) => e.id)).toEqual(["double_exp"]);
  });

  it("an Insight Pill stacks with events but stays inside the EXP cap", async () => {
    const { svc, eventsPath } = await setup();
    expect(svc.multiplier("exp", "changan_outskirts", 5, new Date(), 10)).toBe(10);
    await writeFile(eventsPath, JSON.stringify([{ ...event, multipliers: { exp: 3 } }]));
    await until(() => svc.version > 0);
    expect(svc.multiplier("exp", "changan_outskirts", 5, new Date(), 5)).toBe(15);
    // ×3 event × ×10 pill = ×30, clamped to rates.json caps.exp (20).
    expect(svc.multiplier("exp", "changan_outskirts", 5, new Date(), 10)).toBe(20);
  });

  it("keeps the old values when the edited file is invalid", async () => {
    const { svc, eventsPath } = await setup();
    await writeFile(eventsPath, JSON.stringify([event]));
    await until(() => svc.version === 1);
    await writeFile(eventsPath, '[{"id": "broken", "multipliers": {"exp": -5}}]');
    expect(await svc.reload()).toBe(false);
    expect(svc.multiplier("exp", "changan_outskirts", 5)).toBe(2);
  });

  it("caps multipliers at rates.json caps", async () => {
    const { svc, eventsPath } = await setup();
    await writeFile(eventsPath, JSON.stringify([{ ...event, multipliers: { exp: 500 } }]));
    await until(() => svc.version > 0);
    expect(svc.multiplier("exp", "changan_outskirts", 5)).toBe(data.rates.caps.exp);
  });

  it.skipIf(!process.env.REDIS_URL)("broadcasts a reload to other processes over Redis pub/sub", async () => {
    const url = process.env.REDIS_URL!;
    const mk = () => {
      const c = new Redis(url);
      conns.push(c);
      return c;
    };
    const a = await setup({ pub: mk(), sub: mk() });
    const b = await setup({ pub: mk(), sub: mk() });
    b.svc.stop(); // b only listens to Redis, not to the file
    await writeFile(a.eventsPath, JSON.stringify([event]));
    await until(() => b.svc.version > 0);
    expect(b.svc.multiplier("exp", "changan_outskirts", 5)).toBe(2);
  });
});
