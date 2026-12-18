import { performance } from "node:perf_hooks";
import { Room, ServerError, type AuthContext, type Client } from "@colyseus/core";
import { StateView } from "@colyseus/schema";
import { ClientMessages, gameData, rollDrops, type ClientMessageType, type GameData } from "@mk7/shared";
import type { z } from "zod";
import { authoriseJoin, type JoinCharacter, type JoinRepo } from "../auth.ts";
import { loadZone, type Zone } from "../zones.ts";
import { TickMetrics } from "../sim/tickMetrics.ts";
import { World, type Ent, type MonsterEnt, type PlayerEnt, type WorldEvent } from "../sim/world.ts";
import type { GameStore } from "../store.ts";
import type { RatesService } from "../rates.ts";
import { Entity, WorldState } from "../state.ts";

export interface WorldDeps {
  secret: string;
  serverId: string;
  repo: JoinRepo;
  store: GameStore;
  rates: RatesService;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

let deps: WorldDeps | undefined;
/** Rooms are created by the matchmaker, so dependencies are provided once per process. */
export function configureWorld(d: WorldDeps) {
  deps = d;
}

/** Every live room, for /metrics and the load test. */
export const liveRooms = new Set<WorldRoom>();

interface ClientAuth {
  accountId: string;
  sessionId: string;
  character: JoinCharacter;
}
type GameClient = Client<{ auth: ClientAuth }>;

interface Session {
  client: GameClient;
  player: PlayerEnt;
  visible: Set<string>;
  lastSave: number;
  itemCooldownUntil: number;
}

type Handlers = {
  [K in ClientMessageType]: (s: Session, msg: z.infer<(typeof ClientMessages)[K]>) => void | Promise<void>;
};

/**
 * One zone of the open world (later: one channel of a zone). 20 Hz server-authoritative simulation (GAME_SPEC 2.4/2.6).
 * The room owns networking and persistence; the simulation itself lives in `World` (no Colyseus dependency).
 */
export class WorldRoom extends Room<{ state: WorldState; client: GameClient }> {
  zone!: Zone;
  world!: World;
  private data!: GameData;
  private sessions = new Map<string, Session>();
  private byAccount = new Map<string, GameClient>();
  private entities = new Map<string, Entity>();
  private npcIds: string[] = [];
  metrics!: TickMetrics;
  /** Time spent encoding and sending state patches (per-client AOI views included). */
  patchMetrics!: TickMetrics;
  private lastAoi = 0;
  private ratesVersion = 0;

  override maxClients = gameData().config.server.zoneSoftCap;
  override maxMessagesPerSecond = 40;

  get deps(): WorldDeps {
    if (!deps) throw new Error("configureWorld() was not called");
    return deps;
  }

  /** One validated handler per message type; anything else is dropped and logged (GAME_SPEC 0). */
  private readonly handlers: Handlers = {
    move: (s, m) => {
      this.world.setMoveIntent(s.player.id, m.dx, m.dz);
      const e = this.entities.get(s.player.id);
      if (e) e.ackSeq = m.seq;
    },
    moveTo: (s, m) => {
      if (!this.world.moveTo(s.player.id, m.x, m.z)) s.client.send("error", { code: "no_path" });
    },
    attack: (s, m) => {
      if (!s.visible.has(m.targetId) || !this.world.attack(s.player.id, m.targetId))
        s.client.send("error", { code: "bad_target" });
    },
    stop: (s) => this.world.stop(s.player.id),
    respawn: (s) => {
      if (!this.world.respawn(s.player.id)) s.client.send("error", { code: "cannot_respawn" });
    },
    equip: async (s, m) => {
      const r = await this.deps.store.equip(s.player.characterId, m.itemId, s.player.level);
      if (!r.ok) return s.client.send("error", { code: r.reason });
      await this.refreshEquipment(s);
    },
    unequip: async (s, m) => {
      const r = await this.deps.store.unequip(s.player.characterId, m.slot);
      if (!r.ok) return s.client.send("error", { code: r.reason });
      await this.refreshEquipment(s);
    },
    useItem: async (s, m) => {
      if (s.player.dead) return;
      const now = Date.now();
      if (now < s.itemCooldownUntil) return s.client.send("error", { code: "cooldown" });
      const r = await this.deps.store.consume(s.player.characterId, m.itemId, 1, "use_item", (def) =>
        def.use ? null : "not_usable",
      );
      if (!r.ok) return s.client.send("error", { code: r.reason });
      const use = r.value.use!;
      s.itemCooldownUntil = now + use.cooldownMs;
      const p = s.player;
      if (use.healHpPercent) p.hp = Math.min(p.stats.maxHp, p.hp + p.stats.maxHp * use.healHpPercent);
      if (use.healMpPercent) p.mp = Math.min(p.stats.maxMp, p.mp + p.stats.maxMp * use.healMpPercent);
      p.dirty = true;
      this.onItemUsed(s, r.value.id);
      await this.sendInventory(s);
    },
    claimOverflow: async (s) => {
      await this.deps.store.claimOverflow(s.player.characterId);
      await this.sendInventory(s);
    },
    setDropFilter: async (s, m) => {
      await this.deps.store.setDropFilter(s.player.characterId, m);
      await this.sendInventory(s);
    },
    inventory: (s) => this.sendInventory(s),
  };

  override messages = Object.fromEntries([
    ...Object.keys(ClientMessages).map((type) => [
      type,
      (client: GameClient, payload: unknown) => this.dispatch(client, type as ClientMessageType, payload),
    ]),
    // Unknown message types are dropped and logged, not answered with a disconnect.
    [
      "_",
      (client: GameClient, type: string | number, payload: unknown) =>
        this.dropMessage(client, String(type), payload),
    ],
  ]);

  private dispatch(client: GameClient, type: ClientMessageType, payload: unknown) {
    const parsed = ClientMessages[type].safeParse(payload);
    if (!parsed.success) return this.dropMessage(client, type, payload);
    const s = this.sessions.get(client.sessionId);
    if (!s) return;
    const handler = this.handlers[type] as (s: Session, m: unknown) => void | Promise<void>;
    void Promise.resolve(handler(s, parsed.data)).catch((err) => {
      this.deps.log?.("handler failed", { type, characterId: s.player.characterId, err: String(err) });
      client.send("error", { code: "server_error" });
    });
  }

  private dropMessage(client: Client, type: string, payload: unknown) {
    this.deps.log?.("dropped malformed message", {
      roomId: this.roomId,
      sessionId: client.sessionId,
      type,
      sample: JSON.stringify(payload)?.slice(0, 200),
    });
  }

  override async onCreate(options: { zoneId: string }) {
    this.data = gameData();
    const def = this.data.maps.find((m) => m.id === options.zoneId);
    if (!def) throw new Error(`unknown zone ${options.zoneId}`);
    this.zone = await loadZone(def);
    this.state = new WorldState();
    this.state.zoneId = def.id;
    const spawn = this.zone.meta.spawnPoints[0] ?? { x: 0, z: 0 };
    this.world = new World({
      zoneId: def.id,
      grid: this.zone.grid,
      spawnPoint: { x: spawn.x, z: spawn.z },
      data: this.data,
      spawns: this.data.spawns[def.id] ?? [],
      rng: Math.random,
      rate: (key, p) => this.deps.rates.multiplier(key, def.id, p.level),
    });
    this.world.spawnMonsters(Date.now());
    for (const m of this.world.monsters.values()) this.syncEntity(m);
    for (const n of this.zone.meta.npcs) {
      const npc = this.data.npcs.find((x) => x.id === n.npcId);
      const e = new Entity();
      e.kind = "npc";
      e.defId = n.npcId;
      e.name = npc?.name.en ?? n.npcId;
      e.x = n.x;
      e.z = n.z;
      e.hp = e.maxHp = 1;
      const id = `n:${n.id}`;
      this.state.entities.set(id, e);
      this.entities.set(id, e);
      this.npcIds.push(id);
    }
    this.metrics = new TickMetrics(this.data.config.server.tickBudgetMs.zone);
    this.patchMetrics = new TickMetrics(this.data.config.server.tickBudgetMs.zone);
    const tickMs = 1000 / this.data.config.server.tickRateHz;
    this.patchRate = tickMs;
    this.ratesVersion = this.deps.rates.version;
    this.setSimulationInterval((dt) => this.tick(dt), tickMs);
    liveRooms.add(this);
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

  override async onJoin(client: GameClient) {
    if (!client.auth) return client.leave(4003, "unauthorised"); // onAuth always sets it; defensive
    const { accountId, character } = client.auth;
    // One live connection per account: a newer login kicks the older one.
    const previous = this.byAccount.get(accountId);
    if (previous && previous !== client) {
      previous.send("kicked", { reason: "duplicate_login" });
      previous.leave(4001, "duplicate_login");
    }
    this.byAccount.set(accountId, client);

    const [loaded, equipment] = await Promise.all([
      this.deps.store.loadCharacter(character.id),
      this.deps.store.equipped(character.id),
    ]);
    if (!loaded) return client.leave(4003, "character_missing");
    const player = this.world.addPlayer({
      id: client.sessionId,
      characterId: character.id,
      name: character.name,
      level: loaded.level,
      exp: loaded.exp,
      qi: loaded.qi,
      x: character.x,
      z: character.z,
      facing: character.facing,
      hp: loaded.hp,
      mp: loaded.mp,
      baseStats: loaded.stats,
      equipment,
    });
    const s: Session = { client, player, visible: new Set(), lastSave: Date.now(), itemCooldownUntil: 0 };
    this.sessions.set(client.sessionId, s);
    client.view = new StateView();
    this.syncEntity(player);
    // Everyone's view is refreshed now rather than at the next AOI pass, so arrivals show up immediately.
    for (const other of this.sessions.values()) this.updateAoi(other);
    this.onPlayerJoined(s);
    this.sendMe(s);
    await this.sendInventory(s);
    client.send("rateEvents", this.deps.rates.activeEvents(this.zone.def.id, player.level));
  }

  override async onLeave(client: GameClient) {
    const s = this.sessions.get(client.sessionId);
    this.sessions.delete(client.sessionId);
    const accountId = client.auth?.accountId;
    if (accountId && this.byAccount.get(accountId) === client) this.byAccount.delete(accountId);
    if (!s) return;
    this.world.removePlayer(s.player.id);
    this.state.entities.delete(s.player.id);
    this.entities.delete(s.player.id);
    client.view?.dispose();
    await this.save(s, true);
  }

  override async onDispose() {
    liveRooms.delete(this);
    await Promise.all([...this.sessions.values()].map((s) => this.save(s, true)));
  }

  /** Hook for subclasses / later phases (quests, bot timers). */
  protected onPlayerJoined(_s: Session) {}
  protected onItemUsed(_s: Session, _itemDefId: string) {}
  protected onKill(_s: Session, _m: MonsterEnt) {}
  protected onLeaveSave(_s: Session): Record<string, unknown> {
    return {};
  }

  private save(s: Session, leaving = false) {
    s.lastSave = Date.now();
    const p = s.player;
    void leaving;
    return this.deps.store
      .saveCharacter(p.characterId, {
        x: p.x,
        z: p.z,
        facing: p.facing,
        zoneId: this.zone.def.id,
        level: p.level,
        exp: p.exp,
        qi: p.qi,
        hp: p.dead ? 1 : p.hp,
        mp: p.mp,
      })
      .catch((err) => this.deps.log?.("save failed", { characterId: p.characterId, err: String(err) }));
  }

  private async refreshEquipment(s: Session) {
    const eq = await this.deps.store.equipped(s.player.characterId);
    this.world.setEquipment(s.player.id, eq);
    this.syncEntity(s.player);
    await this.sendInventory(s);
  }

  async sendInventory(s: Session) {
    const inv = await this.deps.store.inventory(s.player.characterId);
    s.client.send("inventory", inv);
  }

  sendMe(s: Session) {
    const p = s.player;
    p.dirty = false;
    s.client.send("me", {
      id: p.id,
      level: p.level,
      exp: p.exp,
      expToNext: this.world.expToNext(p),
      qi: p.qi,
      hp: Math.floor(p.hp),
      maxHp: p.stats.maxHp,
      mp: Math.floor(p.mp),
      maxMp: p.stats.maxMp,
      stats: {
        atk: p.stats.atk,
        matk: p.stats.matk,
        def: p.stats.def,
        mdef: p.stats.mdef,
        hit: p.stats.hit,
        eva: p.stats.eva,
        crit: p.stats.crit,
      },
      speed: this.data.config.movement.walkSpeed * p.stats.speedMul,
      dead: p.dead,
      respawnAt: p.dead ? p.deadAt + this.data.config.combat.respawnMs : 0,
    });
  }

  // ───────────────────────────── tick ─────────────────────────────

  private tick(dtMs: number) {
    const start = performance.now();
    const now = Date.now();
    this.world.tick(dtMs, now);
    this.handleEvents(this.world.events);
    this.world.events = [];
    for (const p of this.world.players.values()) this.syncEntity(p);
    for (const m of this.world.monsters.values()) this.syncEntity(m);

    if (now - this.lastAoi >= this.data.config.combat.aoiUpdateMs) {
      this.lastAoi = now;
      for (const s of this.sessions.values()) this.updateAoi(s);
    }
    // Rate events edited while the room runs reach every client without a reconnect (GAME_SPEC 3.9).
    if (this.deps.rates.version !== this.ratesVersion) {
      this.ratesVersion = this.deps.rates.version;
      for (const s of this.sessions.values())
        s.client.send("rateEvents", this.deps.rates.activeEvents(this.zone.def.id, s.player.level));
    }
    const persistMs = this.data.config.server.persistIntervalSeconds * 1000;
    for (const s of this.sessions.values()) {
      if (s.player.dirty) this.sendMe(s);
      // Kept in memory, saved every 60 s and on leave (GAME_SPEC 2.6). Not awaited.
      if (now - s.lastSave >= persistMs) void this.save(s);
    }
    this.metrics.record(performance.now() - start);
  }

  private syncEntity(ent: Ent) {
    let e = this.entities.get(ent.id);
    if (!e) {
      e = new Entity();
      e.kind = ent.kind;
      e.defId = ent.kind === "monster" ? ent.def.id : "";
      e.name = ent.kind === "monster" ? ent.def.name.en : ent.name;
      this.entities.set(ent.id, e);
      this.state.entities.set(ent.id, e);
    }
    const x = Math.round(ent.x * 100) / 100;
    const z = Math.round(ent.z * 100) / 100;
    const facing = Math.round(ent.facing * 100) / 100;
    const moving = ent.path !== null || ent.dirX !== 0 || ent.dirZ !== 0;
    const level = ent.kind === "monster" ? ent.def.level : ent.level;
    const hp = Math.ceil(ent.hp);
    const maxHp = ent.kind === "monster" ? ent.def.hp : ent.stats.maxHp;
    const dead = ent.kind === "monster" ? ent.state === "dead" : ent.dead;
    const weapon = ent.kind === "player" ? ent.weapon.model : "";
    const action = ent.actionSeq & 0xffff;
    const targetId = ent.targetId ?? "";
    // Only assign what changed, so unchanged fields cost nothing in the patch.
    if (e.x !== x) e.x = x;
    if (e.z !== z) e.z = z;
    if (e.facing !== facing) e.facing = facing;
    if (e.moving !== moving) e.moving = moving;
    if (e.level !== level) e.level = level;
    if (e.hp !== hp) e.hp = hp;
    if (e.maxHp !== maxHp) e.maxHp = maxHp;
    if (e.dead !== dead) e.dead = dead;
    if (e.weapon !== weapon) e.weapon = weapon;
    if (e.action !== action) e.action = action;
    if (e.targetId !== targetId) e.targetId = targetId;
  }

  /** AOI: each client sees entities within aoiRadius (GAME_SPEC 2.6), via its own StateView. */
  private updateAoi(s: Session) {
    const view = s.client.view;
    if (!view) return;
    const r = this.data.config.combat.aoiRadius;
    const near = new Set<string>([s.player.id]);
    for (const e of this.world.hash.query(s.player.x, s.player.z, r)) near.add(e.id);
    for (const id of this.npcIds) {
      const n = this.entities.get(id)!;
      if (Math.hypot(n.x - s.player.x, n.z - s.player.z) <= r) near.add(id);
    }
    for (const id of s.visible) {
      if (!near.has(id)) {
        const e = this.entities.get(id);
        if (e) view.remove(e);
        s.visible.delete(id);
      }
    }
    for (const id of near) {
      if (!s.visible.has(id)) {
        const e = this.entities.get(id);
        if (e) view.add(e);
        s.visible.add(id);
      }
    }
  }

  private handleEvents(events: WorldEvent[]) {
    if (events.length === 0) return;
    const fx: Extract<WorldEvent, { t: "hit" | "death" }>[] = [];
    for (const ev of events) {
      switch (ev.t) {
        case "hit":
        case "death":
          fx.push(ev);
          break;
        case "kill":
          for (const p of ev.eligible) this.awardLoot(p, ev.monster);
          break;
        case "gain": {
          const s = this.sessions.get(ev.player.id);
          s?.client.send("gain", {
            exp: ev.exp,
            qi: ev.qi,
            levelsGained: ev.levelsGained,
            level: ev.player.level,
          });
          break;
        }
        case "respawn":
          break;
      }
    }
    if (fx.length === 0) return;
    // Combat text only goes to clients that can see the spot.
    const r2 = this.data.config.combat.aoiRadius ** 2;
    for (const s of this.sessions.values()) {
      const mine = fx.filter((e) => (e.x - s.player.x) ** 2 + (e.z - s.player.z) ** 2 <= r2);
      if (mine.length) s.client.send("fx", mine);
    }
  }

  /** Personal loot, rolled on the server for each eligible player (GAME_SPEC 3.8). */
  private awardLoot(p: PlayerEnt, m: MonsterEnt) {
    const s = this.sessions.get(p.id);
    if (s) this.onKill(s, m);
    if (!m.def.dropTable) return;
    const zone = this.zone.def.id;
    const roll = rollDrops(
      this.data.dropTables,
      m.def.dropTable,
      this.deps.rates.multiplier("drop", zone, p.level),
      this.deps.rates.multiplier("silver", zone, p.level),
      Math.random,
    );
    if (roll.silver === 0 && roll.items.length === 0) return;
    const refId = `${this.roomId}:${m.id}:${Date.now()}`;
    void this.deps.store
      .grantLoot(p.characterId, roll, refId)
      .then(async (res) => {
        const live = this.sessions.get(p.id);
        if (!live) return;
        live.client.send("loot", res);
        await this.sendInventory(live);
      })
      .catch((err) => this.deps.log?.("loot failed", { characterId: p.characterId, err: String(err) }));
  }

  override broadcastPatch() {
    const t0 = performance.now();
    const r = super.broadcastPatch();
    this.patchMetrics?.record(performance.now() - t0);
    return r;
  }

  tickMetrics() {
    return this.metrics.snapshot();
  }

  get playerCount() {
    return this.sessions.size;
  }
}
