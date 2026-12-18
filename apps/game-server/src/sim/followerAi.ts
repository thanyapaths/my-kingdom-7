import {
  computeDamage,
  hitChance,
  stepMovement,
  type FollowerCombatStats,
  type FollowerSkillDef,
  type FollowersFile,
  type GameData,
  type MercLine,
  type Rng,
} from "@mk7/shared";
import { SpatialHash } from "./spatialHash.ts";
import type { FollowerTargets, MonsterEnt, PlayerEnt, World } from "./world.ts";

/**
 * GAME_SPEC 5.1 — server-side follower AI. Followers are allied NPCs owned by a player: they follow the owner, pick
 * targets, use their skills, retreat at low HP and obey the owner's command (follow / attack / defend). They live in
 * their own spatial hash (`near`, for later area effects on followers; the room's AOI shows them with their owner)
 * and fight the World's monsters through the `FollowerTargets` hooks, so the World itself stays follower-agnostic.
 *
 * Cost per tick is kept flat for the load test (150 players × 3 followers): decisions (spatial queries, target
 * choice) run every `ai.thinkMs` per follower, staggered; movement is a straight step with wall sliding, and a
 * follower that is stuck or too far away is placed back beside its owner instead of pathfinding.
 */

export type FollowerMode = "follow" | "attack" | "defend";
export type FollowerKind = "mercenary" | "general";

export interface FollowerSpawn {
  /** Entity id (unique in the zone): `f:<db id>`. */
  id: string;
  ownerId: string;
  kind: FollowerKind;
  /** Mercenary or General row id. */
  refId: string;
  /** Shared-state defId: `merc:<classId>` or `gen:<generalDefId>`. */
  defId: string;
  name: string;
  level: number;
  line: MercLine | null;
  role: "melee" | "ranged" | "healer" | "buffer";
  era: string | null;
  stats: FollowerCombatStats;
  attackRange: number;
  attackIntervalMs: number;
  moveSpeed: number;
  weaponModel: string;
  /** Skills with their tier (generals ★3+ get tier 2, GAME_SPEC 5.3.0). */
  skills: { def: FollowerSkillDef; tier2: boolean }[];
  /** Current HP (null = full). */
  hp: number | null;
  /** Shield lines pull monsters onto themselves. */
  taunts: boolean;
  /** Generals with low loyalty may ignore commands. */
  mode: FollowerMode;
}

export interface FollowerEnt extends FollowerSpawn {
  x: number;
  z: number;
  facing: number;
  hp: number;
  dead: boolean;
  targetId: string | null;
  nextAttackAt: number;
  nextThinkAt: number;
  lastCombatAt: number;
  retreating: boolean;
  moving: boolean;
  /** Formation slot around the owner. */
  slot: number;
  lastProgressAt: number;
  actionSeq: number;
  skillReadyAt: number[];
  buffs: { key: string; stat: "atk" | "def"; value: number; until: number }[];
  /** Bond multipliers (GAME_SPEC 5.3.3), recomputed when the deployed set changes. */
  bond: { atk: number; def: number; hp: number };
  dirX: number;
  dirZ: number;
}

export type FollowerEvent =
  | { t: "injured"; f: FollowerEnt }
  | { t: "exp"; f: FollowerEnt; exp: number }
  | { t: "combat"; f: FollowerEnt };

const NO_MODS = { atk: 1, def: 1, hp: 1 };

export class FollowerSim implements FollowerTargets {
  readonly followers = new Map<string, FollowerEnt>();
  readonly byOwner = new Map<string, FollowerEnt[]>();
  readonly hash: SpatialHash<FollowerEnt>;
  events: FollowerEvent[] = [];
  /** Entity ids despawned since the room last synced (their shared-state entities are removed). */
  removed: string[] = [];
  /** ownerId → era → deployed general count (โบนัสพ้องยุค). */
  private eras = new Map<string, Map<string, number>>();
  private readonly ai: FollowersFile["ai"];
  private readonly scratch: (MonsterEnt | PlayerEnt)[] = [];
  private now = 0;

  constructor(
    private readonly world: World,
    private readonly data: GameData,
    private readonly rng: Rng,
  ) {
    this.ai = data.followers.config.ai;
    this.hash = new SpatialHash(data.config.combat.spatialCellSize);
    world.followerTargets = this;
  }

  // ───────────────────────────── roster ─────────────────────────────

  spawn(s: FollowerSpawn, now: number): FollowerEnt | null {
    const owner = this.world.players.get(s.ownerId);
    if (!owner || this.followers.has(s.id)) return null;
    const group = this.byOwner.get(s.ownerId) ?? [];
    const used = new Set(group.map((g) => g.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const f: FollowerEnt = {
      ...s,
      x: owner.x,
      z: owner.z,
      facing: owner.facing,
      hp: s.hp === null ? s.stats.maxHp : Math.max(1, Math.min(s.stats.maxHp, s.hp)),
      dead: false,
      targetId: null,
      nextAttackAt: 0,
      nextThinkAt: now + this.rng() * this.ai.thinkMs,
      lastCombatAt: 0,
      retreating: false,
      moving: false,
      slot,
      lastProgressAt: now,
      actionSeq: 0,
      skillReadyAt: s.skills.map(() => 0),
      buffs: [],
      bond: { ...NO_MODS },
      dirX: 0,
      dirZ: 0,
    };
    this.placeNear(f, owner);
    this.followers.set(f.id, f);
    group.push(f);
    this.byOwner.set(s.ownerId, group);
    this.hash.update(f);
    this.recountEras(s.ownerId);
    return f;
  }

  despawn(id: string) {
    const f = this.followers.get(id);
    if (!f) return;
    this.followers.delete(id);
    this.removed.push(id);
    this.hash.remove(f);
    const group = (this.byOwner.get(f.ownerId) ?? []).filter((g) => g.id !== id);
    if (group.length) this.byOwner.set(f.ownerId, group);
    else this.byOwner.delete(f.ownerId);
    this.world.releaseTarget(id);
    this.recountEras(f.ownerId);
  }

  despawnOwner(ownerId: string) {
    for (const f of [...(this.byOwner.get(ownerId) ?? [])]) this.despawn(f.id);
  }

  ownerFollowers(ownerId: string): readonly FollowerEnt[] {
    return this.byOwner.get(ownerId) ?? [];
  }

  /** Bond multipliers for an owner's followers (set by the controller when the deployed set changes). */
  setBond(f: FollowerEnt, bond: { atk: number; def: number; hp: number }) {
    const frac = f.hp / this.maxHp(f);
    f.bond = bond;
    f.hp = Math.max(1, Math.round(this.maxHp(f) * frac));
  }

  setMode(id: string, mode: FollowerMode) {
    const f = this.followers.get(id);
    if (!f) return;
    f.mode = mode;
    if (mode === "follow") f.targetId = null;
    f.nextThinkAt = 0;
  }

  maxHp(f: FollowerEnt): number {
    return Math.round(f.stats.maxHp * f.bond.hp);
  }

  private recountEras(ownerId: string) {
    const m = new Map<string, number>();
    for (const f of this.byOwner.get(ownerId) ?? [])
      if (f.kind === "general" && f.era) m.set(f.era, (m.get(f.era) ?? 0) + 1);
    if (m.size) this.eras.set(ownerId, m);
    else this.eras.delete(ownerId);
  }

  /** Nearby followers for AOI (GAME_SPEC 2.6). */
  near(x: number, z: number, r: number, out: FollowerEnt[] = []): FollowerEnt[] {
    return this.hash.query(x, z, r, out);
  }

  // ───────────────────────────── World hooks ─────────────────────────────

  get(id: string) {
    return this.followers.get(id);
  }

  generalsOfEra(playerId: string, era: string): number {
    return this.eras.get(playerId)?.get(era) ?? 0;
  }

  hitBy(m: MonsterEnt, id: string, multiplier: number) {
    const f = this.followers.get(id);
    if (!f || f.dead) return;
    const stats = this.data.stats;
    f.lastCombatAt = this.now;
    const chance = hitChance(90 + m.def.level, f.stats.eva, stats.hitChance.min, stats.hitChance.max);
    if (this.rng() * 100 >= chance) {
      this.world.events.push({
        t: "hit",
        src: m.id,
        dst: f.id,
        dmg: 0,
        crit: false,
        miss: true,
        x: f.x,
        z: f.z,
      });
      return;
    }
    const r = computeDamage(
      {
        attack: m.def.atk * m.mods.atkMul,
        skillMultiplier: multiplier,
        defense: f.stats.def * f.bond.def * this.buffMul(f, "def"),
        critChancePercent: 5,
        critDamage: stats.critDamage,
        defMitigation: stats.defMitigation,
        variance: stats.damageVariance,
      },
      this.rng,
    );
    this.damage(f, r.damage, r.crit, m.id);
  }

  private damage(f: FollowerEnt, dmg: number, crit: boolean, src: string) {
    f.hp = Math.max(0, f.hp - dmg);
    this.world.events.push({ t: "hit", src, dst: f.id, dmg, crit, miss: false, x: f.x, z: f.z });
    if (f.hp > 0) return;
    // ไม่ตายถาวร: HP 0 = injured, back to the barracks to rest (GAME_SPEC 5.2.4). The controller persists it.
    f.dead = true;
    f.targetId = null;
    this.world.events.push({ t: "death", id: f.id, x: f.x, z: f.z });
    this.events.push({ t: "injured", f });
  }

  /** Kill EXP for the followers of every eligible owner (share of the monster's EXP, rates applied by the caller). */
  onKill(m: MonsterEnt, eligible: readonly PlayerEnt[], expFor: (owner: PlayerEnt) => number) {
    const r2 = this.data.config.combat.partyLootRadius ** 2;
    for (const p of eligible) {
      const group = this.byOwner.get(p.id);
      if (!group) continue;
      const exp = expFor(p);
      if (exp <= 0) continue;
      for (const f of group)
        if (!f.dead && (f.x - m.x) ** 2 + (f.z - m.z) ** 2 <= r2) this.events.push({ t: "exp", f, exp });
    }
  }

  // ───────────────────────────── tick ─────────────────────────────

  tick(dtMs: number, now: number) {
    this.now = now;
    const dt = Math.min(dtMs, 200) / 1000;
    for (const [ownerId, group] of this.byOwner) {
      const owner = this.world.players.get(ownerId);
      if (!owner) continue;
      for (const f of group) if (!f.dead) this.tickOne(f, owner, group, dt);
    }
  }

  private buffMul(f: FollowerEnt, stat: "atk" | "def"): number {
    let v = 1;
    for (const b of f.buffs) if (b.stat === stat) v += b.value;
    return Math.max(0, v);
  }

  private tickOne(f: FollowerEnt, owner: PlayerEnt, group: FollowerEnt[], dt: number) {
    const now = this.now;
    if (f.buffs.length) f.buffs = f.buffs.filter((b) => b.until > now);
    const maxHp = this.maxHp(f);
    if (now - f.lastCombatAt > this.data.stats.regen.outOfCombatAfterMs && f.hp < maxHp)
      f.hp = Math.min(maxHp, f.hp + maxHp * this.ai.regenPercentPerSecond * dt);

    const x0 = f.x;
    const z0 = f.z;
    const dOwner = Math.hypot(owner.x - f.x, owner.z - f.z);
    if (dOwner > this.ai.teleportDistance || (f.moving && now - f.lastProgressAt > this.ai.stuckMs)) {
      this.placeNear(f, owner);
      f.targetId = null;
      f.lastProgressAt = now;
    }
    if (now >= f.nextThinkAt) {
      f.nextThinkAt = now + this.ai.thinkMs;
      this.think(f, owner, group, maxHp);
    }

    f.moving = false;
    const target = f.targetId ? this.world.monsters.get(f.targetId) : undefined;
    if (target && target.state !== "dead" && !owner.dead) {
      this.fight(f, owner, target, dt);
    } else {
      f.targetId = null;
      // Formation: a ring behind the owner; healers and archers keep a little further back.
      const back = f.role === "melee" ? 0 : 1.2;
      const a = owner.facing + Math.PI + (f.slot - 1) * 0.9;
      const r = this.ai.followDistance + back;
      const gx = owner.x + Math.sin(a) * r;
      const gz = owner.z + Math.cos(a) * r;
      if (Math.hypot(gx - f.x, gz - f.z) > 0.6 && !owner.dead) this.moveToward(f, gx, gz, f.moveSpeed, dt);
      else f.lastProgressAt = now;
    }
    if (f.x !== x0 || f.z !== z0) {
      this.hash.update(f);
      f.lastProgressAt = now;
    }
  }

  /** Decisions (every thinkMs): retreat, heal/buff, choose a target. */
  private think(f: FollowerEnt, owner: PlayerEnt, group: FollowerEnt[], maxHp: number) {
    const hpPct = f.hp / maxHp;
    if (!f.retreating && hpPct < this.ai.retreatHpPercent) f.retreating = true;
    else if (f.retreating && hpPct >= this.ai.resumeHpPercent) f.retreating = false;
    if (owner.dead) {
      f.targetId = null;
      return;
    }
    // Support skills first: they are cast even while retreating.
    for (let i = 0; i < f.skills.length; i++) {
      const sk = f.skills[i]!;
      if (this.now < f.skillReadyAt[i]!) continue;
      if (sk.def.target === "heal_ally") {
        const hurt = this.mostHurt(owner, group);
        if (hurt && hurt.pct < this.ai.healBelowPercent && hurt.dist(f) <= sk.def.range) {
          this.castHeal(f, i, hurt.heal);
          return;
        }
      } else if (sk.def.target === "buff_allies" && this.groupInCombat(owner, group)) {
        this.castBuff(f, i, owner, group);
        return;
      }
    }
    if (f.retreating || f.mode === "follow") {
      f.targetId = null;
      return;
    }
    const cur = f.targetId ? this.world.monsters.get(f.targetId) : undefined;
    const leash = this.ai.leashDistance;
    if (cur && cur.state !== "dead" && Math.hypot(cur.x - owner.x, cur.z - owner.z) <= leash) {
      // Keep the current fight unless the owner switched targets.
      if (!owner.targetId || owner.targetId === cur.id) return;
    }
    f.targetId = this.chooseTarget(f, owner, group);
  }

  private chooseTarget(f: FollowerEnt, owner: PlayerEnt, group: FollowerEnt[]): string | null {
    const leash = this.ai.leashDistance;
    const ok = (m: MonsterEnt | undefined): m is MonsterEnt =>
      !!m && m.state !== "dead" && Math.hypot(m.x - owner.x, m.z - owner.z) <= leash;
    // 1. Whatever the owner attacks.
    const ownerTarget = owner.targetId ? this.world.monsters.get(owner.targetId) : undefined;
    if (ok(ownerTarget)) return ownerTarget.id;
    // 2. Monsters attacking the owner or this group (defend and attack).
    const mine = new Set<string>([owner.id, ...group.map((g) => g.id)]);
    let best: MonsterEnt | null = null;
    let bestD = Infinity;
    // Threats to the group are close to the owner; a small radius keeps this query cheap with 150 owners in a zone.
    this.scratch.length = 0;
    for (const e of this.world.hash.query(owner.x, owner.z, this.ai.engageRadius, this.scratch)) {
      if (e.kind !== "monster" || e.state === "dead") continue;
      const hostile = e.state === "chase" && e.targetId !== null && mine.has(e.targetId);
      // 3. attack mode: anything awake nearby (training dummies only when the owner picks them).
      if (!hostile && !(f.mode === "attack" && e.def.behavior !== "dummy" && e.state !== "return")) continue;
      const d = (e.x - f.x) ** 2 + (e.z - f.z) ** 2 - (hostile ? 1e6 : 0);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best?.id ?? null;
  }

  private fight(f: FollowerEnt, owner: PlayerEnt, m: MonsterEnt, dt: number) {
    const dist = Math.hypot(m.x - f.x, m.z - f.z);
    // Pick the best damage skill that is ready (highest multiplier), else the basic attack.
    let skill = -1;
    let bestMul = 0;
    for (let i = 0; i < f.skills.length; i++) {
      const s = f.skills[i]!.def;
      if ((s.target === "enemy" || s.target === "aoe_enemy") && this.now >= f.skillReadyAt[i]!) {
        if ((s.multiplier ?? 0) > bestMul) {
          bestMul = s.multiplier ?? 0;
          skill = i;
        }
      }
    }
    const reach =
      (skill >= 0 ? Math.max(f.attackRange, f.skills[skill]!.def.range) : f.attackRange) +
      this.data.config.combat.meleeRangeTolerance;
    if (dist > reach) {
      this.moveToward(f, m.x, m.z, f.moveSpeed, dt, f.attackRange * 0.8);
      return;
    }
    f.facing = Math.atan2(m.x - f.x, m.z - f.z);
    if (skill >= 0) {
      const s = f.skills[skill]!;
      f.skillReadyAt[skill] = this.now + s.def.cooldownMs;
      f.actionSeq++;
      f.nextAttackAt = this.now + f.attackIntervalMs;
      const mul = (s.def.multiplier ?? 1) * (s.tier2 ? s.def.tier2Multiplier : 1);
      this.world.events.push({ t: "skill", src: f.id, skillId: s.def.id, targetId: m.id, x: m.x, z: m.z });
      if (s.def.target === "aoe_enemy") {
        this.scratch.length = 0;
        for (const e of this.world.hash.query(m.x, m.z, s.def.radius ?? 0, this.scratch))
          if (e.kind === "monster" && e.state !== "dead")
            this.hitMonster(f, owner, e, mul, s.def.ignoreDef ?? 0);
      } else this.hitMonster(f, owner, m, mul, s.def.ignoreDef ?? 0);
      return;
    }
    if (dist > f.attackRange + this.data.config.combat.meleeRangeTolerance) {
      this.moveToward(f, m.x, m.z, f.moveSpeed, dt, f.attackRange * 0.8);
      return;
    }
    if (this.now >= f.nextAttackAt) {
      f.nextAttackAt = this.now + f.attackIntervalMs;
      f.actionSeq++;
      this.hitMonster(f, owner, m, 1, 0);
    }
  }

  private hitMonster(f: FollowerEnt, owner: PlayerEnt, m: MonsterEnt, multiplier: number, ignoreDef: number) {
    const stats = this.data.stats;
    f.lastCombatAt = this.now;
    // The monster turns on the follower (shield lines always pull it) before the hit credits the owner.
    this.world.provokeBy(m, f.id, f.taunts);
    const chance = hitChance(f.stats.hit, m.def.level * 0.5, stats.hitChance.min, stats.hitChance.max);
    if (this.rng() * 100 >= chance) {
      this.world.events.push({
        t: "hit",
        src: f.id,
        dst: m.id,
        dmg: 0,
        crit: false,
        miss: true,
        x: m.x,
        z: m.z,
      });
      return;
    }
    let atk = f.stats.atk * f.bond.atk * this.buffMul(f, "atk");
    if (f.stats.lowHpAtkBonus && f.hp / this.maxHp(f) < f.stats.lowHpThreshold)
      atk *= 1 + f.stats.lowHpAtkBonus;
    const r = computeDamage(
      {
        attack: atk,
        skillMultiplier: multiplier,
        defense: m.def.def * m.mods.defMul,
        critChancePercent: f.stats.crit,
        critDamage: stats.critDamage,
        ignoreDef,
        defMitigation: stats.defMitigation,
        variance: stats.damageVariance,
      },
      this.rng,
    );
    // Damage counts for the owner's loot eligibility (GAME_SPEC 3.8): followers fight for their owner.
    this.world.damageMonster(
      m,
      owner,
      Math.max(1, Math.round(r.damage * m.mods.damageTakenMul)),
      r.crit,
      f.id,
    );
  }

  private mostHurt(owner: PlayerEnt, group: FollowerEnt[]) {
    let best: { pct: number; dist: (f: FollowerEnt) => number; heal: (amount: number) => void } | null = null;
    if (!owner.dead) {
      const pct = owner.hp / owner.stats.maxHp;
      best = {
        pct,
        dist: (f) => Math.hypot(owner.x - f.x, owner.z - f.z),
        heal: (amount) => {
          const before = owner.hp;
          owner.hp = Math.min(owner.stats.maxHp, owner.hp + amount);
          owner.dirty = true;
          this.world.events.push({
            t: "heal",
            id: owner.id,
            amount: Math.round(owner.hp - before),
            x: owner.x,
            z: owner.z,
          });
        },
      };
    }
    for (const g of group) {
      if (g.dead) continue;
      const max = this.maxHp(g);
      const pct = g.hp / max;
      if (!best || pct < best.pct)
        best = {
          pct,
          dist: (f) => Math.hypot(g.x - f.x, g.z - f.z),
          heal: (amount) => {
            const before = g.hp;
            g.hp = Math.min(max, g.hp + amount);
            this.world.events.push({
              t: "heal",
              id: g.id,
              amount: Math.round(g.hp - before),
              x: g.x,
              z: g.z,
            });
          },
        };
    }
    return best;
  }

  private castHeal(f: FollowerEnt, i: number, heal: (amount: number) => void) {
    const s = f.skills[i]!;
    f.skillReadyAt[i] = this.now + s.def.cooldownMs;
    f.actionSeq++;
    this.world.events.push({ t: "skill", src: f.id, skillId: s.def.id, x: f.x, z: f.z });
    heal(Math.round(this.maxHp(f) * (s.def.healPercent ?? 0) * (s.tier2 ? s.def.tier2Multiplier : 1)));
  }

  /** Buff the owner (through the World's buff system) and every follower of the group in radius. */
  private castBuff(f: FollowerEnt, i: number, owner: PlayerEnt, group: FollowerEnt[]) {
    const s = f.skills[i]!;
    const b = s.def.buff!;
    const value = b.value * (s.tier2 ? s.def.tier2Multiplier : 1);
    const r = s.def.radius ?? 0;
    f.skillReadyAt[i] = this.now + s.def.cooldownMs;
    f.actionSeq++;
    this.world.events.push({ t: "skill", src: f.id, skillId: s.def.id, x: f.x, z: f.z });
    if (Math.hypot(owner.x - f.x, owner.z - f.z) <= r)
      this.world.applyBuff(
        owner,
        { stat: b.stat, value, durationMs: b.durationMs, target: "self" },
        s.def.id,
        f.id,
      );
    for (const g of group) {
      if (g.dead || Math.hypot(g.x - f.x, g.z - f.z) > r) continue;
      const key = s.def.id;
      const existing = g.buffs.find((x) => x.key === key);
      if (existing) existing.until = this.now + b.durationMs;
      else g.buffs.push({ key, stat: b.stat, value, until: this.now + b.durationMs });
    }
  }

  private groupInCombat(owner: PlayerEnt, group: FollowerEnt[]): boolean {
    const window = this.data.config.combat.inCombatMs;
    return this.now - owner.lastCombatAt < window || group.some((g) => this.now - g.lastCombatAt < window);
  }

  /** Straight step toward (tx, tz), sliding along walls; stops `stopAt` metres short. */
  private moveToward(f: FollowerEnt, tx: number, tz: number, speed: number, dt: number, stopAt = 0) {
    const dx = tx - f.x;
    const dz = tz - f.z;
    const d = Math.hypot(dx, dz);
    if (d <= stopAt + 1e-3) return;
    const step = Math.min(speed * dt, d - stopAt);
    f.dirX = dx / d;
    f.dirZ = dz / d;
    stepMovement(f, step / Math.max(speed, 1e-6), speed, this.world.opts.grid);
    f.moving = true;
  }

  private placeNear(f: FollowerEnt, owner: PlayerEnt) {
    const grid = this.world.opts.grid;
    for (let tries = 0; tries < 8; tries++) {
      const a = owner.facing + Math.PI + (f.slot - 1) * 0.9 + tries * 0.8;
      const x = owner.x + Math.sin(a) * this.ai.followDistance;
      const z = owner.z + Math.cos(a) * this.ai.followDistance;
      if (grid.isWalkable(x, z) && grid.isSegmentWalkable(owner.x, owner.z, x, z)) {
        f.x = x;
        f.z = z;
        this.hash.update(f);
        return;
      }
    }
    f.x = owner.x;
    f.z = owner.z;
    this.hash.update(f);
  }
}
