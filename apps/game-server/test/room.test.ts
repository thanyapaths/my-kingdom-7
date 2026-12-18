import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo, prismaSavePosition } from "../src/repo.ts";

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 25000 + Math.floor(Math.random() * 1000);
const prisma = testPrisma();
let server: Server;
const dropped: string[] = [];

beforeAll(async () => {
  server = createGameServer({
    secret: SECRET,
    serverId: "s1",
    repo: prismaJoinRepo(prisma),
    savePosition: prismaSavePosition(prisma),
    log: (msg, extra) => dropped.push(`${msg} ${String(extra?.type ?? "")}`),
  });
  await server.listen(PORT);
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
  await prisma.$disconnect();
});

async function makePlayer(email: string, name: string) {
  const sessionId = crypto.randomUUID();
  const account = await prisma.account.create({
    data: { email, passwordHash: "x", termsAcceptedAt: new Date(), activeSessionId: sessionId },
  });
  const character = await prisma.character.create({
    data: { accountId: account.id, serverId: "s1", name, stats: {}, zoneId: "test_plain", x: 0, z: 0 },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { account, character, token, sessionId };
}

function client(token?: string) {
  const c = new Client(`http://localhost:${PORT}`);
  if (token) c.auth.token = token;
  return c;
}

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
      [...(r.state as { players: Map<string, { name: string }> }).players.values()].map((p) => p.name).sort();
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
    const me = (room.state as { players: Map<string, { x: number; z: number }> }).players.get(
      room.sessionId,
    )!;
    // ~0.5 s at 4 m/s ≈ 2 m. Never more than speed × time × tolerance.
    expect(me.x).toBeGreaterThan(1);
    expect(me.x).toBeLessThan(4 * 0.65 * 1.1);
    expect(Math.abs(me.z)).toBeLessThan(0.01);
    expect(dropped.filter((d) => d.startsWith("dropped")).length).toBe(3);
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
    expect((second.state as { players: Map<string, unknown> }).players.size).toBe(1);
    await second.leave();
  });
});
