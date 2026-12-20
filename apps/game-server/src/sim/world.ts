import {
  applyExp,
  computeDamage,
  deriveStats,
  emptyBonuses,
  expToNext,
  hasDeviation,
  hitChance,
  normaliseIntent,
  pathModifier,
  qiFromKill,
  randRange,
  stepMovement,
  type BuffSpec,
  type BuffStat,
  type ComboDef,
  type DerivedStats,
  type GameData,
  type ItemDef,
  type MonsterDef,
  type NavGrid,
  type RateKey,
  type Rng,
  type SkillDef,
  type SpawnsFile,
  type StanceId,
  type StatBlock,
  type StatBonuses,
  type GearContribution, // phase 5: equipment
} from "@mk7/shared";
import { Pathfinder, type Waypoint } from "./pathfind.ts";
import { SpatialHash } from "./spatialHash.ts";

export interface EquippedItem {
  slot: string;
  def: ItemDef;
  /** Phase 5: equipment — enhanced main stats and option bonuses (absent = the item's base stats only). */
  gear?: GearContribution;
  /** Phase 5: equipment — enhancement level (+10 makes the weapon glow). */
  enhance?: number;
}

/** A skill the character knows (GAME_SPEC 4.4). `usable` is false for skills of a school they resigned from. */
export interface KnownSkillState {
  level: number;
  enlightened: boolean;
  usable: boolean;
}

/** A timed effect on a player or monster (skill buffs/debuffs, GAME_SPEC 4.4–4.5). */
export interface Buff {
  /** `<skillId>:<stat>`: recasting the same skill refreshes its buff instead of stacking it. */
  key: string;
  stat: BuffStat;
  value: number;
  until: number;
  /** For bleed/regen: when the next once-per-second tick happens. */
  nextTickAt: number;
  /** Entity that applied it (bleed kill credit). */
  srcId: string | null;
}

/** Combat modifiers derived from meridians, stance and buffs; recomputed only when one of those changes. */
export interface PlayerMods {
  /** Incoming damage multiplier. */
  damageTaken: number;
  reflect: number;
  critDamageBonus: number;
  qiGain: number;
  stunned: boolean;
}

export interface MonsterMods {
  atkMul: number;
  defMul: number;
  speedMul: number;
  damageTakenMul: number;
  stunned: boolean;
}

export interface PlayerProgress {
  skills?: Map<string, KnownSkillState>;
  mainPath?: string | null;
  subPath?: string | null;
  stance?: StanceId;
  /** meridianId → points opened. */
  meridians?: Map<string, number>;
}

export type SkillResult = { ok: true; combo: string | null } | { ok: false; code: string };

export interface PlayerInit extends PlayerProgress {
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
  /** `glow`: phase 5 — the weapon is enhanced to enhance.json glowLevel (+10). */
  weapon: { range: number; intervalMs: number; magic: boolean; model: string; glow?: boolean };
  targetId: string | null;
  nextAttackAt: number;
  lastCombatAt: number;
  dead: boolean;
  deadAt: number;
  /** Incremented on every attack so clients can play the swing animation. */
  actionSeq: number;
  /** Multiplier on EXP/qi gains (0.8 while the bot is active — GAME_SPEC 3.3). */
  gainMultiplier: number;
  /** Phase 6: court — season buff from favour rewards (marriage, GAME_SPEC 7.3), percent by stat. */
  courtBuff?: Partial<Record<"hp" | "atk" | "matk" | "def", number>>;
  /** Set whenever something the owner's HUD shows (hp, exp, qi, level …) changed. */
  dirty: boolean;
  skills: Map<string, KnownSkillState>;
  /** skillId → epoch ms when it can be used again. */
  cooldowns: Map<string, number>;
  /** School signature skill borrowed on the trial ground (tutorial lesson 9). */
  trial: { skillId: string; until: number } | null;
  mainPath: string | null;
  subPath: string | null;
  /** ธาตุไฟเข้าแทรก: clashing main/sub paths (+damage, HP drain in combat). */
  deviation: boolean;
  nextDeviationAt: number;
  stance: StanceId;
  stanceReadyAt: number;
  meridians: Map<string, number>;
  buffs: Buff[];
  mods: PlayerMods;
  /** Recent casts for combo detection (oldest first). */
  combo: { skillId: string; at: number }[];
  /** The horse being ridden (item def id, client model and speed bonus), or null on foot. */
  mount: PlayerMount | null;
}

/** A ridden mount: from the item's `mount` block (GAME_SPEC 9.4). */
export interface PlayerMount {
  itemId: string;
  model: string;
  speedPercent: number;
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
  buffs: Buff[];
  mods: MonsterMods;
}

export type Ent = PlayerEnt | MonsterEnt;

export type WorldEvent =
  | { t: "hit"; src: string; dst: string; dmg: number; crit: boolean; miss: boolean; x: number; z: number }
  | { t: "death"; id: string; x: number; z: number }
  | { t: "kill"; monster: MonsterEnt; eligible: PlayerEnt[] }
  | { t: "gain"; player: PlayerEnt; exp: number; qi: number; levelsGained: number }
  | { t: "respawn"; id: string }
  | {
      t: "skill";
      src: string;
      skillId: string;
      targetId?: string;
      x: number;
      z: number;
      combo?: string;
    }
  | { t: "buff"; id: string; stat: BuffStat; durationMs: number; x: number; z: number }
  | { t: "heal"; id: string; amount: number; x: number; z: number }
  /** The player's skill list changed on its own (trial skill expired): resend "skills". */
  | { t: "skills"; player: PlayerEnt };

export interface WorldOptions {
  zoneId: string;
  grid: NavGrid;
  spawnPoint: Waypoint;
  data: GameData;
  spawns: SpawnsFile[string];
  rng: Rng;
  /** Resolved rate multiplier (rates.json × events) for a player — GAME_SPEC 3.9. */
  rate: (key: RateKey, p: PlayerEnt) => number;
  /** Named circular areas from the zone meta (e.g. the trial ground). */
  areas?: { id: string; x: number; z: number; radius: number }[];
  /** Server-clock hour (0–23) for time-of-day path bonuses; defaults to the bot timezone (GAME_SPEC 4.5 ยักษา). */
  hourOf?: (now: number) => number;
}

const UNARMED = { range: 2, intervalMs: 1500, magic: false, model: "" };
/** Buff stats that change derived stats or modifiers (bleed/regen only tick). */
const STAT_BUFFS = new Set<BuffStat>([
  "damageTaken",
  "speed",
  "atk",
  "def",
  "slow",
  "stun",
  "reflect",
  "evasion",
  "crit",
]);
const noMonsterMods = (): MonsterMods => ({
  atkMul: 1,
  defMul: 1,
  speedMul: 1,
  damageTakenMul: 1,
  stunned: false,
});

/** Meridian bonuses (GAME_SPEC 4.4) as stat bonuses + extra modifiers. Keys come from meridians.json. */
export function meridianStatBonuses(
  data: GameData,
  opened: ReadonlyMap<string, number>,
): { bonuses: StatBonuses; critDamage: number; damageTaken: number; qiGain: number } {
  const bonuses = emptyBonuses();
  let critDamage = 0;
  let damageTaken = 0;
  let qiGain = 0;
  const flatKeys = new Set([
    "str",
    "agi",
    "int",
    "vit",
    "spi",
    "hp",
    "mp",
    "atk",
    "matk",
    "def",
    "mdef",
    "crit",
  ]);
  const pctKeys = new Set(["hp", "mp", "atk", "matk", "def"]);
  const add = (k: string, v: number) => {
    if (k.endsWith("Percent") && pctKeys.has(k.slice(0, -7))) {
      const key = k.slice(0, -7) as keyof StatBonuses["percent"];
      bonuses.percent[key] = (bonuses.percent[key] ?? 0) + v;
    } else if (flatKeys.has(k)) {
      const key = k as keyof StatBonuses["flat"];
      bonuses.flat[key] = (bonuses.flat[key] ?? 0) + v;
    } else if (k === "critDamage") critDamage += v;
    else if (k === "damageTaken") damageTaken += v;
    else if (k === "qiGain") qiGain += v;
  };
  for (const m of data.meridians.meridians) {
    const n = opened.get(m.id) ?? 0;
    if (n <= 0) continue;
    for (const [k, v] of Object.entries(m.perPoint)) add(k, v * n);
    if (n >= data.meridians.points) for (const [k, v] of Object.entries(m.lineBonus)) add(k, v);
  }
  return { bonuses, critDamage, damageTaken, qiGain };
}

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
  /** Combos indexed by their finishing skill. */
  private readonly combosByLast = new Map<string, ComboDef[]>();
  private readonly hourOf: (now: number) => number;
  private hourCache = { at: -Infinity, hour: 12 };
  // ── phase 5: followers ──
  /** Followers monsters can fight (sim/followerAi.ts). Null in zones without followers. */
  followerTargets: FollowerTargets | null = null;
  // ── end phase 5: followers ──

  constructor(readonly opts: WorldOptions) {
    this.cfg = opts.data.config;
    this.hash = new SpatialHash(this.cfg.combat.spatialCellSize);
    this.pathfinder = new Pathfinder(opts.grid);
    for (const c of opts.data.combos) {
      const last = c.sequence.at(-1)!;
      this.combosByLast.set(last, [...(this.combosByLast.get(last) ?? []), c]);
    }
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: opts.data.bot.timezone,
      hour: "numeric",
      hourCycle: "h23",
    });
    this.hourOf = opts.hourOf ?? ((now) => Number(fmt.format(new Date(now))));
  }

  /** Server hour, recomputed at most once a minute (Intl formatting is too slow for every hit). */
  private serverHour(): number {
    if (this.now - this.hourCache.at > 60_000 || this.now < this.hourCache.at) {
      this.hourCache = { at: this.now, hour: this.hourOf(this.now) };
    }
    return this.hourCache.hour;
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
          buffs: [],
          mods: noMonsterMods(),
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
      skills: init.skills ?? new Map(),
      cooldowns: new Map(),
      trial: null,
      mainPath: init.mainPath ?? null,
      subPath: init.subPath ?? null,
      deviation: false,
      nextDeviationAt: 0,
      stance: init.stance ?? "balanced",
      stanceReadyAt: 0,
      meridians: init.meridians ?? new Map(),
      buffs: [],
      mods: { damageTaken: 1, reflect: 0, critDamageBonus: 0, qiGain: 0, stunned: false },
      combo: [],
      mount: null,
    };
    p.deviation = hasDeviation(this.opts.data.paths, p.mainPath, p.subPath);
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

  /**
   * Recompute derived stats after level, equipment, meridian, stance or buff changes.
   * Bonuses = meridians + stance + active buffs (GAME_SPEC 4.4–4.5); called on change only, never per tick.
   */
  recalc(p: PlayerEnt) {
    const gear = p.equipment.map((e) => e.gear?.stats ?? e.def.baseStats ?? {});
    const mer = meridianStatBonuses(this.opts.data, p.meridians);
    const b = mer.bonuses;
    // phase 5: equipment — option lines (flat, percent and qi gain).
    let gearQiGain = 0;
    for (const e of p.equipment) {
      if (!e.gear) continue;
      for (const [k, v] of Object.entries(e.gear.flat) as [keyof StatBonuses["flat"], number][])
        b.flat[k] = (b.flat[k] ?? 0) + v;
      for (const [k, v] of Object.entries(e.gear.percent) as [keyof StatBonuses["percent"], number][])
        b.percent[k] = (b.percent[k] ?? 0) + v;
      gearQiGain += e.gear.qiGain;
    }
    const pct = (k: keyof StatBonuses["percent"], v: number) => (b.percent[k] = (b.percent[k] ?? 0) + v);
    // Riding adds the mount's speed bonus on top of AGI, stance and buffs.
    let speed = p.mount?.speedPercent ?? 0;
    let eva = 0;
    const mods: PlayerMods = {
      damageTaken: 1 + mer.damageTaken,
      reflect: 0,
      critDamageBonus: mer.critDamage,
      qiGain: mer.qiGain + gearQiGain,
      stunned: false,
    };
    const stance = this.opts.data.stances.stances.find((x) => x.id === p.stance)?.modifiers;
    if (stance) {
      if (stance.atkPercent) pct("atk", stance.atkPercent);
      if (stance.defPercent) pct("def", stance.defPercent);
      speed += stance.speedPercent ?? 0;
      mods.reflect += stance.reflect ?? 0;
    }
    for (const buff of p.buffs) {
      switch (buff.stat) {
        case "atk":
          pct("atk", buff.value);
          pct("matk", buff.value);
          break;
        case "def":
          pct("def", buff.value);
          break;
        case "crit":
          b.flat.crit = (b.flat.crit ?? 0) + buff.value;
          break;
        case "speed":
          speed += buff.value;
          break;
        case "slow":
          speed -= buff.value;
          break;
        case "evasion":
          eva += buff.value;
          break;
        case "damageTaken":
          mods.damageTaken += buff.value;
          break;
        case "reflect":
          mods.reflect += buff.value;
          break;
        case "stun":
          mods.stunned = true;
          break;
        default:
          break;
      }
    }
    // ── phase 6: court season buff ──
    for (const [k, v] of Object.entries(p.courtBuff ?? {}) as ["hp" | "atk" | "matk" | "def", number][])
      pct(k, v);
    // ── end phase 6 ──
    mods.damageTaken = Math.max(0, mods.damageTaken);
    p.bonuses = b;
    p.mods = mods;
    p.stats = deriveStats(p.baseStats, p.level, this.opts.data.stats, gear, b);
    p.stats.speedMul *= Math.max(0.1, 1 + speed);
    p.stats.eva += eva;
    const worn = p.equipment.find((e) => e.slot === "weapon");
    const w = worn?.def;
    p.weapon = w
      ? {
          range: w.range ?? UNARMED.range,
          intervalMs: w.attackIntervalMs ?? UNARMED.intervalMs,
          magic: (w.baseStats?.matk ?? 0) > (w.baseStats?.atk ?? 0),
          model: w.model ?? "",
          glow: (worn?.enhance ?? 0) >= this.opts.data.enhance.glowLevel, // phase 5: equipment
        }
      : UNARMED;
    if (p.stats && p.hp > p.stats.maxHp) p.hp = p.stats.maxHp;
    if (p.stats && p.mp > p.stats.maxMp) p.mp = p.stats.maxMp;
    p.dirty = true;
  }

  /** Phase 6: court — set the season buff (marriage reward) and recompute stats. */
  setCourtBuff(id: string, buff: PlayerEnt["courtBuff"]) {
    const p = this.players.get(id);
    if (!p) return;
    p.courtBuff = buff && Object.keys(buff).length ? { ...buff } : undefined;
    this.recalc(p);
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

  // ───────────────────────────── mounts ─────────────────────────────

  /**
   * Get on a horse. Refused while dead, stunned or in combat (attacked or attacking in the last inCombatMs).
   * Returns an error code or null.
   */
  mount(id: string, mount: PlayerMount): string | null {
    const p = this.players.get(id);
    if (!p || p.dead) return "dead";
    if (p.mods.stunned) return "stunned";
    if (this.now - p.lastCombatAt < this.cfg.combat.inCombatMs) return "mount_in_combat";
    p.mount = { ...mount };
    p.dirty = true;
    this.recalc(p);
    return null;
  }

  /** Get off the horse (also when attacking, casting or dying). Returns false if the player was on foot. */
  dismount(id: string): boolean {
    const p = this.players.get(id);
    if (!p?.mount) return false;
    p.mount = null;
    p.dirty = true;
    this.recalc(p);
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

  // ───────────────────────────── skills (phase 3) ─────────────────────────────

  /** Apply a fresh progression snapshot (after studying, joining a school, choosing a path …). */
  setProgress(id: string, prog: PlayerProgress) {
    const p = this.players.get(id);
    if (!p) return;
    if (prog.skills) p.skills = prog.skills;
    if (prog.mainPath !== undefined) p.mainPath = prog.mainPath;
    if (prog.subPath !== undefined) p.subPath = prog.subPath;
    if (prog.stance) p.stance = prog.stance;
    if (prog.meridians) p.meridians = prog.meridians;
    p.deviation = hasDeviation(this.opts.data.paths, p.mainPath, p.subPath);
    this.recalc(p);
  }

  setBaseStats(id: string, stats: StatBlock) {
    const p = this.players.get(id);
    if (!p) return;
    p.baseStats = stats;
    this.recalc(p);
  }

  inArea(e: { x: number; z: number }, areaId: string): boolean {
    const a = this.opts.areas?.find((x) => x.id === areaId);
    return !!a && Math.hypot(e.x - a.x, e.z - a.z) <= a.radius;
  }

  /** Lend a school's signature skill for a while (trial ground, tutorial lesson 9). */
  grantTrialSkill(id: string, skillId: string, durationMs: number): boolean {
    const p = this.players.get(id);
    if (!p || !this.opts.data.skillById.has(skillId)) return false;
    p.trial = { skillId, until: this.now + durationMs };
    return true;
  }

  /** ท่วงท่า: switch stance, limited by switchCooldownMs. Returns an error code or null. */
  setStance(id: string, stance: StanceId): string | null {
    const p = this.players.get(id);
    if (!p) return "dead";
    if (p.dead) return "dead";
    if (p.stance === stance) return null;
    if (this.now < p.stanceReadyAt) return "stance_cooldown";
    p.stance = stance;
    p.stanceReadyAt = this.now + this.opts.data.stances.switchCooldownMs;
    this.recalc(p);
    return null;
  }

  /**
   * Cast a skill (GAME_SPEC 0: validated on the server every time). Checks, in order: alive and not stunned, the
   * skill is known and usable (or the active trial skill), active, off cooldown, out-of-combat requirement, MP,
   * then the target (alive, in range). Only then is anything spent or applied.
   */
  useSkill(
    id: string,
    skillId: string,
    target: { targetId?: string; x?: number; z?: number } = {},
  ): SkillResult {
    const p = this.players.get(id);
    if (!p || p.dead) return { ok: false, code: "dead" };
    if (p.mods.stunned) return { ok: false, code: "stunned" };
    const def = this.opts.data.skillById.get(skillId);
    const known = p.skills.get(skillId);
    const trial = p.trial && p.trial.skillId === skillId && this.now < p.trial.until;
    if (!def || (!known && !trial)) return { ok: false, code: "unknown_skill" };
    if (known && !known.usable && !trial) return { ok: false, code: "skill_locked" };
    if (!known && !this.inArea(p, "trial_ground")) return { ok: false, code: "trial_area_only" };
    if (def.type !== "active") return { ok: false, code: "passive_skill" };
    if (this.now < (p.cooldowns.get(skillId) ?? 0)) return { ok: false, code: "skill_cooldown" };
    if (def.requires?.outOfCombat && this.now - p.lastCombatAt < this.cfg.combat.inCombatMs)
      return { ok: false, code: "in_combat" };
    if (p.mp < def.mpCost) return { ok: false, code: "not_enough_mp" };

    const level = Math.min(10, Math.max(1, known?.level ?? 1));
    const enlightened = known?.enlightened ?? false;
    const reach = (def.range === 0 ? p.weapon.range : def.range) + this.cfg.combat.meleeRangeTolerance;
    let targets: MonsterEnt[] = [];
    let main: MonsterEnt | null = null;
    let cx = p.x;
    let cz = p.z;
    if (target.targetId) {
      const m = this.monsters.get(target.targetId);
      if (m && m.state !== "dead") main = m;
    }
    switch (def.target) {
      case "enemy":
        if (!main) return { ok: false, code: "bad_target" };
        if (Math.hypot(main.x - p.x, main.z - p.z) > reach) return { ok: false, code: "out_of_range" };
        targets = [main];
        cx = main.x;
        cz = main.z;
        break;
      case "aoe_target": {
        if (main) {
          cx = main.x;
          cz = main.z;
        } else if (target.x !== undefined && target.z !== undefined && !target.targetId) {
          cx = target.x;
          cz = target.z;
        } else return { ok: false, code: "bad_target" };
        if (Math.hypot(cx - p.x, cz - p.z) > reach) return { ok: false, code: "out_of_range" };
        targets = this.monstersAround(cx, cz, def.radius ?? 0);
        break;
      }
      case "aoe_cone": {
        let dirX = Math.sin(p.facing);
        let dirZ = Math.cos(p.facing);
        const aim =
          main ?? (target.x !== undefined && target.z !== undefined ? { x: target.x, z: target.z } : null);
        if (aim) {
          const d = Math.hypot(aim.x - p.x, aim.z - p.z);
          if (d > 1e-6) {
            dirX = (aim.x - p.x) / d;
            dirZ = (aim.z - p.z) / d;
          }
        }
        p.facing = Math.atan2(dirX, dirZ);
        const cosHalf = Math.cos((this.opts.data.config.skills.coneHalfAngleDeg * Math.PI) / 180);
        const r = Math.max(def.radius ?? 0, def.range);
        targets = this.monstersAround(p.x, p.z, r).filter((m) => {
          const dx = m.x - p.x;
          const dz = m.z - p.z;
          const d = Math.hypot(dx, dz);
          return d < 0.5 || (dx * dirX + dz * dirZ) / d >= cosHalf;
        });
        break;
      }
      case "aoe_self":
        targets = this.monstersAround(p.x, p.z, def.radius ?? 0);
        break;
      case "self":
        break;
    }

    // Everything checks out: spend MP, start the cooldown, then apply.
    if (p.mount) this.dismount(p.id);
    p.mp -= def.mpCost;
    p.cooldowns.set(skillId, this.now + def.cooldownMs);
    p.actionSeq++;
    p.dirty = true;
    if (main && def.target !== "self" && def.target !== "aoe_self")
      p.facing = Math.atan2(main.x - p.x, main.z - p.z);
    const combo = this.detectCombo(p, skillId);
    this.events.push({
      t: "skill",
      src: p.id,
      skillId,
      ...(main ? { targetId: main.id } : {}),
      x: cx,
      z: cz,
      ...(combo ? { combo: combo.id } : {}),
    });

    const enemyBuffs = def.buffs.filter((b) => b.target === "enemy");
    if (enlightened && def.enlightenedEffect?.target === "enemy") enemyBuffs.push(def.enlightenedEffect);
    if (targets.length > 0 || enemyBuffs.length > 0) p.lastCombatAt = this.now;
    for (const m of targets) {
      let landed = true;
      if (def.damage) {
        const mult = def.damage.multiplierByLevel[level - 1]! * (combo?.finisherMultiplier ?? 1);
        landed = this.playerHitMonster(
          p,
          m,
          mult,
          def.ignoreDefPercent ?? 0,
          def.critBonus ?? 0,
          def.damage.kind === "magic",
          def.era, // phase 5: followers — โบนัสพ้องยุค
        );
      } else if (m.state !== "dead") this.provoke(m, p);
      if (!landed || m.state === "dead") continue;
      for (const b of enemyBuffs) this.applyBuff(m, b, skillId, p.id);
    }
    for (const b of def.buffs) if (b.target === "self") this.applyBuff(p, b, skillId, p.id);
    if (enlightened && def.enlightenedEffect?.target === "self")
      this.applyBuff(p, def.enlightenedEffect, skillId, p.id, true);
    if (def.heal) {
      const amount = Math.round(p.stats.maxHp * def.heal.hpPercentByLevel[level - 1]!);
      const before = p.hp;
      p.hp = Math.min(p.stats.maxHp, p.hp + amount);
      this.events.push({ t: "heal", id: p.id, amount: Math.round(p.hp - before), x: p.x, z: p.z });
    }
    return { ok: true, combo: combo?.id ?? null };
  }

  private monstersAround(x: number, z: number, radius: number): MonsterEnt[] {
    const out: MonsterEnt[] = [];
    for (const e of this.hash.query(x, z, radius, this.scratch.splice(0)))
      if (e.kind === "monster" && e.state !== "dead") out.push(e);
    return out;
  }

  /**
   * Combos (combos.json): the cast finishes a combo when the previous casts match the rest of its sequence, each
   * step within windowMs of the one before. The finisher's damage is multiplied; the chain then starts over.
   */
  private detectCombo(p: PlayerEnt, skillId: string): ComboDef | null {
    const now = this.now;
    for (const c of this.combosByLast.get(skillId) ?? []) {
      const need = c.sequence.length - 1;
      if (p.combo.length < need) continue;
      const tail = p.combo.slice(p.combo.length - need);
      let ok = true;
      let prev = now;
      for (let i = need - 1; i >= 0 && ok; i--) {
        ok = tail[i]!.skillId === c.sequence[i] && prev - tail[i]!.at <= c.windowMs;
        prev = tail[i]!.at;
      }
      if (ok) {
        p.combo = [];
        return c;
      }
    }
    p.combo.push({ skillId, at: now });
    if (p.combo.length > this.opts.data.config.skills.comboHistory) p.combo.shift();
    return null;
  }

  /** Apply (or refresh) a timed effect. Stat effects take hold immediately via recalc / monster mods. */
  applyBuff(e: Ent, spec: BuffSpec, skillId: string, srcId: string | null, enlightened = false) {
    const key = `${skillId}:${enlightened ? "e:" : ""}${spec.stat}`;
    const until = this.now + spec.durationMs;
    const existing = e.buffs.find((b) => b.key === key);
    if (existing) {
      existing.value = spec.value;
      existing.until = until;
      existing.srcId = srcId;
    } else
      e.buffs.push({ key, stat: spec.stat, value: spec.value, until, nextTickAt: this.now + 1000, srcId });
    if (STAT_BUFFS.has(spec.stat)) this.refreshMods(e);
    this.events.push({ t: "buff", id: e.id, stat: spec.stat, durationMs: spec.durationMs, x: e.x, z: e.z });
  }

  private refreshMods(e: Ent) {
    if (e.kind === "player") {
      this.recalc(e);
      return;
    }
    const m = noMonsterMods();
    let speed = 0;
    for (const b of e.buffs) {
      if (b.stat === "atk") m.atkMul += b.value;
      else if (b.stat === "def") m.defMul += b.value;
      else if (b.stat === "damageTaken") m.damageTakenMul += b.value;
      else if (b.stat === "speed") speed += b.value;
      else if (b.stat === "slow") speed -= b.value;
      else if (b.stat === "stun") m.stunned = true;
    }
    m.atkMul = Math.max(0, m.atkMul);
    m.defMul = Math.max(0, m.defMul);
    m.damageTakenMul = Math.max(0, m.damageTakenMul);
    m.speedMul = Math.max(0.1, 1 + speed);
    if (m.stunned) {
      e.path = null;
      e.dirX = 0;
      e.dirZ = 0;
    }
    e.mods = m;
  }

  /** Expire buffs and run bleed (value × max HP per second) and regen (value × max HP per second) ticks. */
  private tickBuffs(e: Ent) {
    let changed = false;
    const list = e.buffs;
    for (let i = list.length - 1; i >= 0; i--) {
      const b = list[i]!;
      if (b.stat === "bleed" || b.stat === "regen") {
        while (this.now >= b.nextTickAt && b.nextTickAt <= b.until) {
          b.nextTickAt += 1000;
          const maxHp = e.kind === "player" ? e.stats.maxHp : e.def.hp;
          const amount = Math.max(1, Math.round(maxHp * b.value));
          if (b.stat === "regen" && e.kind === "player") {
            e.hp = Math.min(e.stats.maxHp, e.hp + amount);
            e.dirty = true;
          } else if (b.stat === "bleed") {
            if (e.kind === "monster") {
              const src = b.srcId ? (this.players.get(b.srcId) ?? null) : null;
              this.damageMonster(e, src, amount, false, b.srcId ?? "");
              if (e.state === "dead") return;
            } else {
              this.damagePlayer(e, amount, false, b.srcId ?? "");
              if (e.dead) return;
            }
          }
        }
      }
      if (this.now >= b.until) {
        list.splice(i, 1);
        if (STAT_BUFFS.has(b.stat)) changed = true;
      }
    }
    if (changed) this.refreshMods(e);
  }

  /** ธาตุไฟเข้าแทรก: lose hpLossPercent of max HP every intervalMs while in combat (never below 1 HP). */
  private tickDeviation(p: PlayerEnt, inCombat: boolean) {
    const cfg = this.opts.data.paths.deviation;
    if (!inCombat) {
      p.nextDeviationAt = 0;
      return;
    }
    if (p.nextDeviationAt === 0) p.nextDeviationAt = this.now + cfg.intervalMs;
    else if (this.now >= p.nextDeviationAt) {
      p.nextDeviationAt += cfg.intervalMs;
      p.hp = Math.max(1, p.hp - p.stats.maxHp * cfg.hpLossPercent);
      p.dirty = true;
    }
  }

  /** Skill definition helper for callers that only have an id. */
  skillDef(id: string): SkillDef | undefined {
    return this.opts.data.skillById.get(id);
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
    if (p.buffs.length > 0) {
      this.tickBuffs(p);
      if (p.dead) return;
    }
    if (p.trial && this.now >= p.trial.until) {
      p.trial = null;
      this.events.push({ t: "skills", player: p });
    }
    const inCombat = this.now - p.lastCombatAt < this.cfg.combat.inCombatMs;
    if (p.deviation) this.tickDeviation(p, inCombat);
    const speed = this.cfg.movement.walkSpeed * p.stats.speedMul;
    const x0 = p.x;
    const z0 = p.z;

    if (p.mods.stunned) {
      // Stunned: no movement and no attacks until the stun expires.
    } else if (p.targetId) {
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
    // Riders gallop up to the target and jump down for the first swing.
    if (p.mount) this.dismount(p.id);
    p.nextAttackAt = this.now + p.weapon.intervalMs;
    p.actionSeq++;
    this.playerHitMonster(p, m, 1, 0);
  }

  /** Path effects on this player's outgoing damage. Monsters have no path, so rivalries only apply vs players. */
  playerPathModifier(p: PlayerEnt, defender: PlayerEnt | null = null): number {
    const me = { mainPath: p.mainPath, subPath: p.subPath, hpFraction: p.hp / p.stats.maxHp };
    const them = defender
      ? {
          mainPath: defender.mainPath,
          subPath: defender.subPath,
          hpFraction: defender.hp / defender.stats.maxHp,
        }
      : null;
    return pathModifier(this.opts.data.paths, me, them, this.serverHour());
  }

  /**
   * Shared by basic attacks and skills. `critBonus` is extra crit chance as a fraction (skills.json critBonus 0.2 =
   * +20 percentage points). Returns false on a miss.
   */
  playerHitMonster(
    p: PlayerEnt,
    m: MonsterEnt,
    multiplier: number,
    ignoreDef: number,
    critBonus = 0,
    magic = p.weapon.magic,
    era: string | null = null,
  ): boolean {
    const stats = this.opts.data.stats;
    p.lastCombatAt = this.now;
    const chance = hitChance(p.stats.hit, m.def.level * 0.5, stats.hitChance.min, stats.hitChance.max);
    if (this.opts.rng() * 100 >= chance) {
      this.events.push({ t: "hit", src: p.id, dst: m.id, dmg: 0, crit: false, miss: true, x: m.x, z: m.z });
      this.provoke(m, p);
      return false;
    }
    const r = computeDamage(
      {
        attack: magic ? p.stats.matk : p.stats.atk,
        skillMultiplier: multiplier,
        defense: m.def.def * m.mods.defMul,
        pathModifier: this.playerPathModifier(p),
        // phase 5: followers — GAME_SPEC 4.5 โบนัสพ้องยุค: +5% per deployed general of the skill's era.
        eraBonus:
          era && this.followerTargets
            ? 1 + this.opts.data.paths.eraBonusPerGeneral * this.followerTargets.generalsOfEra(p.id, era)
            : 1,
        critChancePercent: p.stats.crit + critBonus * 100,
        critDamage: stats.critDamage,
        critDamageBonus: p.mods.critDamageBonus,
        ignoreDef,
        defMitigation: stats.defMitigation,
        variance: stats.damageVariance,
      },
      this.opts.rng,
    );
    this.damageMonster(m, p, Math.max(1, Math.round(r.damage * m.mods.damageTakenMul)), r.crit);
    return true;
  }

  damageMonster(m: MonsterEnt, p: PlayerEnt | null, dmg: number, crit: boolean, src = p?.id ?? "") {
    if (m.state === "dead") return;
    const dealt = Math.min(m.hp, dmg);
    m.hp -= dealt;
    m.lastHitAt = this.now;
    if (p) m.damageBy.set(p.characterId, (m.damageBy.get(p.characterId) ?? 0) + dealt);
    this.events.push({ t: "hit", src, dst: m.id, dmg, crit, miss: false, x: m.x, z: m.z });
    if (m.hp <= 0) this.killMonster(m);
    else if (p && !p.gone && !p.dead) this.provoke(m, p);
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
    m.buffs = [];
    m.mods = noMonsterMods();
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
      const qi = qiFromKill(
        m.def.level,
        m.def.qiRate,
        this.opts.rate("qi", p) * p.gainMultiplier * (1 + p.mods.qiGain),
      );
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
    if (m.buffs.length > 0) this.tickBuffs(m);
    // Stunned monsters neither move nor attack (GAME_SPEC 4.5 control skills).
    const state = m.mods.stunned && m.state !== "dead" ? "stunned" : m.state;
    switch (state) {
      case "stunned":
        break;
      case "dead":
        // respawnMs 0 = never respawns (instance bosses such as the graduation battle's bandit chief).
        if (m.def.respawnMs > 0 && this.now >= m.respawnAt) {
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
          !this.followPath(m, m.def.moveSpeed * 1.5 * m.mods.speedMul, dt) &&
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
    if (m.state === "wander" && !this.followPath(m, m.def.moveSpeed * 0.5 * m.mods.speedMul, dt))
      m.state = "idle";
  }

  private tickChase(m: MonsterEnt, dt: number) {
    // phase 5: followers — a monster fighting a follower.
    if (m.targetId && this.followerTargets?.get(m.targetId)) return this.chaseFollower(m, dt);
    const p = m.targetId ? this.players.get(m.targetId) : undefined;
    if (!p || p.dead || m.pathFails >= 2 || Math.hypot(m.x - m.homeX, m.z - m.homeZ) > m.def.leashRadius) {
      this.disengage(m);
      return;
    }
    const dist = Math.hypot(p.x - m.x, p.z - m.z);
    if (dist > m.def.attackRange + this.cfg.combat.meleeRangeTolerance * 0.5) {
      this.approach(m, p.x, p.z, m.def.moveSpeed * m.mods.speedMul, dt);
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
        attack: m.def.atk * m.mods.atkMul,
        skillMultiplier: multiplier,
        defense: p.stats.def,
        critChancePercent: 5,
        critDamage: stats.critDamage,
        defMitigation: stats.defMitigation,
        variance: stats.damageVariance,
      },
      this.opts.rng,
    );
    const dmg = Math.max(1, Math.round(r.damage * p.mods.damageTaken));
    this.damagePlayer(p, dmg, r.crit, m.id);
    // Reflect (stance / guard enlightenment) sends part of the damage back.
    if (p.mods.reflect > 0 && !p.dead) {
      const back = Math.max(1, Math.round(dmg * p.mods.reflect));
      this.damageMonster(m, p, back, false);
    }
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
      p.combo = [];
      p.mount = null;
      if (p.buffs.length > 0) p.buffs = [];
      this.recalc(p);
      this.events.push({ t: "death", id: p.id, x: p.x, z: p.z });
      // TODO(GAME_SPEC 13): death penalty (EXP loss / durability) is undecided.
    }
  }

  // ───────────────────────────── phase 5: followers ─────────────────────────────

  /** Monsters chasing `id` (a follower that was injured or recalled) give up and go home. */
  releaseTarget(id: string) {
    for (const m of this.monsters.values()) if (m.targetId === id) this.disengage(m);
  }

  /** Make a monster fight a follower (it hit the monster, or a shield line taunted it). */
  provokeBy(m: MonsterEnt, followerId: string, force = false) {
    if (m.def.behavior === "dummy" || m.state === "dead") return;
    if (!force && m.state === "chase" && m.targetId) return;
    m.state = "chase";
    m.targetId = followerId;
    m.path = null;
  }

  /** Same as chasing a player, but the hit itself is resolved by the follower simulation. */
  private chaseFollower(m: MonsterEnt, dt: number) {
    const f = this.followerTargets!.get(m.targetId!);
    if (!f || f.dead || m.pathFails >= 2 || Math.hypot(m.x - m.homeX, m.z - m.homeZ) > m.def.leashRadius) {
      this.disengage(m);
      return;
    }
    const dist = Math.hypot(f.x - m.x, f.z - m.z);
    if (dist > m.def.attackRange + this.cfg.combat.meleeRangeTolerance * 0.5) {
      this.approach(m, f.x, f.z, m.def.moveSpeed * m.mods.speedMul, dt);
      return;
    }
    m.path = null;
    m.facing = Math.atan2(f.x - m.x, f.z - m.z);
    if (this.now >= m.nextAttackAt) {
      m.nextAttackAt = this.now + m.def.attackIntervalMs;
      m.actionSeq++;
      this.followerTargets!.hitBy(m, m.targetId!, 1);
    }
  }
  // ───────────────────────────── end phase 5: followers ─────────────────────────────
}

// ── phase 5: followers ──
/** What the World needs from the follower simulation (implemented in sim/followerAi.ts). */
export interface FollowerTargets {
  get(id: string): { x: number; z: number; dead: boolean } | undefined;
  /** A monster's attack reaches a follower; damage and injury are resolved by the follower simulation. */
  hitBy(m: MonsterEnt, followerId: string, multiplier: number): void;
  /** Deployed generals of an era for a player (โบนัสพ้องยุค, GAME_SPEC 4.5). */
  generalsOfEra(playerId: string, era: string): number;
}
// ── end phase 5: followers ──
