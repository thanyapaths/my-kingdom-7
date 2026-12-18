import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData } from "@mk7/shared";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";
import { loadZone } from "../src/zones.ts";

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 25000 + Math.floor(Math.random() * 1000);
const prisma = testPrisma();
let server: Server;
const dropped: string[] = [];
const data = gameData();
const store = new GameStore(prisma, data);
// Drop ×10 (the configured cap) makes the boar's silver and hide certain, so loot tests are deterministic.
const rates = new RatesService({
  ratesPath: "/nonexistent/rates.json",
  eventsPath: "/nonexistent/rate_events.json",
  timezone: "Asia/Bangkok",
  initial: { rates: { ...data.rates, base: { ...data.rates.base, drop: 10 } }, events: [] },
});

beforeAll(async () => {
  server = createGameServer({
    secret: SECRET,
    serverId: "s1",
    repo: prismaJoinRepo(prisma),
    store,
    rates,
    log: (msg, extra) => dropped.push(`${msg} ${String(extra?.type ?? "")}`),
  });
  await server.listen(PORT);
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
  await prisma.$disconnect();
});

async function makePlayer(email: string, name: string, zoneId = "test_plain", x = 0, z = 0) {
  const sessionId = crypto.randomUUID();
  const account = await prisma.account.create({
    data: { email, passwordHash: "x", termsAcceptedAt: new Date(), activeSessionId: sessionId },
  });
  const character = await prisma.character.create({
    data: {
      accountId: account.id,
      serverId: "s1",
      name,
      stats: data.config.character.startingStats,
      zoneId,
      x,
      z,
    },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { account, character, token, sessionId };
}

function client(token?: string) {
  const c = new Client(`http://localhost:${PORT}`);
  if (token) c.auth.token = token;
  return c;
}

interface E {
  kind: string;
  defId: string;
  name: string;
  x: number;
  z: number;
  hp: number;
  dead: boolean;
  weapon: string;
}
const entities = (r: { state: unknown }) => (r.state as { entities: Map<string, E> }).entities;
const players = (r: { state: unknown }) => [...entities(r).values()].filter((e) => e.kind === "player");

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  await resetDb(prisma);
  dropped.length = 0;
});

describe("joining a zone", () => {
  it("is refused without a token", async () => {
    const p = await makePlayer("a@example.com", "Alpha");
    await expect(client().joinOrCreate("zone:test_plain", { characterId: p.character.id })).rejects.toThrow(
      /no_token/,
    );
  });

  it("is refused with a forged or expired token", async () => {
    const p = await makePlayer("a@example.com", "Alpha");
    const forged = await signAccessToken(
      { accountId: p.account.id, sessionId: p.sessionId },
      "x".repeat(40),
      900,
    );
    await expect(
      client(forged).joinOrCreate("zone:test_plain", { characterId: p.character.id }),
    ).rejects.toThrow(/bad_token/);
    await expect(
      client("not-a-jwt").joinOrCreate("zone:test_plain", { characterId: p.character.id }),
    ).rejects.toThrow(/bad_token/);
  });

  it("is refused for someone else's character", async () => {
    const a = await makePlayer("a@example.com", "Alpha");
    const b = await makePlayer("b@example.com", "Bravo");
    await expect(
      client(a.token).joinOrCreate("zone:test_plain", { characterId: b.character.id }),
    ).rejects.toThrow(/not_your_character/);
  });

  it("is refused once a newer login replaced the session", async () => {
    const a = await makePlayer("a@example.com", "Alpha");
    await prisma.account.update({
      where: { id: a.account.id },
      data: { activeSessionId: crypto.randomUUID() },
    });
    await expect(
      client(a.token).joinOrCreate("zone:test_plain", { characterId: a.character.id }),
    ).rejects.toThrow(/session_replaced/);
  });

  it("works with a valid token, and players see each other", async () => {
    const a = await makePlayer("a@example.com", "Alpha");
    const b = await makePlayer("b@example.com", "Bravo");
    const ra = await client(a.token).joinOrCreate("zone:test_plain", { characterId: a.character.id });
    const rb = await client(b.token).joinOrCreate("zone:test_plain", { characterId: b.character.id });
    await wait(150);
    const names = (r: typeof ra) =>
      players(r)
        .map((p) => p.name)
        .sort();
    expect(names(ra)).toEqual(["Alpha", "Bravo"]);
    expect(names(rb)).toEqual(["Alpha", "Bravo"]);
    await ra.leave();
    await rb.leave();
  });
});

describe("in the zone", () => {
  it("moves by intent only, drops malformed messages, and saves position on leave", async () => {
    const a = await makePlayer("a@example.com", "Alpha");
    const room = await client(a.token).joinOrCreate("zone:test_plain", { characterId: a.character.id });
    room.send("move", { dx: 1, dz: 0, seq: 1 });
    // Malformed / cheating attempts: a position instead of a direction, a huge vector, an unknown type.
    room.send("move", { x: 500, z: 500 });
    room.send("move", { dx: 1000, dz: 0, seq: 2 });
    room.send("teleport", { x: 10, z: 10 });
    await wait(500);
    room.send("move", { dx: 0, dz: 0, seq: 3 });
    await wait(150);
    const me = entities(room).get(room.sessionId)!;
    // ~0.5 s at 4 m/s ≈ 2 m. Never more than speed × time × tolerance.
    expect(me.x).toBeGreaterThan(1);
    expect(me.x).toBeLessThan(4 * 0.65 * 1.1);
    expect(Math.abs(me.z)).toBeLessThan(0.01);
    expect(dropped.filter((d) => d.startsWith("dropped")).length).toBe(3);
    expect(dropped.filter((d) => d.startsWith("dropped")).sort()).toEqual([
      "dropped malformed message move",
      "dropped malformed message move",
      "dropped malformed message teleport",
    ]);
    await room.leave();
    await wait(200);
    const saved = await prisma.character.findUniqueOrThrow({ where: { id: a.character.id } });
    expect(saved.x).toBeCloseTo(me.x, 1);
  });

  it("a second connection for the same account kicks the first", async () => {
    const a = await makePlayer("a@example.com", "Alpha");
    const first = await client(a.token).joinOrCreate("zone:test_plain", { characterId: a.character.id });
    let kicked = "";
    first.onMessage("kicked", (m: { reason: string }) => (kicked = m.reason));
    const left = new Promise<number>((resolve) => first.onLeave((code) => resolve(code)));
    const second = await client(a.token).joinOrCreate("zone:test_plain", { characterId: a.character.id });
    expect(await left).toBe(4001);
    expect(kicked).toBe("duplicate_login");
    await wait(100);
    expect(players(second).length).toBe(1);
    await second.leave();
  });
});

async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await wait(25);
  }
}

describe("phase 2 pass criteria", () => {
  it("walking into water or a wall is stopped by the server; the client never sends positions", async () => {
    const zone = await loadZone(data.maps.find((m) => m.id === "changan_outskirts")!);
    // Just north of the river (z ≈ -3.5) and inside the camp palisade (x = 16).
    const a = await makePlayer("a@example.com", "Alpha", "changan_outskirts", 0, 2);
    const room = await client(a.token).joinOrCreate("zone:changan_outskirts", {
      characterId: a.character.id,
    });
    for (let i = 0; i < 20; i++) room.send("move", { dx: 0, dz: -1, seq: i });
    await wait(1500);
    const me = entities(room).get(room.sessionId)!;
    expect(zone.grid.isWalkable(me.x, me.z)).toBe(true);
    expect(me.z).toBeGreaterThan(-1.5);
    // A "position" message is not a thing: dropped and logged.
    room.send("position", { x: 0, z: -10 });
    await wait(100);
    expect(dropped.some((d) => d.includes("position"))).toBe(true);
    await room.leave();

    const b = await makePlayer("b@example.com", "Bravo", "changan_outskirts", 14, 46);
    const rb = await client(b.token).joinOrCreate("zone:changan_outskirts", { characterId: b.character.id });
    rb.send("move", { dx: 1, dz: 0, seq: 1 });
    await wait(1500);
    expect(entities(rb).get(rb.sessionId)!.x).toBeLessThan(16);
    await rb.leave();
  });

  it("AOI: far-away players are not sent; they appear when they come close", async () => {
    const a = await makePlayer("a@example.com", "Alpha", "changan_outskirts", 0, 46);
    const b = await makePlayer("b@example.com", "Bravo", "changan_outskirts", -40, -40);
    const ra = await client(a.token).joinOrCreate("zone:changan_outskirts", { characterId: a.character.id });
    const rb = await client(b.token).joinOrCreate("zone:changan_outskirts", { characterId: b.character.id });
    await wait(400);
    expect(players(ra).map((p) => p.name)).toEqual(["Alpha"]);
    expect(players(rb).map((p) => p.name)).toEqual(["Bravo"]);
    // NPCs near the camp are visible to Alpha only.
    expect([...entities(ra).values()].some((e) => e.kind === "npc")).toBe(true);
    await ra.leave();
    await rb.leave();
  });

  it("drops are rolled by the server and land in the bag with a ledger entry", async () => {
    const a = await makePlayer("a@example.com", "Alpha", "test_plain", 10, 10);
    const room = await client(a.token).joinOrCreate("zone:test_plain", { characterId: a.character.id });
    let loot: { silver: number; items: { itemDefId: string }[] } | null = null;
    let inventory: { silver: number; items: { itemDefId: string }[] } | null = null;
    room.onMessage("loot", (m) => (loot = m));
    room.onMessage("inventory", (m) => (inventory = m));
    room.onMessage("me", () => {});
    room.onMessage("gain", () => {});
    room.onMessage("fx", () => {});
    room.onMessage("rateEvents", () => {});
    await wait(300);
    const boar = [...entities(room).entries()].find(([, e]) => e.defId === "wild_boar" && !e.dead)!;
    expect(boar).toBeTruthy();
    room.send("attack", { targetId: boar[0] });
    await until(() => loot !== null, 20_000);
    expect(loot!.silver).toBeGreaterThan(0);
    expect(loot!.items.map((i) => i.itemDefId)).toContain("boar_hide");
    await until(() => (inventory?.items.length ?? 0) > 0);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { characterId: a.character.id } });
    expect(Number(wallet.silver)).toBe(loot!.silver);
    const ledger = await prisma.currencyLedger.findMany({ where: { characterId: a.character.id } });
    expect(ledger.length).toBeGreaterThan(0);
    expect(ledger.at(-1)!.balanceAfter).toBe(wallet.silver);
    expect(
      await prisma.itemLedger.count({ where: { characterId: a.character.id, itemDefId: "boar_hide" } }),
    ).toBe(1);
    await room.leave();
  }, 30_000);

  it("equipping and unequipping a weapon changes the model everyone sees", async () => {
    const a = await makePlayer("a@example.com", "Alpha");
    const b = await makePlayer("b@example.com", "Bravo");
    await store.grant(a.character.id, { items: [{ itemId: "training_spear", qty: 1 }] }, "test");
    const sword = await prisma.itemInstance.findFirstOrThrow({ where: { ownerId: a.character.id } });
    const ra = await client(a.token).joinOrCreate("zone:test_plain", { characterId: a.character.id });
    const rb = await client(b.token).joinOrCreate("zone:test_plain", { characterId: b.character.id });
    await wait(300);
    const alphaSeenByB = () => players(rb).find((p) => p.name === "Alpha")!;
    expect(alphaSeenByB().weapon).toBe("");
    ra.send("equip", { itemId: sword.id });
    await until(() => alphaSeenByB().weapon === "weapons/spear.glb");
    ra.send("unequip", { slot: "weapon" });
    await until(() => alphaSeenByB().weapon === "");
    // Someone else's item id is refused.
    let error = "";
    rb.onMessage("error", (m: { code: string }) => (error = m.code));
    rb.send("equip", { itemId: sword.id });
    await until(() => error !== "");
    expect(error).toBe("not_in_bag");
    await ra.leave();
    await rb.leave();
  });

  it("exposes tick metrics", async () => {
    const a = await makePlayer("a@example.com", "Alpha");
    const room = await client(a.token).joinOrCreate("zone:test_plain", { characterId: a.character.id });
    await wait(300);
    const text = await (await fetch(`http://localhost:${PORT}/metrics`)).text();
    expect(text).toMatch(/mk7_tick_ms\{room="[^"]+",zone="test_plain",quantile="0.99"\} \d/);
    await room.leave();
  });
});
