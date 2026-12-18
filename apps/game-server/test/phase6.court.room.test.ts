import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData, type CourtEventMsg, type CourtMsg, type CourtNpcMsg, type ExamMsg } from "@mk7/shared";
import { loadExamBank } from "@mk7/shared/exam";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";

/** Phase 6 over the websocket: intents only, validated, refused or applied by the server. */

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 31000 + Math.floor(Math.random() * 1000);
const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const bank = loadExamBank();
const rates = new RatesService({
  ratesPath: "/nonexistent/rates.json",
  eventsPath: "/nonexistent/rate_events.json",
  timezone: "Asia/Bangkok",
  initial: { rates: data.rates, events: [] },
});
const log: string[] = [];
// The server clock: Saturday 2026-12-19 20:05 Bangkok, inside the exam window.
let clock = Date.UTC(2026, 11, 19, 13, 5);
let server: Server;
const envoy = data.court.court.placements.find((p) => p.zoneId === "test_plain")!;

beforeAll(async () => {
  server = createGameServer({
    secret: SECRET,
    serverId: "s1",
    repo: prismaJoinRepo(prisma),
    store,
    rates,
    now: () => clock,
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
  clock = Date.UTC(2026, 11, 19, 13, 5);
});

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
  over: Partial<{ x: number; z: number; rankMilitary: number; favor: number; level: number }> = {},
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
      stats: data.config.character.startingStats,
      level: over.level ?? 30,
      zoneId: "test_plain",
      x: over.x ?? envoy.x,
      z: over.z ?? envoy.z + 1,
      rankMilitary: over.rankMilitary ?? 0,
      favor: over.favor ?? 0,
    },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { character, token };
}

async function join(p: { token: string; character: { id: string } }) {
  const c = new Client(`http://localhost:${PORT}`);
  c.auth.token = p.token;
  const room = await c.joinOrCreate("zone:test_plain", { characterId: p.character.id });
  const got = {
    errors: [] as string[],
    court: [] as CourtMsg[],
    exam: [] as ExamMsg[],
    events: [] as CourtEventMsg[],
    npc: [] as CourtNpcMsg[],
  };
  room.onMessage("error", (m: { code: string }) => got.errors.push(m.code));
  room.onMessage("court", (m: CourtMsg) => got.court.push(m));
  room.onMessage("exam", (m: ExamMsg) => got.exam.push(m));
  room.onMessage("courtEvent", (m: CourtEventMsg) => got.events.push(m));
  room.onMessage("courtNpc", (m: CourtNpcMsg) => got.npc.push(m));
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
  for (const t of ["npc", "gain", "followers", "followerEvent", "recruitCamp", "followerNpc", "crafting"])
    room.onMessage(t, () => {});
  await until(() => got.court.length > 0 && got.exam.length > 0);
  return { room, got };
}

describe("court over the websocket (GAME_SPEC 7)", () => {
  it("sends the court state on join; the envoy opens the court; malformed intents are dropped and logged", async () => {
    const p = await makePlayer("Courtier", { rankMilitary: 9 });
    const { room, got } = await join(p);
    expect(got.court[0]).toMatchObject({ line: "military", rank: 9, favorUnlocked: false, status: "loyal" });
    expect(got.court[0]!.season.emperorId).toBe("han_wudi");
    room.send("npcTalk", { npcId: envoy.npcId });
    await until(() => got.npc.length > 0);
    expect(got.npc[0]).toEqual({ npcId: envoy.npcId });

    room.send("promoteRank", { npcId: envoy.npcId, toRank: "eight" });
    room.send("examAnswer", { index: 0, choice: 9 });
    room.send("fileMemorial", { targetName: "x" });
    room.send("voteMemorial", { memorialId: "not-a-uuid", support: true });
    room.send("exileChoose", { path: "defect" });
    await until(() => log.filter((l) => l.startsWith("dropped malformed message")).length >= 5);
    expect(log).toEqual(
      expect.arrayContaining([
        "dropped malformed message promoteRank",
        "dropped malformed message examAnswer",
        "dropped malformed message fileMemorial",
        "dropped malformed message voteMemorial",
        "dropped malformed message exileChoose",
      ]),
    );
    // Well-formed but not allowed: refused by the server.
    room.send("promoteRank", { npcId: envoy.npcId, toRank: 8 });
    await until(() => got.errors.includes("not_enough_merit"));
    room.send("promoteRank", { npcId: "drill_instructor", toRank: 8 });
    await until(() => got.errors.includes("not_court_envoy"));
    expect((await prisma.character.findUniqueOrThrow({ where: { id: p.character.id } })).rankMilitary).toBe(
      9,
    );
    await room.leave();
  });

  it("the envoy must be in range", async () => {
    const p = await makePlayer("Faraway", { x: 0, z: 0, rankMilitary: 9 });
    const { room, got } = await join(p);
    room.send("audience", { npcId: envoy.npcId });
    await until(() => got.errors.includes("too_far"));
    await room.leave();
  });

  it("exam: questions without answers, the server checks each answer, a replay is refused", async () => {
    const p = await makePlayer("Scholar");
    const { room, got } = await join(p);
    expect(got.exam[0]).toMatchObject({ open: true, status: "none" });
    room.send("examStart", { npcId: envoy.npcId });
    await until(() => got.exam.some((e) => e.status === "active"));
    const first = got.exam.find((e) => e.status === "active")!;
    expect(first.question).toMatchObject({ index: 0, total: data.court.court.exam.questions });
    expect(Object.keys(first.question!).sort()).toEqual(["choices", "deadline", "index", "text", "total"]);
    const a = await prisma.examAttempt.findFirstOrThrow({ where: { characterId: p.character.id } });
    const q = bank.byId.get((a.questionIds as string[])[0]!)!;
    const right = (a.orders as number[][])[0]!.indexOf(q.answer);
    room.send("examAnswer", { index: 0, choice: right });
    room.send("examAnswer", { index: 0, choice: right });
    await until(() => got.errors.includes("exam_question_closed"));
    await until(() => got.exam.at(-1)!.answered.length === 1);
    expect(got.exam.at(-1)!.answered).toEqual([{ correct: true, late: false }]);
    expect(got.exam.at(-1)!.score).toBe(1);
    room.send("examStart", { npcId: envoy.npcId });
    await until(() => got.errors.includes("exam_in_progress"));
    await room.leave();
  });

  it("memorial spam over the websocket files once and charges once", async () => {
    const accuser = await makePlayer("Accuser", { rankMilitary: 3, favor: 3000, level: 90 });
    await makePlayer("Accused", { rankMilitary: 3, favor: 3000, level: 90, x: 0, z: 0 });
    await prisma.courtState.create({
      data: { characterId: accuser.character.id, favorSinceDay: "2026-12-19", lastSettledDay: "2026-12-19" },
    });
    await store.tx(accuser.character.id, (tx) =>
      store.addSilver(tx, accuser.character.id, 6000, "test_setup"),
    );
    const { room, got } = await join(accuser);
    for (let i = 0; i < 10; i++) room.send("fileMemorial", { targetName: "Accused", charge: "corruption" });
    await until(() => got.errors.filter((e) => e === "memorial_limit").length === 9);
    await until(() => got.events.some((e) => e.kind === "memorialFiled"));
    await wait(100);
    expect(got.events.filter((e) => e.kind === "memorialFiled")).toHaveLength(1);
    expect(await prisma.impeachment.count()).toBe(1);
    const w = await prisma.wallet.findUniqueOrThrow({ where: { characterId: accuser.character.id } });
    expect(Number(w.silver)).toBe(1000);
    await until(() => got.court.at(-1)!.memorials.mine.length === 1);
    expect(got.court.at(-1)!.memorials.filedThisWeek).toBe(true);
    await room.leave();
  });
});
