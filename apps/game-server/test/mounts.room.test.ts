import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData } from "@mk7/shared";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 29000 + Math.floor(Math.random() * 1000);
const ZONE = "changan_outskirts";
const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const rates = new RatesService({
  ratesPath: "/nonexistent/rates.json",
  eventsPath: "/nonexistent/rate_events.json",
  timezone: "Asia/Bangkok",
  initial: { rates: data.rates, events: [] },
});
const dropped: string[] = [];
let server: Server;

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
beforeEach(async () => {
  await resetDb(prisma);
  dropped.length = 0;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await wait(25);
  }
}

/** A character (level 20 unless given) in the camp. */
async function makePlayer(name: string, level = 20, at = { x: -10, z: 46 }) {
  const sessionId = crypto.randomUUID();
  const account = await prisma.account.create({
    data: {
      email: `${name}@example.com`,
      passwordHash: "x",
      termsAcceptedAt: new Date(),
      activeSessionId: sessionId,
    },
  });
  const character = await prisma.character.create({
    data: {
      accountId: account.id,
      serverId: "s1",
      name,
      stats: data.config.character.startingStats,
      level,
      zoneId: ZONE,
      x: at.x,
      z: at.z,
    },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { character, token };
}

interface Me {
  speed: number;
  speedMul: number;
  mount: string | null;
}
interface Got {
  errors: string[];
  me: Me[];
  inventory: unknown[];
}

async function join(p: { token: string; character: { id: string } }) {
  const c = new Client(`http://localhost:${PORT}`);
  c.auth.token = p.token;
  const room: Room = await c.joinOrCreate(`zone:${ZONE}`, { characterId: p.character.id });
  const got: Got = { errors: [], me: [], inventory: [] };
  room.onMessage("error", (m: { code: string }) => got.errors.push(m.code));
  room.onMessage("me", (m: Me) => got.me.push(m));
  room.onMessage("inventory", (m: unknown) => got.inventory.push(m));
  for (const t of [
    "npc",
    "crafting",
    "skills",
    "progress",
    "quests",
    "bot",
    "camp",
    "rateEvents",
    "fx",
    "loot",
    "gain",
  ])
    room.onMessage(t, () => {});
  await until(() => got.inventory.length > 0);
  return { room, got };
}

const where = (id: string, itemDefId: string) =>
  prisma.itemInstance.findMany({ where: { ownerId: id, itemDefId }, orderBy: { location: "asc" } });
const mountOf = (room: Room) =>
  (room.state as { entities: Map<string, { mount: string }> }).entities.get(room.sessionId)?.mount ?? "";

describe("riding over the network", () => {
  it("using a horse from the bag mounts it, shows it to the zone and raises the speed; R picks the fastest", async () => {
    const p = await makePlayer("Rider");
    const id = p.character.id;
    await store.grant(
      id,
      {
        items: [
          { itemId: "mount_camp_horse", qty: 1 },
          { itemId: "mount_ferghana_horse", qty: 1 },
        ],
      },
      "test",
    );
    const { room, got } = await join(p);
    await until(() => got.me.length > 0);
    const walk = got.me.at(-1)!;
    expect(walk.mount).toBeNull();
    const camp = (await where(id, "mount_camp_horse"))[0]!;

    room.send("useItem", { itemId: camp.id });
    await until(() => mountOf(room) === "horse");
    await until(() => got.me.at(-1)!.mount === "mount_camp_horse");
    expect(got.me.at(-1)!.speedMul).toBeCloseTo(walk.speedMul * 1.4);
    expect(got.me.at(-1)!.speed).toBeCloseTo(walk.speed * 1.4);
    // The horse is not used up.
    expect((await where(id, "mount_camp_horse")).map((i) => i.location)).toEqual(["bag"]);

    // Using the same horse again gets off.
    room.send("useItem", { itemId: camp.id });
    await until(() => mountOf(room) === "");

    // The hotkey takes the fastest horse in the bag, and toggles off.
    room.send("toggleMount", {});
    await until(() => mountOf(room) === "ferghana");
    expect(got.me.at(-1)!.speedMul).toBeCloseTo(walk.speedMul * 1.7);
    room.send("toggleMount", {});
    await until(() => mountOf(room) === "");
    expect(got.errors).toEqual([]);
    await room.leave();
  });

  it("without a horse the hotkey says so; a horse above your level is refused", async () => {
    const p = await makePlayer("Walker");
    const { room, got } = await join(p);
    room.send("toggleMount", {});
    await until(() => got.errors.length === 1);
    expect(got.errors).toEqual(["no_mount"]);
    await room.leave();

    const novice = await makePlayer("Novice", 1);
    await store.grant(novice.character.id, { items: [{ itemId: "mount_camp_horse", qty: 1 }] }, "test");
    const { room: again, got: got2 } = await join(novice);
    again.send("toggleMount", {});
    await until(() => got2.errors.length === 1);
    expect(got2.errors).toEqual(["level_too_low"]);
    expect(mountOf(again)).toBe("");
    await again.leave();
  });
});
