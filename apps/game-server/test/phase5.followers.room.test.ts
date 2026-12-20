import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import {
  gameData,
  type FollowerEventMsg,
  type FollowerNpcMsg,
  type FollowersMsg,
  type RecruitCampMsg,
} from "@mk7/shared";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 29000 + Math.floor(Math.random() * 1000);
const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const rates = new RatesService({
  ratesPath: "/nonexistent/rates.json",
  eventsPath: "/nonexistent/rate_events.json",
  timezone: "Asia/Bangkok",
  initial: { rates: data.rates, events: [] },
});
const log: string[] = [];
let server: Server;

beforeAll(async () => {
  server = createGameServer({
    secret: SECRET,
    serverId: "s1",
    repo: prismaJoinRepo(prisma),
    store,
    rates,
    log: (msg, extra) => log.push(`${msg} ${String(extra?.type ?? "")}`),
  });
  await server.listen(PORT);
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(prisma);
  log.length = 0;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await wait(25);
  }
}

async function makePlayer(name: string, x = 0, z = 0, rankMilitary = 0) {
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
      zoneId: "test_plain",
      x,
      z,
      rankMilitary,
    },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { character, token };
}

async function merc(characterId: string, over: { level?: number; activeSlot?: number | null } = {}) {
  return prisma.mercenary.create({
    data: {
      characterId,
      name: "Test",
      appearanceSeed: 21,
      classId: "recruit",
      tier: 1,
      level: over.level ?? 10,
      quality: 1,
      traits: [],
      originRegionId: "yongzhou",
      morale: 80,
      stats: { spread: {}, growth: {} },
      activeSlot: over.activeSlot ?? null,
    },
  });
}

interface E {
  kind: string;
  defId: string;
  name: string;
  ownerId: string;
  x: number;
  z: number;
}
const entities = (r: { state: unknown }) => (r.state as { entities: Map<string, E> }).entities;
const followersOf = (r: Room) => [...entities(r).values()].filter((e) => e.kind === "follower");

async function join(p: { token: string; character: { id: string } }) {
  const c = new Client(`http://localhost:${PORT}`);
  c.auth.token = p.token;
  const room = await c.joinOrCreate("zone:test_plain", { characterId: p.character.id });
  const got = {
    errors: [] as string[],
    followers: [] as FollowersMsg[],
    events: [] as FollowerEventMsg[],
    camp: [] as RecruitCampMsg[],
    npc: [] as FollowerNpcMsg[],
  };
  room.onMessage("error", (m: { code: string }) => got.errors.push(m.code));
  room.onMessage("followers", (m: FollowersMsg) => got.followers.push(m));
  room.onMessage("followerEvent", (m: FollowerEventMsg) => got.events.push(m));
  room.onMessage("recruitCamp", (m: RecruitCampMsg) => got.camp.push(m));
  room.onMessage("followerNpc", (m: FollowerNpcMsg) => got.npc.push(m));
  for (const t of [
    "me",
    "skills",
    "progress",
    "inventory",
    "rateEvents",
    "fx",
    "loot",
    "bot",
    "camp",
    "quests",
  ])
    room.onMessage(t, () => {});
  for (const t of ["npc", "gain", "followerGrowth", "summonResult"]) room.onMessage(t, () => {});
  await until(() => got.followers.length > 0);
  return { room, got };
}
const last = (got: { followers: FollowersMsg[] }) => got.followers.at(-1)!;

describe("followers in the world (GAME_SPEC 5.1)", () => {
  it("deployed followers spawn with their owner and other players see them through AOI", async () => {
    const a = await makePlayer("Alpha");
    await merc(a.character.id, { activeSlot: 0 });
    await prisma.general.create({
      data: { characterId: a.character.id, generalDefId: "zhang_han", loyalty: 70, activeSlot: 1 },
    });
    const ra = await join(a);
    expect(last(ra.got).mercenaries).toHaveLength(1);
    expect(last(ra.got).generals[0]).toMatchObject({
      generalDefId: "zhang_han",
      deployed: true,
      rankMet: false,
    });
    await until(() => followersOf(ra.room).length === 2);
    expect(followersOf(ra.room).every((f) => f.ownerId === ra.room.sessionId)).toBe(true);
    expect(
      followersOf(ra.room)
        .map((f) => f.defId)
        .sort(),
    ).toEqual(["gen:zhang_han", "merc:recruit"]);

    const b = await makePlayer("Bravo", 3, 3);
    const rb = await join(b);
    await until(() => followersOf(rb.room).length === 2);
    // Recalling removes the entity for everyone.
    const g = last(ra.got).generals[0]!;
    ra.room.send("recallFollower", { kind: "general", id: g.id });
    await until(() => followersOf(rb.room).length === 1);
    expect(followersOf(rb.room)[0]!.defId).toBe("merc:recruit");
    await ra.room.leave();
    await until(() => followersOf(rb.room).length === 0);
    await rb.room.leave();
  });

  it("deploying is limited by the rank's slots", async () => {
    const a = await makePlayer("Alpha", 0, 0, 0); // no rank: 2 open-world slots, 2 generals
    const ms = [await merc(a.character.id), await merc(a.character.id), await merc(a.character.id)];
    const { room, got } = await join(a);
    expect(last(got).slots).toMatchObject({ openWorld: 2, maxGenerals: 2 });
    for (const m of ms) room.send("deployFollower", { kind: "mercenary", id: m.id });
    await until(() => got.errors.includes("follower_slots_full"));
    await until(() => followersOf(room).length === 2);
    expect(last(got).mercenaries.filter((m) => m.deployed)).toHaveLength(2);
    room.send("followerCommand", { mode: "attack" });
    await until(() => last(got).mode === "attack");
    await room.leave();
  });

  it("malformed follower messages are dropped and logged, never answered", async () => {
    const a = await makePlayer("Alpha");
    const { room, got } = await join(a);
    room.send("promoteMercenary", {
      npcId: "merc_drill_master",
      mercenaryId: "not-a-uuid",
      classId: "swordsman",
    });
    room.send("summonGenerals", { bannerId: "standard", count: 7, pay: "jade" });
    room.send("followerCommand", { mode: "charge" });
    room.send("mergeGenerals", { targetId: crypto.randomUUID() });
    await until(() => log.filter((l) => l.startsWith("dropped malformed message")).length === 4);
    expect(log).toEqual(
      expect.arrayContaining([
        "dropped malformed message promoteMercenary",
        "dropped malformed message summonGenerals",
        "dropped malformed message followerCommand",
        "dropped malformed message mergeGenerals",
      ]),
    );
    await wait(200);
    expect(got.errors).toEqual([]);
    await room.leave();
  });
});

describe("recruiting and promotion through the room (GAME_SPEC 5.2)", () => {
  it("talks to the recruiter, opens the camp and hires an applicant", async () => {
    const a = await makePlayer("Alpha");
    await store.tx(a.character.id, (tx) => store.addSilver(tx, a.character.id, 10_000, "test_setup"));
    const { room, got } = await join(a);
    room.send("npcTalk", { npcId: "recruit_officer" });
    await until(() => got.npc.length > 0);
    expect(got.npc[0]).toEqual({ npcId: "recruit_officer", role: "recruiter" });
    room.send("recruitOpen", { npcId: "recruit_officer" });
    await until(() => got.camp.length > 0);
    expect(got.camp[0]!.applicants).toHaveLength(data.followers.recruit.applicantsPerCamp);
    // The recruiter does not promote.
    room.send("promoteMercenary", {
      npcId: "recruit_officer",
      mercenaryId: crypto.randomUUID(),
      classId: "swordsman",
    });
    await until(() => got.errors.includes("unknown_npc"));
    room.send("hireMercenary", { npcId: "recruit_officer", slot: 2 });
    await until(() => last(got).mercenaries.length === 1);
    await until(() => got.camp.length > 1);
    expect(got.camp.at(-1)!.applicants[2]).toBeNull();
    await room.leave();
  });

  it("spamming promote over the websocket spends the token once", async () => {
    const a = await makePlayer("Alpha", 1.5, -1.5); // next to the drill master
    const m = await merc(a.character.id, { level: 10 });
    await store.tx(a.character.id, async (tx) => {
      await store.addSilver(tx, a.character.id, 50_000, "test_setup");
      await store.addItem(tx, a.character.id, "promotion_token_wood", 3, "test_setup");
    });
    const { room, got } = await join(a);
    for (let i = 0; i < 15; i++)
      room.send("promoteMercenary", { npcId: "merc_drill_master", mercenaryId: m.id, classId: "swordsman" });
    await until(() => got.events.some((e) => e.kind === "promoted") && got.errors.length === 14, 10_000);
    const row = await prisma.mercenary.findUniqueOrThrow({ where: { id: m.id } });
    expect(row).toMatchObject({ tier: 2, classId: "swordsman" });
    const tokens = await prisma.itemInstance.findMany({
      where: { ownerId: a.character.id, itemDefId: "promotion_token_wood" },
    });
    expect(tokens.reduce((s, t) => s + t.qty, 0)).toBe(2);
    expect(
      await prisma.currencyLedger.count({
        where: { characterId: a.character.id, reason: "mercenary_promote" },
      }),
    ).toBe(1);
    // The others re-read the mercenary at tier 2, where "swordsman" is no longer a promotion target.
    expect(new Set(got.errors)).toEqual(new Set(["bad_promotion_class"]));
    await room.leave();
  });
});
