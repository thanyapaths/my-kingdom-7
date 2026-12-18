import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import {
  gameData,
  type CraftingMsg,
  type CraftResultMsg,
  type EnhanceAnnounceMsg,
  type EnhanceResultMsg,
  type NpcMsg,
} from "@mk7/shared";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";
import { EquipmentStore } from "../src/equipment.ts";

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 28000 + Math.floor(Math.random() * 1000);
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
    // Every roll succeeds and every craft is the lowest grade, so outcomes are deterministic.
    equipment: new EquipmentStore(store, data, () => 0),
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

/** A character standing next to the camp blacksmith (-10, 44) unless placed elsewhere. */
async function makePlayer(name: string, at = { x: -10, z: 46 }) {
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
      level: 20,
      zoneId: ZONE,
      x: at.x,
      z: at.z,
    },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { character, token };
}

interface Got {
  errors: string[];
  enhance: EnhanceResultMsg[];
  craft: CraftResultMsg[];
  crafting: CraftingMsg[];
  announce: EnhanceAnnounceMsg[];
  npc: NpcMsg[];
  inventory: number;
  atk: number;
}

async function join(p: { token: string; character: { id: string } }) {
  const c = new Client(`http://localhost:${PORT}`);
  c.auth.token = p.token;
  const room: Room = await c.joinOrCreate(`zone:${ZONE}`, { characterId: p.character.id });
  const got: Got = {
    errors: [],
    enhance: [],
    craft: [],
    crafting: [],
    announce: [],
    npc: [],
    inventory: 0,
    atk: 0,
  };
  room.onMessage("error", (m: { code: string }) => got.errors.push(m.code));
  room.onMessage("enhanceResult", (m: EnhanceResultMsg) => got.enhance.push(m));
  room.onMessage("craftResult", (m: CraftResultMsg) => got.craft.push(m));
  room.onMessage("crafting", (m: CraftingMsg) => got.crafting.push(m));
  room.onMessage("enhanceAnnounce", (m: EnhanceAnnounceMsg) => got.announce.push(m));
  room.onMessage("npc", (m: NpcMsg) => got.npc.push(m));
  room.onMessage("inventory", () => got.inventory++);
  room.onMessage("me", (m: { stats: { atk: number } }) => (got.atk = m.stats.atk));
  for (const t of [
    "skills",
    "progress",
    "quests",
    "bot",
    "camp",
    "rateEvents",
    "fx",
    "loot",
    "gain",
    "refineResult",
  ])
    room.onMessage(t, () => {});
  await until(() => got.crafting.length > 0 && got.inventory > 0);
  return { room, got };
}

async function give(characterId: string, items: Record<string, number>, silver = 0) {
  await store.tx(characterId, async (tx) => {
    if (silver) await store.addSilver(tx, characterId, silver, "test_setup");
    for (const [id, qty] of Object.entries(items))
      await store.addItem(tx, characterId, id, qty, "test_setup");
  });
}
const findItem = (characterId: string, itemDefId: string) =>
  prisma.itemInstance.findFirstOrThrow({ where: { ownerId: characterId, itemDefId } });
const qty = async (characterId: string, itemDefId: string) =>
  (await prisma.itemInstance.findMany({ where: { ownerId: characterId, itemDefId } })).reduce(
    (s, i) => s + i.qty,
    0,
  );

describe("phase 5: the blacksmith", () => {
  it("offers the forge and its shop; actions away from a blacksmith are refused", async () => {
    const near = await makePlayer("Near");
    const far = await makePlayer("Far", { x: 0, z: 46 });
    await give(far.character.id, { iron_jian: 1, enhance_stone_low: 1 }, 1000);
    const a = await join(near);
    const b = await join(far);
    a.room.send("npcTalk", { npcId: "camp_blacksmith" });
    await until(() => a.got.npc.length > 0);
    const kinds = a.got.npc[0]!.options.map((o) => o.kind);
    expect(kinds).toContain("forge");
    expect(kinds).toContain("shop");
    const jian = await findItem(far.character.id, "iron_jian");
    b.room.send("enhance", { itemId: jian.id });
    await until(() => b.got.errors.includes("too_far"));
    expect((await findItem(far.character.id, "iron_jian")).enhance).toBe(0);
    await a.room.leave();
    await b.room.leave();
  });

  it("malformed equipment messages are dropped and logged", async () => {
    const p = await makePlayer("Malformed");
    const { room, got } = await join(p);
    room.send("enhance", { itemId: "../../etc/passwd" });
    room.send("craft", { recipeId: 42 });
    room.send("refine", { itemId: crypto.randomUUID(), locks: [-1] });
    room.send("learnProfession", { craftType: "alchemist" });
    await until(() => dropped.filter((d) => d.startsWith("dropped malformed message")).length >= 4);
    expect(dropped).toEqual(
      expect.arrayContaining([
        "dropped malformed message enhance",
        "dropped malformed message craft",
        "dropped malformed message refine",
        "dropped malformed message learnProfession",
      ]),
    );
    expect(got.enhance).toHaveLength(0);
    await room.leave();
  });

  it("items are not duplicated when enhancement is spammed over the network", async () => {
    const p = await makePlayer("Spammer");
    const id = p.character.id;
    // Every roll succeeds: +0..+5 cost 1+1+1+2+2 = 7 stones, +5→+6 costs 3 more, so 10 stones = exactly 6 attempts.
    await give(id, { iron_jian: 1, enhance_stone_low: 10 }, 1_000_000);
    const { room, got } = await join(p);
    const jian = await findItem(id, "iron_jian");
    for (let i = 0; i < 30; i++) room.send("enhance", { itemId: jian.id });
    await until(() => got.enhance.length + got.errors.length >= 30, 15000);
    expect(got.enhance.map((r) => r.to)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(got.errors).toEqual(Array(24).fill("no_enhance_stone"));
    expect(await prisma.itemInstance.count({ where: { ownerId: id, itemDefId: "iron_jian" } })).toBe(1);
    expect((await findItem(id, "iron_jian")).enhance).toBe(6);
    expect(await qty(id, "enhance_stone_low")).toBe(0);
    expect(
      await prisma.itemLedger.count({ where: { itemInstanceId: jian.id, reason: "enhance_success" } }),
    ).toBe(6);
    // Reaching +6 is announced to the zone.
    await until(() => got.announce.length > 0);
    expect(got.announce[0]).toEqual({ name: "Spammer", itemDefId: "iron_jian", level: 6 });
    await room.leave();
  });

  it("enhancing an equipped weapon raises attack; crafting goes through professions and recipes", async () => {
    const p = await makePlayer("Crafter");
    const id = p.character.id;
    await give(id, { iron_jian: 1, enhance_stone_low: 5, iron_ore: 6, hardwood: 2 }, 10_000);
    const { room, got } = await join(p);
    const jian = await findItem(id, "iron_jian");
    room.send("equip", { itemId: jian.id });
    await until(() => got.atk > 0);
    await wait(200);
    const before = got.atk;
    room.send("enhance", { itemId: jian.id });
    await until(() => got.enhance.length === 1 && got.atk > before);
    expect(got.atk).toBe(before - 22 + Math.round(22 * (1 + data.enhance.bonusByLevel[1]!)));

    room.send("craft", { recipeId: "iron_jian" });
    await until(() => got.errors.includes("recipe_not_known"));
    room.send("learnProfession", { craftType: "weaponsmith" });
    room.send("learnRecipe", { recipeId: "iron_jian" });
    await until(() => got.crafting.at(-1)!.recipes.includes("iron_jian"));
    room.send("craft", { recipeId: "iron_jian" });
    await until(() => got.craft.length === 1);
    expect(got.craft[0]).toMatchObject({ itemDefId: "iron_jian", craftGrade: "common", signed: false });
    expect(got.craft[0]!.options).toHaveLength(2);
    expect(await prisma.itemInstance.count({ where: { ownerId: id, itemDefId: "iron_jian" } })).toBe(2);
    expect(await qty(id, "iron_ore")).toBe(0);
    await room.leave();
  });
});
