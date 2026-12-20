import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData, type NpcMsg, type QuestsMsg, type SkillsMsg, type ZoneChangeMsg } from "@mk7/shared";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 26000 + Math.floor(Math.random() * 1000);
const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const rates = new RatesService({
  ratesPath: "/nonexistent/rates.json",
  eventsPath: "/nonexistent/rate_events.json",
  timezone: "Asia/Bangkok",
  initial: { rates: data.rates, events: [] },
});
let server: Server;

beforeAll(async () => {
  server = createGameServer({ secret: SECRET, serverId: "s1", repo: prismaJoinRepo(prisma), store, rates });
  await server.listen(PORT);
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
  await prisma.$disconnect();
});
beforeEach(() => resetDb(prisma));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await wait(25);
  }
}

async function makePlayer(
  name: string,
  zoneId: string,
  x: number,
  z: number,
  extra: { stats?: object; level?: number } = {},
) {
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
      stats: extra.stats ?? data.config.character.startingStats,
      level: extra.level ?? 1,
      zoneId,
      x,
      z,
    },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { character, token };
}

/** Joins and records every message type the tests look at. */
async function join(p: { token: string; character: { id: string } }, zoneId: string) {
  const c = new Client(`http://localhost:${PORT}`);
  c.auth.token = p.token;
  const room = await c.joinOrCreate(`zone:${zoneId}`, { characterId: p.character.id });
  const got = {
    errors: [] as string[],
    skills: null as SkillsMsg | null,
    quests: null as QuestsMsg | null,
    npc: null as NpcMsg | null,
    zoneChange: null as ZoneChangeMsg | null,
  };
  room.onMessage("error", (m: { code: string }) => got.errors.push(m.code));
  room.onMessage("skills", (m: SkillsMsg) => (got.skills = m));
  room.onMessage("quests", (m: QuestsMsg) => (got.quests = m));
  room.onMessage("npc", (m: NpcMsg) => (got.npc = m));
  room.onMessage("zoneChange", (m: ZoneChangeMsg) => (got.zoneChange = m));
  for (const t of ["me", "progress", "inventory", "rateEvents", "gain", "fx", "loot"])
    room.onMessage(t, () => {});
  await until(() => got.skills !== null && got.quests !== null);
  return { room, got };
}

const entities = (r: Room) =>
  (r.state as { entities: Map<string, { defId: string; dead: boolean }> }).entities;

describe("skills over the network", () => {
  it("recruits know the 4 recruit skills; casting before the cooldown is refused", async () => {
    const a = await makePlayer("Alpha", "test_plain", 0, 0);
    const { room, got } = await join(a, "test_plain");
    expect(got.skills!.known.map((k) => k.skillId).sort()).toEqual(
      ["recruit_bandage", "recruit_basic_slash", "recruit_forced_march", "recruit_guard"].sort(),
    );
    expect(got.skills!.known.every((k) => k.level === 1 && k.usable)).toBe(true);
    room.send("useSkill", { skillId: "recruit_guard" });
    await until(() => got.skills!.cooldowns.recruit_guard !== undefined);
    room.send("useSkill", { skillId: "recruit_guard" });
    room.send("useSkill", { skillId: "assassin_shadow_stab" });
    await until(() => got.errors.length >= 2);
    expect(got.errors).toEqual(["skill_cooldown", "unknown_skill"]);
    // Malformed payloads never reach the handler.
    room.send("useSkill", { skillId: 42 });
    room.send("setHotbar", { slots: ["recruit_guard", null, "taoist_thunder_talisman"] });
    await until(() => got.errors.length >= 3);
    expect(got.errors[2]).toBe("unknown_skill");
    room.send("setHotbar", { slots: ["recruit_guard", null, "recruit_basic_slash"] });
    await until(() => got.skills!.hotbar.length === 3);
    expect(got.skills!.hotbar).toEqual(["recruit_guard", null, "recruit_basic_slash"]);
    await room.leave();
    await wait(100);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: a.character.id } });
    expect(c.hotbar).toEqual(["recruit_guard", null, "recruit_basic_slash"]);
  });
});

describe("NPCs and quests over the network", () => {
  it("npcTalk needs range; the instructor offers, then completes, lesson 1", async () => {
    // test_plain's drill instructor stands at (3, 3).
    const a = await makePlayer("Alpha", "test_plain", -3, -3);
    const { room, got } = await join(a, "test_plain");
    expect(got.quests!.available).toContain("tut_01");
    room.send("npcTalk", { npcId: "drill_instructor" });
    await until(() => got.errors.length > 0);
    expect(got.errors).toEqual(["too_far"]);
    room.send("moveTo", { x: 2, z: 2 });
    await wait(2000);
    room.send("npcTalk", { npcId: "drill_instructor" });
    await until(() => got.npc !== null);
    expect(got.npc!.options).toEqual([{ kind: "accept", questId: "tut_01" }]);
    room.send("acceptQuest", { questId: "tut_01" });
    await until(() => got.quests!.active.length === 1);
    // "Report to the instructor" is done by accepting it from him.
    expect(got.quests!.active[0]).toEqual({ questId: "tut_01", progress: [1], complete: true });
    room.send("turnInQuest", { questId: "tut_01" });
    await until(() => got.quests!.completed.includes("tut_01"));
    expect(got.quests!.available).toContain("tut_02");
    room.send("turnInQuest", { questId: "tut_01" });
    await until(() => got.errors.length > 1);
    expect(got.errors[1]).toBe("quest_not_active");
    await room.leave();
    expect(
      await prisma.itemInstance.count({ where: { ownerId: a.character.id, itemDefId: "wooden_sword" } }),
    ).toBe(1);
    expect(
      Number((await prisma.wallet.findUniqueOrThrow({ where: { characterId: a.character.id } })).silver),
    ).toBe(10);
  });
});

describe("graduation battle (tutorial lesson 10)", () => {
  async function graduate(name: string) {
    // Strong enough to finish the bandit chief quickly; standing next to the instructor at (3, 40).
    const p = await makePlayer(name, "changan_outskirts", 3, 41.5, {
      level: 10,
      stats: { str: 3000, agi: 200, int: 5, vit: 2000, spi: 5 },
    });
    for (const id of [
      "tut_01",
      "tut_02",
      "tut_03",
      "tut_04",
      "tut_05",
      "tut_06",
      "tut_07",
      "tut_08",
      "tut_09",
    ])
      await prisma.questProgress.create({
        data: { characterId: p.character.id, questId: id, status: "completed", progress: {} },
      });
    await prisma.questProgress.create({
      data: { characterId: p.character.id, questId: "tut_10", progress: { counts: [0] } },
    });
    return p;
  }

  it("is a solo instance per character; killing the chief completes it; leaving returns home", async () => {
    const a = await graduate("Alpha");
    const b = await graduate("Bravo");
    const outside = await join(a, "changan_outskirts");
    outside.room.send("npcTalk", { npcId: "drill_instructor" });
    await until(() => outside.got.npc !== null);
    expect(outside.got.npc!.options).toContainEqual({ kind: "startGraduation" });
    // Cannot enter the instance before being sent there.
    await expect(join(a, "graduation_camp")).rejects.toThrow(/wrong_zone/);

    outside.room.send("startGraduation", {});
    await until(() => outside.got.zoneChange !== null);
    expect(outside.got.zoneChange).toEqual({ zoneId: "graduation_camp" });
    const moved = await prisma.character.findUniqueOrThrow({ where: { id: a.character.id } });
    expect(moved).toMatchObject({ zoneId: "graduation_camp", x: 0, z: 16 });
    await outside.room.leave();
    await wait(100);
    // The save on leave keeps the destination.
    expect((await prisma.character.findUniqueOrThrow({ where: { id: a.character.id } })).zoneId).toBe(
      "graduation_camp",
    );

    const inside = await join(a, "graduation_camp");
    // Bravo, also sent to the camp, gets a room of their own; Alpha's room refuses them.
    await prisma.character.update({
      where: { id: b.character.id },
      data: { zoneId: "graduation_camp", x: 0, z: 16 },
    });
    const other = await join(b, "graduation_camp");
    expect(other.room.roomId).not.toBe(inside.room.roomId);
    const cb = new Client(`http://localhost:${PORT}`);
    cb.auth.token = b.token;
    await expect(cb.joinById(inside.room.roomId, { characterId: b.character.id })).rejects.toThrow();
    await other.room.leave();

    await wait(300);
    const chief = [...entities(inside.room).entries()].find(([, e]) => e.defId === "bandit_chief")!;
    expect(chief).toBeTruthy();
    inside.room.send("attack", { targetId: chief[0] });
    await until(
      () => inside.got.quests!.active.find((q) => q.questId === "tut_10")?.complete === true,
      20_000,
    );
    // The chief does not respawn in the instance.
    await wait(500);
    expect(entities(inside.room).get(chief[0])!.dead).toBe(true);

    inside.room.send("leaveInstance", {});
    await until(() => inside.got.zoneChange !== null);
    expect(inside.got.zoneChange).toEqual({ zoneId: "changan_outskirts" });
    await inside.room.leave();
    await wait(100);
    const back = await prisma.character.findUniqueOrThrow({ where: { id: a.character.id } });
    expect(back).toMatchObject({ zoneId: "changan_outskirts", x: 0, z: 46 });
    const home = await join(a, "changan_outskirts");
    expect(home.got.quests!.active.find((q) => q.questId === "tut_10")).toEqual({
      questId: "tut_10",
      progress: [1],
      complete: true,
    });
    home.room.send("leaveInstance", {});
    await until(() => home.got.errors.length > 0);
    expect(home.got.errors).toEqual(["not_in_instance"]);
    await home.room.leave();
  }, 40_000);
});

describe("warp gates", () => {
  it("walking into the gate moves the character to the gate's zone, next to the gate leading back", async () => {
    const a = await makePlayer("Gate", "changan_outskirts", 0, 46, { level: 12 });
    const far = await join(a, "changan_outskirts");
    far.room.send("usePortal", { portalId: "portal_qinling" });
    far.room.send("usePortal", { portalId: "portal_nowhere" });
    await until(() => far.got.errors.length >= 2);
    expect(far.got.errors).toEqual(["portal_too_far", "unknown_portal"]);
    expect(far.got.zoneChange).toBeNull();
    await far.room.leave();
    await wait(100);

    // Standing in the east gate of Chang'an (58, 10).
    await prisma.character.update({ where: { id: a.character.id }, data: { x: 57.5, z: 10 } });
    const atGate = await join(a, "changan_outskirts");
    atGate.room.send("usePortal", { portalId: "portal_qinling" });
    await until(() => atGate.got.zoneChange !== null);
    expect(atGate.got.zoneChange).toEqual({ zoneId: "qinling_foothills" });
    await atGate.room.leave();
    await wait(100);
    // Arrives 5 m inside the Qinling gate back to Chang'an (0, 56), toward the zone centre.
    const moved = await prisma.character.findUniqueOrThrow({ where: { id: a.character.id } });
    expect(moved).toMatchObject({ zoneId: "qinling_foothills", x: 0, z: 51 });

    const qin = await join(a, "qinling_foothills");
    await wait(300);
    // Only monsters near the waystation are in view (AOI); all of them are Lv 10–20.
    const monsters = [...entities(qin.room).values()].filter((e) => data.monsterById.has(e.defId));
    expect(monsters.length).toBeGreaterThan(0);
    for (const m of monsters) expect(data.monsterById.get(m.defId)!.level).toBeGreaterThanOrEqual(10);
    // The arrival spot is outside the gate: going straight back is refused until the character steps in.
    qin.room.send("usePortal", { portalId: "portal_changan" });
    await until(() => qin.got.errors.length > 0);
    expect(qin.got.errors).toEqual(["portal_too_far"]);
    await qin.room.leave();
  }, 30_000);
});
