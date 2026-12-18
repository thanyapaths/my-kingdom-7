import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { gameData } from "@mk7/shared";
import { configureWorld, WorldRoom, type WorldDeps } from "./rooms/WorldRoom.ts";

/** Builds the Colyseus server with one room type per zone. */
export function createGameServer(worldDeps: WorldDeps): Server {
  configureWorld(worldDeps);
  const server = new Server({ transport: new WebSocketTransport(), greet: false });
  for (const map of gameData().maps) {
    // TODO(phase 8): automatic channels ("ฉางอาน-1", "-2") once a zone passes zoneSoftCap, via Redis presence/driver.
    server.define(`zone:${map.id}`, WorldRoom, { zoneId: map.id });
  }
  return server;
}
