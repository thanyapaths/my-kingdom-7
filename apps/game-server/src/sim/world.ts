import {
  applyExp,
  computeDamage,
  deriveStats,
  emptyBonuses,
  expToNext,
  hitChance,
  normaliseIntent,
  qiFromKill,
  randRange,
  stepMovement,
  type DerivedStats,
  type GameData,
  type ItemDef,
  type MonsterDef,
  type NavGrid,
  type RateKey,
  type Rng,
  type SpawnsFile,
  type StatBlock,
  type StatBonuses,
} from "@mk7/shared";
import { Pathfinder, type Waypoint } from "./pathfind.ts";
import { SpatialHash } from "./spatialHash.ts";

export interface EquippedItem {
  slot: string;
  def: ItemDef;
}

export interface PlayerInit {
  id: string;
  characterId: string;
  name: string;
  level: number;
  exp: number;
  qi: number;
  x: number;
  z: number;
  facing: number;
  hp: number | null;
  mp: number | null;
  baseStats: StatBlock;
  equipment: EquippedItem[];
}

interface Mover {
  x: number;
  z: number;
  facing: number;
  dirX: number;
  dirZ: number;
  path: Waypoint[] | null;
  /** Last time a path was requested while chasing (throttles re-pathing). */
  lastPathAt: number;
  pathGoal: Waypoint | null;
  /** Queued path request, served within the per-tick expansion budget. */
  wantPath: Waypoint | null;
  /** Consecutive failed path requests (unreachable target). */
  pathFails: number;
  gone?: boolean;
}

export interface PlayerEnt extends Mover {
  kind: "player";
  id: string;
  characterId: string;
  name: string;
  level: number;
  exp: number;
  qi: number;
  hp: number;
  mp: number;
  baseStats: StatBlock;
  equipment: EquippedItem[];
  stats: DerivedStats;
  bonuses: StatBonuses;
  weapon: { range: number; intervalMs: number; magic: boolean; model: string };
  targetId: string | null;
  nextAttackAt: number;
  lastCombatAt: number;
  dead: boolean;
  deadAt: number;
  /** Incremented on every attack so clients can play the swing animation. */
  actionSeq: number;
  /** Multiplier on EXP/qi gains (0.8 while the bot is active — GAME_SPEC 3.3). */
  gainMultiplier: number;
  /** Set whenever something the owner's HUD shows (hp, exp, qi, level …) changed. */
  dirty: boolean;
}

export type MonsterState = "sleep" | "idle" | "wander" | "chase" | "return" | "dead";

export interface MonsterEnt extends Mover {
  kind: "monster";
  id: string;
  def: MonsterDef;
  spawnId: string;
  homeX: number;
  homeZ: number;
  spawnRadius: number;
  hp: number;
  state: MonsterState;
  targetId: string | null;
  nextAttackAt: number;
  nextThinkAt: number;
  nextSpecialAt: number;
  nextAggroAt: number;
  respawnAt: number;
  lastHitAt: number;
  /** characterId → damage dealt, for loot eligibility (GAME_SPEC 3.8). */
  damageBy: Map<string, number>;
  actionSeq: number;
}

export type Ent = PlayerEnt | MonsterEnt;

export type WorldEvent =
  | { t: "hit"; src: string; dst: string; dmg: number; crit: boolean; miss: boolean; x: number; z: number }
  | { t: "death"; id: string; x: number; z: number }
  | { t: "kill"; monster: MonsterEnt; eligible: PlayerEnt[] }
  | { t: "gain"; player: PlayerEnt; exp: number; qi: number; levelsGained: number }
  | { t: "respawn"; id: string };

export interface WorldOptions {
  zoneId: string;
  grid: NavGrid;
  spawnPoint: Waypoint;
  data: GameData;
  spawns: SpawnsFile[string];
  rng: Rng;
  /** Resolved rate multiplier (rates.json × events) for a player — GAME_SPEC 3.9. */
  rate: (key: RateKey, p: PlayerEnt) => number;
}

const UNARMED = { range: 2, intervalMs: 1500, magic: false, model: "" };

/**
 * One zone's simulation: players, monsters, AI, basic combat. Pure TypeScript with no Colyseus dependency so it
 * can be unit tested and load tested directly (GAME_SPEC 2.6). The room feeds it intents and drains `events`.
 */
export class World {
  readonly players = new Map<string, PlayerEnt>();
  readonly monsters = new Map<string, MonsterEnt>();
  readonly hash: SpatialHash<Ent>;
  readonly pathfinder: Pathfinder;
  events: WorldEvent[] = [];
  now = 0;
  private pathQueue: Mover[] = [];
  private readonly cfg;
  private readonly scratch: Ent[] = [];

  constructor(readonly opts: WorldOptions) {
    this.cfg = opts.data.config;
    this.hash = new SpatialHash(this.cfg.combat.spatialCellSize);
    this.pathfinder = new Pathfinder(opts.grid);
  }

  // ───────────────────────────── setup ─────────────────────────────

  spawnMonsters(now: number) {
    this.now = now;
    let n = 0;
    for (const sp of this.opts.spawns) {
      const def = this.opts.data.monsterById.get(sp.monsterId);
      if (!def) continue;
      for (let i = 0; i < sp.count; i++) {
        const m: MonsterEnt = {
          kind: "monster",
          id: `m${++n}`,
          def,
          spawnId: sp.id,
          homeX: sp.x,
          homeZ: sp.z,
          spawnRadius: sp.radius,
          x: sp.x,
          z: sp.z,
          facing: 0,
          dirX: 0,
          dirZ: 0,
          path: null,
          lastPathAt: 0,
          pathGoal: null,
          wantPath: null,
          pathFails: 0,
          hp: def.hp,
          state: "sleep",
          targetId: null,
          nextAttackAt: 0,
          nextThinkAt: now + this.opts.rng() * 1000,
          nextSpecialAt: 0,
          nextAggroAt: 0,
          respawnAt: 0,
          lastHitAt: 0,
          damageBy: new Map(),
          actionSeq: 0,
        };
        if (sp.fixed && sp.count > 1) {
          const a = (i / sp.count) * Math.PI * 2;
          this.place(m, sp.x + Math.cos(a) * sp.radius, sp.z + Math.sin(a) * sp.radius);
        } else if (!sp.fixed) this.placeRandom(m);
        this.monsters.set(m.id, m);
        this.hash.update(m);
      }
    }
  }

  private place(m: MonsterEnt, x: number, z: number) {
    if (this.opts.grid.isWalkable(x, z)) {
      m.x = x;
      m.z = z;
    }
    m.homeX = m.x;
    m.homeZ = m.z;
  }

  private placeRandom(m: MonsterEnt) {
    const sp = this.opts.spawns.find((s) => s.id === m.spawnId)!;
    for (let tries = 0; tries < 20; tries++) {
      const a = this.opts.rng() * Math.PI * 2;
      const r = Math.sqrt(this.opts.rng()) * sp.radius;
      const x = sp.x + Math.cos(a) * r;
      const z = sp.z + Math.sin(a) * r;
      if (this.opts.grid.isWalkable(x, z)) {
        m.x = x;
        m.z = z;
        m.homeX = x;
        m.homeZ = z;
        return;
      }
    }
  }

  addPlayer(init: PlayerInit): PlayerEnt {
    const p: PlayerEnt = {
      kind: "player",
      id: init.id,
      characterId: init.characterId,
      name: init.name,
      level: init.level,
      exp: init.exp,
      qi: init.qi,
      x: init.x,
      z: init.z,
      facing: init.facing,
      dirX: 0,
      dirZ: 0,
      path: null,
      lastPathAt: 0,
      pathGoal: null,
      wantPath: null,
      pathFails: 0,
      hp: 1,
      mp: 1,
      baseStats: init.baseStats,
      equipment: init.equipment,
      stats: undefined as unknown as DerivedStats,
      bonuses: emptyBonuses(),
      weapon: UNARMED,
      targetId: null,
      nextAttackAt: 0,
      lastCombatAt: 0,
      dead: false,
      deadAt: 0,
      actionSeq: 0,
      gainMultiplier: 1,
      dirty: true,
    };
    if (!this.opts.grid.isWalkable(p.x, p.z)) {
      p.x = this.opts.spawnPoint.x;
      p.z = this.opts.spawnPoint.z;
    }
    this.recalc(p);
    p.hp = init.hp === null ? p.stats.maxHp : Math.min(p.stats.maxHp, Math.max(1, init.hp));
    p.mp = init.mp === null ? p.stats.maxMp : Math.min(p.stats.maxMp, Math.max(0, init.mp));
    this.players.set(p.id, p);
    this.hash.update(p);
    return p;
  }

  removePlayer(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    p.gone = true;
    this.hash.remove(p);
    for (const m of this.monsters.values()) if (m.targetId === id) this.disengage(m);
  }

  /** Recompute derived stats after level, equipment or bonus changes. */
  recalc(p: PlayerEnt) {
    const gear = p.equipment.map((e) => e.def.baseStats ?? {});
    p.stats = deriveStats(p.baseStats, p.level, this.opts.data.stats, gear, p.bonuses);
    const w = p.equipment.find((e) => e.slot === "weapon")?.def;
    p.weapon = w
      ? {
          range: w.range ?? UNARMED.range,
          intervalMs: w.attackIntervalMs ?? UNARMED.intervalMs,
          magic: (w.baseStats?.matk ?? 0) > (w.baseStats?.atk ?? 0),
          model: w.model ?? "",
        }
      : UNARMED;
    if (p.stats && p.hp > p.stats.maxHp) p.hp = p.stats.maxHp;
    if (p.stats && p.mp > p.stats.maxMp) p.mp = p.stats.maxMp;
    p.dirty = true;
  }

  setEquipment(id: string, equipment: EquippedItem[]) {
    const p = this.players.get(id);
    if (!p) return;
    p.equipment = equipment;
    this.recalc(p);
  }

  // ───────────────────────────── intents ─────────────────────────────

  /** WASD / stick: a direction. Cancels click-to-move and auto-attack. */
  setMoveIntent(id: string, dx: number, dz: number) {
    const p = this.players.get(id);
    if (!p || p.dead) return;
    const d = normaliseIntent(dx, dz);
    p.dirX = d.dirX;
    p.dirZ = d.dirZ;
    if (d.dirX !== 0 || d.dirZ !== 0) {
      p.path = null;
      p.pathGoal = null;
      p.targetId = null;
    }
  }

  /**
   * Click on the ground: server-side pathfinding on the navgrid. The request is queued and served inside the tick
   * within the expansion budget, so a burst of clicks can never stall the room. Returns false if out of range.
   */
  moveTo(id: string, x: number, z: number): boolean {
    const p = this.players.get(id);
    if (!p || p.dead) return false;
    p.targetId = null;
    p.dirX = 0;
    p.dirZ = 0;
    p.path = null;
    if (Math.hypot(x - p.x, z - p.z) > this.cfg.combat.pathMaxDistance) return false;
    this.queuePath(p, x, z);
    return true;
  }

  /** Click on a monster: walk into range, then auto-attack at the weapon's interval. */
  attack(id: string, targetId: string): boolean {
    const p = this.players.get(id);
    const m = this.monsters.get(targetId);
    if (!p || p.dead || !m || m.state === "dead") return false;
    if (Math.hypot(m.x - p.x, m.z - p.z) > this.cfg.combat.pathMaxDistance) return false;
    p.targetId = targetId;
    p.pathFails = 0;
    p.dirX = 0;
    p.dirZ = 0;
    p.path = null;
    return true;
  }

  stop(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    p.targetId = null;
    p.path = null;
    p.dirX = 0;
    p.dirZ = 0;
  }

  respawn(id: string): boolean {
    const p = this.players.get(id);
    if (!p || !p.dead || this.now - p.deadAt < this.cfg.combat.respawnMs) return false;
    p.dead = false;
    p.hp = Math.max(1, Math.round(p.stats.maxHp * this.cfg.combat.respawnHpPercent));
    p.mp = Math.round(p.stats.maxMp * this.cfg.combat.respawnHpPercent);
    p.x = this.opts.spawnPoint.x;
    p.z = this.opts.spawnPoint.z;
    p.path = null;
    p.dirty = true;
    this.hash.update(p);
    this.events.push({ t: "respawn", id });
    return true;
  }

  // ───────────────────────────── tick ─────────────────────────────

  tick(dtMs: number, now: number) {
    this.now = now;
    this.servePaths();
    const dt = Math.min(dtMs, 200) / 1000;
    for (const p of this.players.values()) this.tickPlayer(p, dt);
    for (const m of this.monsters.values()) this.tickMonster(m, dt);
  }

  private queuePath(e: Mover, tx: number, tz: number) {
    if (!e.wantPath) this.pathQueue.push(e);
    e.wantPath = { x: tx, z: tz };
    e.lastPathAt = this.now;
  }

  /** Serve queued path requests FIFO until this tick's A* expansion budget is spent (GAME_SPEC 2.6). */
  private servePaths() {
    let budget = this.cfg.combat.pathExpansionsPerTick;
    while (this.pathQueue.length > 0 && budget > 0) {
      const e = this.pathQueue.shift()!;
      const goal = e.wantPath;
      e.wantPath = null;
      if (!goal || e.gone) continue;
      e.path = this.pathfinder.find(
        e.x,
        e.z,
        goal.x,
        goal.z,
        Math.min(this.cfg.combat.pathMaxExpansions, budget),
      );
      budget -= Math.max(1, this.pathfinder.lastExpansions);
      e.pathGoal = e.path ? goal : null;
      e.pathFails = e.path ? 0 : e.pathFails + 1;
    }
  }

  /** Advance along the current path. Returns true while still moving. */
  private followPath(e: Mover, speed: number, dt: number): boolean {
    if (!e.path || e.path.length === 0) {
      e.path = null;
      return false;
    }
    let budget = speed * dt;
    while (budget > 0 && e.path.length > 0) {
      const wp = e.path[0]!;
      const dx = wp.x - e.x;
      const dz = wp.z - e.z;
      const d = Math.hypot(dx, dz);
      if (d > 1e-6) e.facing = Math.atan2(dx, dz);
      if (d <= budget) {
        e.x = wp.x;
        e.z = wp.z;
        budget -= d;
        e.path.shift();
      } else {
        const nx = e.x + (dx / d) * budget;
        const nz = e.z + (dz / d) * budget;
        if (!this.opts.grid.isWalkable(nx, nz)) {
          e.path = null; // map changed under us or a rounding edge: stop rather than walk into a wall
          return false;
        }
        e.x = nx;
        e.z = nz;
        budget = 0;
      }
    }
    if (e.path.length === 0) e.path = null;
    return true;
  }

  /** Move toward a moving target: straight line when clear, otherwise a (throttled) path. */
  private approach(e: Mover, tx: number, tz: number, speed: number, dt: number) {
    const grid = this.opts.grid;
    if (grid.isSegmentWalkable(e.x, e.z, tx, tz)) {
      e.path = [{ x: tx, z: tz }];
      e.pathGoal = { x: tx, z: tz };
    } else {
      const stale = !e.pathGoal || Math.hypot(e.pathGoal.x - tx, e.pathGoal.z - tz) > 1.5;
      if ((stale || !e.path) && !e.wantPath && this.now - e.lastPathAt > 500) this.queuePath(e, tx, tz);
    }
    this.followPath(e, speed, dt);
  }

  private tickPlayer(p: PlayerEnt, dt: number) {
    if (p.dead) return;
    const speed = this.cfg.movement.walkSpeed * p.stats.speedMul;
    const x0 = p.x;
    const z0 = p.z;

    if (p.targetId) {
      const m = this.monsters.get(p.targetId);
      if (!m || m.state === "dead" || p.pathFails >= 2) {
        p.targetId = null;
        p.path = null;
      } else {
        const dist = Math.hypot(m.x - p.x, m.z - p.z);
        const reach = p.weapon.range + this.cfg.combat.meleeRangeTolerance;
        if (dist > reach) this.approach(p, m.x, m.z, speed, dt);
        else {
          p.path = null;
          p.facing = Math.atan2(m.x - p.x, m.z - p.z);
          if (this.now >= p.nextAttackAt) this.playerBasicAttack(p, m);
        }
      }
    } else if (p.path) {
      this.followPath(p, speed, dt);
    } else if (p.dirX !== 0 || p.dirZ !== 0) {
      stepMovement(p, dt, speed, this.opts.grid);
    }
    if (p.x !== x0 || p.z !== z0) this.hash.update(p);

    // Out-of-combat regeneration, once per second.
    if (this.now - p.lastCombatAt > this.opts.data.stats.regen.outOfCombatAfterMs) {
      const regen = this.opts.data.stats.regen;
      const before = Math.floor(p.hp) + Math.floor(p.mp) * 1e6;
      p.hp = Math.min(p.stats.maxHp, p.hp + p.stats.maxHp * regen.hpPercentPerSecond * dt);
      p.mp = Math.min(p.stats.maxMp, p.mp + p.stats.maxMp * regen.mpPercentPerSecond * dt);
      if (Math.floor(p.hp) + Math.floor(p.mp) * 1e6 !== before) p.dirty = true;
    }
  }

  private playerBasicAttack(p: PlayerEnt, m: MonsterEnt) {
    p.nextAttackAt = this.now + p.weapon.intervalMs;
    p.actionSeq++;
    this.playerHitMonster(p, m, 1, 0);
  }

  /** Shared by basic attacks and (phase 3) skills. */
  playerHitMonster(p: PlayerEnt, m: MonsterEnt, multiplier: number, ignoreDef: number, critBonus = 0) {
    const stats = this.opts.data.stats;
    p.lastCombatAt = this.now;
    const chance = hitChance(p.stats.hit, m.def.level * 0.5, stats.hitChance.min, stats.hitChance.max);
    if (this.opts.rng() * 100 >= chance) {
      this.events.push({ t: "hit", src: p.id, dst: m.id, dmg: 0, crit: false, miss: true, x: m.x, z: m.z });
      this.provoke(m, p);
      return;
    }
    const r = computeDamage(
      {
        attack: p.weapon.magic ? p.stats.matk : p.stats.atk,
        skillMultiplier: multiplier,
        defense: m.def.def,
        critChancePercent: p.stats.crit + critBonus,
        critDamage: stats.critDamage,
        ignoreDef,
        defMitigation: stats.defMitigation,
        variance: stats.damageVariance,
      },
      this.opts.rng,
    );
    this.damageMonster(m, p, r.damage, r.crit);
  }

  damageMonster(m: MonsterEnt, p: PlayerEnt, dmg: number, crit: boolean) {
    if (m.state === "dead") return;
    const dealt = Math.min(m.hp, dmg);
    m.hp -= dealt;
    m.lastHitAt = this.now;
    m.damageBy.set(p.characterId, (m.damageBy.get(p.characterId) ?? 0) + dealt);
    this.events.push({ t: "hit", src: p.id, dst: m.id, dmg, crit, miss: false, x: m.x, z: m.z });
    if (m.hp <= 0) this.killMonster(m);
    else this.provoke(m, p);
  }

  private provoke(m: MonsterEnt, p: PlayerEnt) {
    if (m.def.behavior === "dummy" || m.state === "dead") return;
    if (m.state !== "chase" || !m.targetId) {
      m.state = "chase";
      m.targetId = p.id;
      m.path = null;
      if (m.def.behavior === "pack" && m.def.assistRadius) {
        for (const e of this.hash.query(m.x, m.z, m.def.assistRadius, this.scratch.splice(0))) {
          if (
            e.kind === "monster" &&
            e.def.id === m.def.id &&
            (e.state === "idle" || e.state === "wander" || e.state === "sleep")
          ) {
            e.state = "chase";
            e.targetId = p.id;
          }
        }
      }
    }
  }

  private killMonster(m: MonsterEnt) {
    m.state = "dead";
    m.hp = 0;
    m.path = null;
    m.targetId = null;
    m.respawnAt = this.now + m.def.respawnMs;
    this.events.push({ t: "death", id: m.id, x: m.x, z: m.z });

    // Loot and EXP go to everyone who dealt ≥10% of max HP and is still in the zone (GAME_SPEC 3.8).
    const share = this.cfg.combat.lootEligibilityDamageShare;
    const eligible: PlayerEnt[] = [];
    for (const p of this.players.values()) {
      const dealt = m.damageBy.get(p.characterId) ?? 0;
      if (dealt >= m.def.hp * share && !p.dead) eligible.push(p);
    }
    m.damageBy.clear();
    for (const p of eligible) {
      const exp = m.def.exp * this.opts.rate("exp", p) * p.gainMultiplier;
      const qi = qiFromKill(m.def.level, m.def.qiRate, this.opts.rate("qi", p) * p.gainMultiplier);
      this.grant(p, exp, qi);
    }
    if (eligible.length > 0) this.events.push({ t: "kill", monster: m, eligible });
  }

  /** Add EXP/qi with level-ups (EXP is per character, so not a ledger currency). */
  grant(p: PlayerEnt, exp: number, qi: number) {
    const r = applyExp({ level: p.level, exp: p.exp }, exp, this.cfg.exp, this.cfg.character.maxLevel);
    p.exp = r.exp;
    p.qi += Math.max(0, Math.floor(qi));
    if (r.levelsGained > 0) {
      p.level = r.level;
      this.recalc(p);
      p.hp = p.stats.maxHp;
      p.mp = p.stats.maxMp;
    }
    p.dirty = true;
    this.events.push({
      t: "gain",
      player: p,
      exp: Math.floor(exp),
      qi: Math.floor(qi),
      levelsGained: r.levelsGained,
    });
  }

  expToNext(p: PlayerEnt) {
    return p.level >= this.cfg.character.maxLevel ? 0 : expToNext(p.level, this.cfg.exp);
  }

  // ───────────────────────────── monsters ─────────────────────────────

  private disengage(m: MonsterEnt) {
    m.targetId = null;
    m.path = null;
    m.pathFails = 0;
    m.state = "return";
  }

  private nearestPlayer(m: MonsterEnt, radius: number): PlayerEnt | null {
    let best: PlayerEnt | null = null;
    let bestD = Infinity;
    for (const e of this.hash.query(m.x, m.z, radius, this.scratch.splice(0))) {
      if (e.kind !== "player" || e.dead) continue;
      const d = (e.x - m.x) ** 2 + (e.z - m.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  private tickMonster(m: MonsterEnt, dt: number) {
    const x0 = m.x;
    const z0 = m.z;
    switch (m.state) {
      case "dead":
        if (this.now >= m.respawnAt) {
          m.hp = m.def.hp;
          m.state = "sleep";
          if (!this.opts.spawns.find((s) => s.id === m.spawnId)?.fixed) this.placeRandom(m);
          else {
            m.x = m.homeX;
            m.z = m.homeZ;
          }
          this.events.push({ t: "respawn", id: m.id });
        }
        break;
      case "sleep":
        // Sleeping monsters cost one spatial query per second (GAME_SPEC 2.6 "AI หลับ").
        if (this.now >= m.nextThinkAt) {
          m.nextThinkAt = this.now + 1000;
          if (this.nearestPlayer(m, this.cfg.combat.wakeRadius)) m.state = "idle";
        }
        break;
      case "idle":
      case "wander":
        this.tickPeaceful(m, dt);
        break;
      case "chase":
        this.tickChase(m, dt);
        break;
      case "return":
        if (!m.path && !m.wantPath && this.now - m.lastPathAt > 500) this.queuePath(m, m.homeX, m.homeZ);
        if (
          !this.followPath(m, m.def.moveSpeed * 1.5, dt) &&
          Math.hypot(m.x - m.homeX, m.z - m.homeZ) < 1.5
        ) {
          m.state = "idle";
          m.hp = m.def.hp;
          m.damageBy.clear();
          m.pathFails = 0;
        } else if (m.pathFails >= 2 || (!m.path && this.now - m.lastPathAt > 5000)) {
          // Unreachable home: snap back rather than get stuck forever.
          m.x = m.homeX;
          m.z = m.homeZ;
          m.path = null;
          m.pathFails = 0;
        }
        break;
    }
    // Dummies heal after a few seconds without being hit.
    if (
      m.def.behavior === "dummy" &&
      m.state !== "dead" &&
      m.hp < m.def.hp &&
      this.now - m.lastHitAt > 5000
    ) {
      m.hp = m.def.hp;
      m.damageBy.clear();
    }
    if (m.x !== x0 || m.z !== z0) this.hash.update(m);
  }

  private tickPeaceful(m: MonsterEnt, dt: number) {
    if (m.def.behavior === "dummy") return;
    if (this.now >= m.nextThinkAt) {
      const [lo, hi] = this.cfg.combat.monsterWanderIntervalMs;
      m.nextThinkAt = this.now + randRange(this.opts.rng, lo!, hi!);
      if ((m.def.behavior === "aggressive" || m.def.behavior === "pack") && m.def.aggroRadius > 0) {
        const p = this.nearestPlayer(m, m.def.aggroRadius);
        if (p) {
          this.provoke(m, p);
          return;
        }
      }
      if (!this.nearestPlayer(m, this.cfg.combat.wakeRadius)) {
        m.state = "sleep";
        m.path = null;
        return;
      }
      // Wander a short distance around home.
      const a = this.opts.rng() * Math.PI * 2;
      const r = this.opts.rng() * Math.min(5, m.spawnRadius);
      const tx = m.homeX + Math.cos(a) * r;
      const tz = m.homeZ + Math.sin(a) * r;
      if (this.opts.grid.isSegmentWalkable(m.x, m.z, tx, tz)) {
        m.path = [{ x: tx, z: tz }];
        m.state = "wander";
      }
    }
    // Aggressive monsters notice players between think ticks too (cheap: radius is small).
    if (
      (m.def.behavior === "aggressive" || m.def.behavior === "pack") &&
      m.def.aggroRadius > 0 &&
      this.now >= m.nextAggroAt
    ) {
      m.nextAggroAt = this.now + 250;
      const p = this.nearestPlayer(m, m.def.aggroRadius);
      if (p) return this.provoke(m, p);
    }
    if (m.state === "wander" && !this.followPath(m, m.def.moveSpeed * 0.5, dt)) m.state = "idle";
  }

  private tickChase(m: MonsterEnt, dt: number) {
    const p = m.targetId ? this.players.get(m.targetId) : undefined;
    if (!p || p.dead || m.pathFails >= 2 || Math.hypot(m.x - m.homeX, m.z - m.homeZ) > m.def.leashRadius) {
      this.disengage(m);
      return;
    }
    const dist = Math.hypot(p.x - m.x, p.z - m.z);
    if (dist > m.def.attackRange + this.cfg.combat.meleeRangeTolerance * 0.5) {
      this.approach(m, p.x, p.z, m.def.moveSpeed, dt);
      return;
    }
    m.path = null;
    m.facing = Math.atan2(p.x - m.x, p.z - m.z);
    if (m.def.special && this.now >= m.nextSpecialAt) {
      m.nextSpecialAt = this.now + m.def.special.everyMs;
      m.actionSeq++;
      for (const e of this.hash.query(m.x, m.z, m.def.special.radius, this.scratch.splice(0))) {
        if (e.kind === "player" && !e.dead) this.monsterHitPlayer(m, e, m.def.special.multiplier);
      }
      m.nextAttackAt = this.now + m.def.attackIntervalMs;
      return;
    }
    if (this.now >= m.nextAttackAt) {
      m.nextAttackAt = this.now + m.def.attackIntervalMs;
      m.actionSeq++;
      this.monsterHitPlayer(m, p, 1);
    }
  }

  private monsterHitPlayer(m: MonsterEnt, p: PlayerEnt, multiplier: number) {
    const stats = this.opts.data.stats;
    p.lastCombatAt = this.now;
    const chance = hitChance(90 + m.def.level, p.stats.eva, stats.hitChance.min, stats.hitChance.max);
    if (this.opts.rng() * 100 >= chance) {
      this.events.push({ t: "hit", src: m.id, dst: p.id, dmg: 0, crit: false, miss: true, x: p.x, z: p.z });
      return;
    }
    const r = computeDamage(
      {
        attack: m.def.atk,
        skillMultiplier: multiplier,
        defense: p.stats.def,
        critChancePercent: 5,
        critDamage: stats.critDamage,
        defMitigation: stats.defMitigation,
        variance: stats.damageVariance,
      },
      this.opts.rng,
    );
    this.damagePlayer(p, r.damage, r.crit, m.id);
  }

  damagePlayer(p: PlayerEnt, dmg: number, crit: boolean, src: string) {
    if (p.dead) return;
    p.hp = Math.max(0, p.hp - dmg);
    p.dirty = true;
    this.events.push({ t: "hit", src, dst: p.id, dmg, crit, miss: false, x: p.x, z: p.z });
    if (p.hp <= 0) {
      p.dead = true;
      p.deadAt = this.now;
      p.targetId = null;
      p.path = null;
      p.dirX = 0;
      p.dirZ = 0;
      this.events.push({ t: "death", id: p.id, x: p.x, z: p.z });
      // TODO(GAME_SPEC 13): death penalty (EXP loss / durability) is undecided.
    }
  }
}
