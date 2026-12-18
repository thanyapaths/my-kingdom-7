/**
 * GAME_SPEC 12 phase 2 — "load test 150 บอทในโซนเดียว p99 tick ≤ 10ms".
 *
 * Creates bot accounts + characters straight in the database (dev/test only), signs access tokens with JWT_SECRET,
 * connects N Colyseus clients to one zone and makes them behave like players: WASD wandering, click-to-move and
 * attacking monsters. After the run it reads the game server's /metrics and fails if p99 is over budget.
 *
 *   pnpm --filter @mk7/game-server start            # in one terminal
 *   pnpm loadtest -- --bots 150 --seconds 60        # in another
 */
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { Client, type Room } from "@colyseus/sdk";
import { createPrismaClient } from "@mk7/db";
import { gameData, NavGrid, NavGridFile, ZoneMetaFile } from "@mk7/shared";
import { signAccessToken } from "@mk7/shared/auth";

const { values: args } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    bots: { type: "string", default: "150" },
    seconds: { type: "string", default: "60" },
    zone: { type: "string", default: "changan_outskirts" },
    url: { type: "string", default: "http://localhost:2567" },
    budget: { type: "string", default: "10" },
    keep: { type: "boolean", default: false },
  },
});
const BOTS = Number(args.bots);
const SECONDS = Number(args.seconds);
const ZONE = args.zone!;
const BUDGET = Number(args.budget);

const { DATABASE_URL, JWT_SECRET, SERVER_ID = "s1" } = process.env;
if (!DATABASE_URL || !JWT_SECRET)
  throw new Error("DATABASE_URL and JWT_SECRET are required (see .env.example)");

const data = gameData();
const map = data.maps.find((m) => m.id === ZONE);
if (!map) throw new Error(`unknown zone ${ZONE}`);
const dataDir = new URL("../../../packages/shared/data/", import.meta.url);
const grid = NavGrid.decode(
  NavGridFile.parse(JSON.parse(await readFile(new URL(map.navgrid, dataDir), "utf8"))),
);
const meta = ZoneMetaFile.parse(JSON.parse(await readFile(new URL(map.meta, dataDir), "utf8")));

const rand = (a: number, b: number) => a + Math.random() * (b - a);
function randomWalkable(): { x: number; z: number } {
  const b = meta.bounds;
  for (;;) {
    const x = rand(b.minX + 5, b.maxX - 5);
    const z = rand(b.minZ + 5, b.maxZ - 5);
    if (grid.isWalkable(x, z)) return { x, z };
  }
}

const prisma = createPrismaClient(DATABASE_URL);
const EMAIL = (i: number) => `loadbot${i}@loadtest.invalid`;

async function makeBot(i: number) {
  const sessionId = crypto.randomUUID();
  const account = await prisma.account.upsert({
    where: { email: EMAIL(i) },
    create: { email: EMAIL(i), passwordHash: "!", termsAcceptedAt: new Date(), activeSessionId: sessionId },
    update: { activeSessionId: sessionId },
  });
  const pos = randomWalkable();
  const name = `LoadBot${i}`;
  const character = await prisma.character.upsert({
    where: { serverId_name: { serverId: SERVER_ID, name } },
    create: {
      accountId: account.id,
      serverId: SERVER_ID,
      name,
      stats: data.config.character.startingStats,
      zoneId: ZONE,
      ...pos,
      hp: 100_000, // bots should not spend the run dead
    },
    update: { zoneId: ZONE, ...pos, hp: 100_000 },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, JWT_SECRET!, 3600);
  return { characterId: character.id, token };
}

interface Visible {
  kind: string;
  x: number;
  z: number;
  dead: boolean;
}

function behave(room: Room) {
  let seq = 0;
  const timer = setInterval(
    () => {
      const state = room.state as { entities?: Map<string, Visible> };
      const me = state.entities?.get(room.sessionId);
      const roll = Math.random();
      if (roll < 0.5) {
        const a = Math.random() * Math.PI * 2;
        room.send("move", { dx: Math.cos(a), dz: Math.sin(a), seq: ++seq });
      } else if (roll < 0.75 && me) {
        room.send("moveTo", { x: me.x + rand(-15, 15), z: me.z + rand(-15, 15) });
      } else if (roll < 0.9 && state.entities) {
        const target = [...state.entities.entries()].find(([, e]) => e.kind === "monster" && !e.dead);
        if (target) room.send("attack", { targetId: target[0] });
      } else {
        room.send("move", { dx: 0, dz: 0, seq: ++seq });
      }
    },
    rand(400, 900),
  );
  return () => clearInterval(timer);
}

async function metrics(): Promise<{ tick: number; patch: number; players: number }> {
  const text = await (await fetch(`${args.url}/metrics`)).text();
  const pick = (re: RegExp) => Math.max(0, ...[...text.matchAll(re)].map((m) => Number(m[1])));
  const z = ZONE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    tick: pick(new RegExp(`mk7_tick_ms\\{[^}]*zone="${z}",quantile="0.99"\\} ([\\d.]+)`, "g")),
    patch: pick(new RegExp(`mk7_patch_ms\\{[^}]*zone="${z}",quantile="0.99"\\} ([\\d.]+)`, "g")),
    players: pick(new RegExp(`mk7_room_players\\{[^}]*zone="${z}"\\} (\\d+)`, "g")),
  };
}

console.log(`creating ${BOTS} bots…`);
const bots = [];
for (let i = 0; i < BOTS; i++) bots.push(await makeBot(i));

console.log(`connecting to ${args.url} zone:${ZONE}…`);
const rooms: Room[] = [];
const stops: (() => void)[] = [];
for (const b of bots) {
  const c = new Client(args.url!);
  c.auth.token = b.token;
  const room = await c.joinOrCreate(`zone:${ZONE}`, { characterId: b.characterId });
  for (const t of [
    "me",
    "inventory",
    "fx",
    "loot",
    "gain",
    "error",
    "rateEvents",
    "kicked",
    "skills",
    "progress",
    "quests",
  ])
    room.onMessage(t, () => {});
  rooms.push(room);
  stops.push(behave(room));
  await new Promise((r) => setTimeout(r, 15));
}
console.log(`${rooms.length} bots connected; running ${SECONDS}s…`);

const samples: { tick: number; patch: number; players: number }[] = [];
for (let t = 0; t < SECONDS; t += 10) {
  await new Promise((r) => setTimeout(r, Math.min(10, SECONDS - t) * 1000));
  const m = await metrics();
  samples.push(m);
  console.log(
    `  t=${t + 10}s players=${m.players} tick p99=${m.tick.toFixed(2)}ms patch p99=${m.patch.toFixed(2)}ms`,
  );
}
const final = samples.at(-1)!;

for (const s of stops) s();
await Promise.all(rooms.map((r) => r.leave().catch(() => undefined)));
if (!args.keep) {
  await prisma.account.deleteMany({ where: { email: { endsWith: "@loadtest.invalid" } } });
}
await prisma.$disconnect();

const ok = final.tick <= BUDGET && final.players >= BOTS;
console.log(
  `\nresult: ${final.players} players in ${ZONE}, simulation tick p99 = ${final.tick.toFixed(2)} ms ` +
    `(budget ${BUDGET} ms), patch p99 = ${final.patch.toFixed(2)} ms → ${ok ? "PASS" : "FAIL"}`,
);
process.exit(ok ? 0 : 1);
