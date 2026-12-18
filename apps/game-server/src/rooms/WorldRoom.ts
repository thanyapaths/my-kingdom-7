import { performance } from "node:perf_hooks";
import { Room, ServerError, type AuthContext, type Client } from "@colyseus/core";
import { gameData, parseClientMessage, normaliseIntent, stepMovement, type MoverState } from "@mk7/shared";
import { authoriseJoin, type JoinCharacter, type JoinRepo } from "../auth.ts";
import { loadZone, type Zone } from "../zones.ts";
import { TickMetrics } from "../sim/tickMetrics.ts";
import { PlayerState, WorldState } from "../state.ts";

export interface WorldDeps {
  secret: string;
  serverId: string;
  repo: JoinRepo;
  savePosition(
    characterId: string,
    pos: { x: number; z: number; facing: number; zoneId: string },
  ): Promise<void>;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

let deps: WorldDeps | undefined;
/** Rooms are created by the matchmaker, so dependencies are provided once per process. */
export function configureWorld(d: WorldDeps) {
  deps = d;
}

interface ClientAuth {
  accountId: string;
  sessionId: string;
  character: JoinCharacter;
}

interface Mover extends MoverState {
  characterId: string;
  lastSave: number;
}

/**
 * One zone (later: one zone channel) of the open world. 20 Hz server-authoritative simulation (GAME_SPEC 2.4/2.6).
 * Phase 0–1 scope: authenticated join, presence of other players, movement intents. Combat arrives in phase 2.
 */
export class WorldRoom extends Room<{ state: WorldState; client: Client<{ auth: ClientAuth }> }> {
  private zone!: Zone;
  private movers = new Map<string, Mover>();
  private byAccount = new Map<string, Client>();
  private metrics!: TickMetrics;
  private readonly cfg = gameData().config;

  override maxClients = gameData().config.server.zoneSoftCap;
  override maxMessagesPerSecond = 40;

  get deps(): WorldDeps {
    if (!deps) throw new Error("configureWorld() was not called");
    return deps;
  }

  override messages = {
    move: (client: Client, payload: unknown) => {
      const intent = parseClientMessage("move", payload);
      if (!intent) return this.dropMessage(client, "move", payload);
      const m = this.movers.get(client.sessionId);
      if (!m) return;
      Object.assign(m, normaliseIntent(intent.dx, intent.dz));
      const p = this.state.players.get(client.sessionId);
      if (p) p.ackSeq = intent.seq;
    },
    /** Unknown message types are dropped and logged, not answered with a disconnect (GAME_SPEC 0.2). */
    _: (client: Client, type: string | number, payload: unknown) => {
      this.dropMessage(client, String(type), payload);
    },
  };

  private dropMessage(client: Client, type: string, payload: unknown) {
    this.deps.log?.("dropped malformed message", {
      roomId: this.roomId,
      sessionId: client.sessionId,
      type,
      sample: JSON.stringify(payload)?.slice(0, 200),
    });
  }

  override async onCreate(options: { zoneId: string }) {
    const def = gameData().maps.find((m) => m.id === options.zoneId);
    if (!def) throw new Error(`unknown zone ${options.zoneId}`);
    this.zone = await loadZone(def);
    this.state = new WorldState();
    this.state.zoneId = def.id;
    this.metrics = new TickMetrics(this.cfg.server.tickBudgetMs.zone);
    this.patchRate = 1000 / this.cfg.server.tickRateHz;
    this.setSimulationInterval((dt) => this.tick(dt), 1000 / this.cfg.server.tickRateHz);
  }

  override async onAuth(_client: Client, options: unknown, context: AuthContext): Promise<ClientAuth> {
    const result = await authoriseJoin(context.token, options, {
      secret: this.deps.secret,
      serverId: this.deps.serverId,
      zoneId: this.zone.def.id,
      repo: this.deps.repo,
    });
    if (!result.ok) throw new ServerError(401, result.reason);
    return { accountId: result.accountId, sessionId: result.sessionId, character: result.character };
  }

  override onJoin(client: Client<{ auth: ClientAuth }>) {
    if (!client.auth) return client.leave(4003, "unauthorised"); // onAuth always sets it; defensive
    const { accountId, character } = client.auth;
    // One live connection per account: a newer login kicks the older one.
    const previous = this.byAccount.get(accountId);
    if (previous && previous !== client) {
      previous.send("kicked", { reason: "duplicate_login" });
      previous.leave(4001, "duplicate_login");
    }
    this.byAccount.set(accountId, client);

    let { x, z } = character;
    if (!this.zone.grid.isWalkable(x, z)) {
      const spawn = this.zone.meta.spawnPoints[0];
      x = spawn?.x ?? 0;
      z = spawn?.z ?? 0;
    }
    const p = new PlayerState();
    p.characterId = character.id;
    p.name = character.name;
    p.level = character.level;
    p.x = x;
    p.z = z;
    p.facing = character.facing;
    p.moving = false;
    p.ackSeq = 0;
    this.state.players.set(client.sessionId, p);
    this.movers.set(client.sessionId, {
      characterId: character.id,
      x,
      z,
      facing: character.facing,
      dirX: 0,
      dirZ: 0,
      lastSave: Date.now(),
    });
  }

  override async onLeave(client: Client<{ auth: ClientAuth }>) {
    const m = this.movers.get(client.sessionId);
    this.movers.delete(client.sessionId);
    this.state.players.delete(client.sessionId);
    const accountId = client.auth?.accountId;
    if (accountId && this.byAccount.get(accountId) === client) this.byAccount.delete(accountId);
    if (m) await this.save(m);
  }

  override async onDispose() {
    await Promise.all([...this.movers.values()].map((m) => this.save(m)));
  }

  private save(m: Mover) {
    m.lastSave = Date.now();
    return this.deps
      .savePosition(m.characterId, { x: m.x, z: m.z, facing: m.facing, zoneId: this.zone.def.id })
      .catch((err) => this.deps.log?.("save failed", { characterId: m.characterId, err: String(err) }));
  }

  private tick(dtMs: number) {
    const start = performance.now();
    const dt = Math.min(dtMs, 200) / 1000; // clamp long pauses so nobody teleports after a GC hiccup
    const speed = this.cfg.movement.walkSpeed;
    const now = Date.now();
    const persistMs = this.cfg.server.persistIntervalSeconds * 1000;
    for (const [sessionId, m] of this.movers) {
      stepMovement(m, dt, speed, this.zone.grid);
      const p = this.state.players.get(sessionId);
      if (p) {
        p.x = Math.round(m.x * 100) / 100;
        p.z = Math.round(m.z * 100) / 100;
        p.facing = Math.round(m.facing * 100) / 100;
        p.moving = m.dirX !== 0 || m.dirZ !== 0;
      }
      // Positions are kept in memory and saved every 60 s + on leave (GAME_SPEC 2.6). Not awaited.
      if (now - m.lastSave >= persistMs) void this.save(m);
    }
    this.metrics.record(performance.now() - start);
  }

  tickMetrics() {
    return this.metrics.snapshot();
  }
}
