import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { gameData } from "@mk7/shared";
import { configureWorld, liveRooms, WorldRoom, type WorldDeps } from "./rooms/WorldRoom.ts";

/** Prometheus-style text: tick p50/p99 per room and player counts (GAME_SPEC 2.6 "วัดเวลา tick ต่อ room"). */
export function metricsText(): string {
  const lines = [
    "# HELP mk7_tick_ms Simulation tick duration per room (rolling window).",
    "# TYPE mk7_tick_ms gauge",
  ];
  const players: string[] = [];
  for (const r of liveRooms) {
    const m = r.tickMetrics();
    const labels = `room="${r.roomId}",zone="${r.zone.def.id}"`;
    lines.push(`mk7_tick_ms{${labels},quantile="0.5"} ${m.p50.toFixed(3)}`);
    lines.push(`mk7_tick_ms{${labels},quantile="0.99"} ${m.p99.toFixed(3)}`);
    lines.push(`mk7_tick_over_budget{${labels}} ${m.overBudget ? 1 : 0}`);
    const pm = r.patchMetrics.snapshot();
    lines.push(`mk7_patch_ms{${labels},quantile="0.5"} ${pm.p50.toFixed(3)}`);
    lines.push(`mk7_patch_ms{${labels},quantile="0.99"} ${pm.p99.toFixed(3)}`);
    players.push(`mk7_room_players{${labels}} ${r.playerCount}`);
    players.push(`mk7_room_monsters{${labels}} ${r.world.monsters.size}`);
    players.push(`mk7_room_followers{${labels}} ${r.followers?.sim.followers.size ?? 0}`); // phase 5
  }
  return [...lines, "# TYPE mk7_room_players gauge", ...players, ""].join("\n");
}

interface Res {
  json(v: unknown): void;
  type(t: string): { send(body: string): void };
}

/** Builds the Colyseus server with one room type per zone, plus /health and /metrics. */
export function createGameServer(worldDeps: WorldDeps): Server {
  configureWorld(worldDeps);
  const server = new Server({
    transport: new WebSocketTransport(),
    greet: false,
    express: (app) => {
      app.get("/health", (_req: unknown, res: Res) => res.json({ ok: true }));
      // TODO(phase 10): protect /metrics (internal network or token) before production.
      app.get("/metrics", (_req: unknown, res: Res) => res.type("text/plain").send(metricsText()));
    },
  });
  for (const map of gameData().maps) {
    // TODO(phase 8): automatic channels ("ฉางอาน-1", "-2") once a zone passes zoneSoftCap, via Redis presence/driver.
    const handler = server.define(`zone:${map.id}`, WorldRoom, { zoneId: map.id });
    // Instances (graduation battle): one room per character. The room also refuses any other character.
    if (map.kind === "instance") handler.filterBy(["characterId"]);
  }
  return server;
}
