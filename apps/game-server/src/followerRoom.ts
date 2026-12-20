import type { ClientMessages } from "@mk7/shared";
import {
  activeBonds,
  applyExp,
  applyMercExp,
  bondTotals,
  classLineage,
  followerSlots,
  mercCombatStats,
  generalCombatStats,
  rankMeets,
  rollGrowth,
  serverDay,
  type Applicant,
  type FollowerEventMsg,
  type FollowerGrowthMsg,
  type FollowerNpcMsg,
  type FollowersMsg,
  type GameData,
  type PityState,
  type RateKey,
  type RecruitCampMsg,
  type Rng,
  type SummonResultMsg,
} from "@mk7/shared";
import type { z } from "zod";
import type { FollowerStore } from "./followers.ts";
import {
  parseMercStats,
  parseTraits,
  type FollowerKindArg,
  type GeneralRow,
  type MercRow,
  type Roster,
} from "./followers.ts";
import { FollowerSim, type FollowerEnt, type FollowerMode, type FollowerSpawn } from "./sim/followerAi.ts";
import type { PlayerEnt, World, WorldEvent } from "./sim/world.ts";
import type { StoreResult } from "./store.ts";

/**
 * GAME_SPEC 5 — the follower side of a WorldRoom: message handlers, the per-session roster kept in memory, the
 * follower simulation, kill EXP and growth rolls, injuries, loyalty and wages. The room calls the hooks in delimited
 * "phase 5: followers" blocks; everything else lives here so the room stays readable.
 *
 * Memory vs database: level / EXP / growth / loyalty change in memory as followers fight, and are written every
 * persist interval, at once on a level-up, before every follower request, and on leave. Every other change (hire,
 * promote, merge, summon, …) is a FollowerStore transaction; the roster is then re-read.
 */

/** What the controller needs from a room session (structurally a subset of WorldRoom's Session). */
export interface FollowerOwner {
  client: { sessionId: string; send(type: string, message?: unknown): void };
  player: PlayerEnt;
  prog: { courtRank: number }; // phase 6: the better of the two rank lines (was rankMilitary)
}

export interface FollowerHost {
  world: World;
  data: GameData;
  zoneId: string;
  regionId: string | null;
  /** Dungeon / instance zones use the smaller dungeon slot count (GAME_SPEC 5.1). */
  inInstance: boolean;
  now(): number;
  rate(key: RateKey, level: number): number;
  rng: Rng;
  /** NPC in this zone and within talk range; sends the error itself. */
  npcInRange(owner: FollowerOwner, npcId: string): boolean;
  sendInventory(owner: FollowerOwner): Promise<void>;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

interface FollowerState {
  owner: FollowerOwner;
  characterId: string;
  mode: FollowerMode;
  mercs: Map<string, MercRow>;
  generals: Map<string, GeneralRow>;
  /** Loyalty with fractions (the database keeps whole points). */
  loyalty: Map<string, number>;
  capacity: number;
  generalCapacity: number;
  autoMerge: boolean;
  summonPoints: number;
  jade: number;
  boundJade: number;
  pity: Record<string, PityState>;
  dirtyMercs: Set<string>;
  dirtyGenerals: Set<string>;
  bonds: string[];
  lastFlush: number;
  lastMinute: number;
  wageDay: string | null;
  /** Earliest injury end among deployed followers (respawn check). */
  nextInjuryEnd: number;
  closed: boolean;
}

type FollowerMsgType =
  | "followers"
  | "recruitOpen"
  | "recruitRefresh"
  | "hireMercenary"
  | "dismissMercenary"
  | "promoteMercenary"
  | "changeMercenaryLine"
  | "useGrowthTonic"
  | "healFollower"
  | "deployFollower"
  | "recallFollower"
  | "followerCommand"
  | "expandBarracks"
  | "summonGenerals"
  | "mergeGenerals"
  | "releaseGeneral"
  | "setAutoMerge"
  | "summonShopBuy"
  | "useGeneralExpManual";

export type FollowerHandlers = {
  [K in FollowerMsgType]: (
    s: FollowerOwner,
    msg: z.infer<(typeof ClientMessages)[K]>,
  ) => void | Promise<void>;
};

export const FOLLOWER_MESSAGES = [
  "followers",
  "recruitOpen",
  "recruitRefresh",
  "hireMercenary",
  "dismissMercenary",
  "promoteMercenary",
  "changeMercenaryLine",
  "useGrowthTonic",
  "healFollower",
  "deployFollower",
  "recallFollower",
  "followerCommand",
  "expandBarracks",
  "summonGenerals",
  "mergeGenerals",
  "releaseGeneral",
  "setAutoMerge",
  "summonShopBuy",
  "useGeneralExpManual",
] as const satisfies readonly FollowerMsgType[];

/** Handlers for the room's table that forward to the controller created later in onCreate. */
export function delegateFollowerHandlers(get: () => FollowerController): FollowerHandlers {
  return Object.fromEntries(
    FOLLOWER_MESSAGES.map((k) => [
      k,
      (s: FollowerOwner, m: unknown) =>
        (get().handlers[k] as (s: FollowerOwner, m: unknown) => void | Promise<void>)(s, m),
    ]),
  ) as FollowerHandlers;
}

export const entityId = (kind: FollowerKindArg, refId: string) =>
  `f:${kind === "mercenary" ? "m" : "g"}:${refId}`;

export class FollowerController {
  readonly sim: FollowerSim;
  readonly store: FollowerStore;
  private readonly states = new Map<string, FollowerState>();
  private lastSecond = 0;

  constructor(
    private readonly host: FollowerHost,
    store: FollowerStore,
  ) {
    this.store = store;
    this.sim = new FollowerSim(host.world, host.data, host.rng);
  }

  private get f() {
    return this.host.data.followers;
  }

  // ───────────────────────────── session lifecycle ─────────────────────────────

  /** After the player entered the World: wages, roster, deployed followers spawn, "followers" is sent. */
  async join(owner: FollowerOwner): Promise<void> {
    const characterId = owner.player.characterId;
    const now = this.host.now();
    const wages = await this.store.settleWages(characterId, now);
    const roster = await this.store.roster(characterId);
    const st: FollowerState = {
      owner,
      characterId,
      mode: "defend",
      mercs: new Map(),
      generals: new Map(),
      loyalty: new Map(),
      capacity: roster.barracksCapacity,
      generalCapacity: roster.generalCapacity,
      autoMerge: roster.autoMerge,
      summonPoints: roster.summonPoints,
      jade: roster.jade,
      boundJade: roster.boundJade,
      pity: roster.pity,
      dirtyMercs: new Set(),
      dirtyGenerals: new Set(),
      bonds: [],
      lastFlush: now,
      lastMinute: now,
      wageDay: serverDay(now, this.f.recruit.timezone),
      nextInjuryEnd: Infinity,
      closed: false,
    };
    if (!this.host.world.players.has(owner.player.id)) return; // left while loading
    this.states.set(owner.player.id, st);
    this.applyRoster(st, roster, new Set());
    this.reconcile(st);
    this.reportWages(st, wages);
    this.send(st);
  }

  /** Leaving the zone (logout or zone change): followers vanish and progress is written. */
  async leave(ownerId: string): Promise<void> {
    const st = this.states.get(ownerId);
    this.sim.despawnOwner(ownerId);
    if (!st) return;
    st.closed = true;
    this.states.delete(ownerId);
    await this.flush(st).catch((err) => this.host.log?.("follower save failed", { err: String(err) }));
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.states.keys()].map((id) => this.leave(id)));
  }

  /** Called by the room when the owner's rank may have changed (slots). */
  ranksChanged(ownerId: string) {
    const st = this.states.get(ownerId);
    if (st) {
      this.reconcile(st);
      this.send(st);
    }
  }

  isFollowerNpc(npcId: string): boolean {
    return this.f.config.npcs.some((n) => n.id === npcId);
  }

  /** npcTalk on a recruiter or drill master (range already checked by the room). */
  talk(owner: FollowerOwner, npcId: string): boolean {
    const npc = this.f.config.npcs.find((n) => n.id === npcId);
    if (!npc) return false;
    const msg: FollowerNpcMsg = { npcId, role: npc.role };
    owner.client.send("followerNpc", msg);
    const st = this.states.get(owner.player.id);
    if (st) this.send(st);
    return true;
  }

  // ───────────────────────────── per tick ─────────────────────────────

  /** Right after World.tick: the followers act (their hits land in world.events). */
  tick(dtMs: number, now: number) {
    this.sim.tick(dtMs, now);
  }

  /** With the tick's world events: kill EXP, injuries; once a second the timers. */
  afterEvents(events: readonly WorldEvent[], now: number) {
    for (const ev of events) {
      if (ev.t !== "kill") continue;
      const m = ev.monster;
      this.sim.onKill(m, ev.eligible, (p) => {
        if (!this.states.has(p.id)) return 0;
        return m.def.exp * this.host.rate("mercenaryExp", p.level) * this.f.config.expShare;
      });
    }
    if (this.sim.events.length) {
      const evs = this.sim.events;
      this.sim.events = [];
      for (const ev of evs) {
        const st = this.states.get(ev.f.ownerId);
        if (!st) continue;
        if (ev.t === "exp") this.gainExp(st, ev.f, ev.exp);
        else if (ev.t === "injured") this.injured(st, ev.f, now);
      }
    }
    if (now - this.lastSecond >= 1000) {
      this.lastSecond = now;
      this.timers(now);
    }
  }

  private timers(now: number) {
    const persistMs = this.host.data.config.server.persistIntervalSeconds * 1000;
    for (const st of this.states.values()) {
      if (now >= st.nextInjuryEnd) {
        this.reconcile(st);
        this.send(st);
      }
      if (now - st.lastMinute >= 60_000) {
        const minutes = Math.floor((now - st.lastMinute) / 60_000);
        st.lastMinute += minutes * 60_000;
        this.loyaltyTick(st, minutes, now);
        const day = serverDay(now, this.f.recruit.timezone);
        if (day !== st.wageDay) {
          st.wageDay = day;
          void this.store
            .settleWages(st.characterId, now)
            .then(async (w) => {
              if (w.deserted.length || w.paid) await this.reload(st);
              this.reportWages(st, w);
            })
            .catch((err) => this.host.log?.("wages failed", { err: String(err) }));
        }
      }
      if (now - st.lastFlush >= persistMs) void this.flush(st);
    }
  }

  // ───────────────────────────── roster in memory ─────────────────────────────

  private applyRoster(st: FollowerState, r: Roster, authoritative: ReadonlySet<string>) {
    const mercs = new Map<string, MercRow>();
    for (const m of r.mercenaries) {
      const mem = st.mercs.get(m.id);
      // EXP earned in memory since the last write is kept, unless this request itself changed the row's progress.
      if (mem && !authoritative.has(m.id) && ahead(mem, m))
        mercs.set(m.id, { ...m, level: mem.level, exp: mem.exp, stats: mem.stats, tonic: mem.tonic });
      else mercs.set(m.id, m);
    }
    const generals = new Map<string, GeneralRow>();
    for (const g of r.generals) {
      const mem = st.generals.get(g.id);
      if (mem && !authoritative.has(g.id) && ahead(mem, g))
        generals.set(g.id, { ...g, level: mem.level, exp: mem.exp });
      else generals.set(g.id, g);
      const lo = st.loyalty.get(g.id);
      if (lo === undefined || Math.round(lo) !== g.loyalty) st.loyalty.set(g.id, g.loyalty);
    }
    for (const id of st.loyalty.keys()) if (!generals.has(id)) st.loyalty.delete(id);
    st.mercs = mercs;
    st.generals = generals;
    st.capacity = r.barracksCapacity;
    st.generalCapacity = r.generalCapacity;
    st.autoMerge = r.autoMerge;
    st.summonPoints = r.summonPoints;
    st.jade = r.jade;
    st.boundJade = r.boundJade;
    st.pity = r.pity;
  }

  // ── phase 7: the Item Mall / a top-up changed jade, bound jade or the barracks outside follower requests ──
  async refresh(ownerId: string): Promise<void> {
    const st = this.states.get(ownerId);
    if (!st || st.closed) return;
    await this.reload(st);
    this.send(st);
  }
  // ── end phase 7 ──

  /** Write memory progress first (queued per character), then re-read everything. */
  private async reload(st: FollowerState, authoritative: ReadonlySet<string> = new Set()) {
    await this.flush(st);
    const r = await this.store.roster(st.characterId);
    if (st.closed) return;
    this.applyRoster(st, r, authoritative);
    this.reconcile(st);
  }

  private flush(st: FollowerState): Promise<void> {
    st.lastFlush = this.host.now();
    const mercenaries = [...st.dirtyMercs].flatMap((id) => {
      const m = st.mercs.get(id);
      return m ? [{ id, level: m.level, exp: m.exp, stats: parseMercStats(m.stats), tonic: m.tonic }] : [];
    });
    const generals = [...st.dirtyGenerals].flatMap((id) => {
      const g = st.generals.get(id);
      return g ? [{ id, level: g.level, exp: g.exp, loyalty: st.loyalty.get(id) ?? g.loyalty }] : [];
    });
    st.dirtyMercs.clear();
    st.dirtyGenerals.clear();
    return this.store.saveProgress(st.characterId, { mercenaries, generals });
  }

  private limits(st: FollowerState) {
    const l = followerSlots(this.f.config, st.owner.prog.courtRank);
    return { slots: this.host.inInstance ? l.dungeon : l.openWorld, maxGenerals: l.maxGenerals, all: l };
  }

  /** Make the spawned followers match the deployed, healthy rows within the slot limits. */
  private reconcile(st: FollowerState) {
    const now = this.host.now();
    const owner = st.owner.player;
    const lim = this.limits(st);
    type Row = { kind: FollowerKindArg; slot: number; row: MercRow | GeneralRow };
    const rows: Row[] = [
      ...[...st.mercs.values()].map((row) => ({
        kind: "mercenary" as const,
        slot: row.activeSlot ?? -1,
        row,
      })),
      ...[...st.generals.values()].map((row) => ({
        kind: "general" as const,
        slot: row.activeSlot ?? -1,
        row,
      })),
    ]
      .filter((r) => r.slot >= 0)
      .sort((a, b) => a.slot - b.slot);
    st.nextInjuryEnd = Infinity;
    const want: Row[] = [];
    let gens = 0;
    for (const r of rows) {
      const until = r.row.injuredUntil?.getTime() ?? 0;
      if (until > now) {
        st.nextInjuryEnd = Math.min(st.nextInjuryEnd, until);
        continue;
      }
      if (want.length >= lim.slots) continue;
      if (r.kind === "general" && gens >= lim.maxGenerals) continue;
      if (r.kind === "general") gens++;
      want.push(r);
    }
    const generalDefs = want.flatMap((r) =>
      r.kind === "general" ? [(r.row as GeneralRow).generalDefId] : [],
    );
    const bonds = activeBonds(this.f.bonds, generalDefs);
    st.bonds = bonds.map((b) => b.id);
    const totals = bondTotals(bonds);
    const wantIds = new Set(want.map((r) => entityId(r.kind, r.row.id)));
    for (const f of [...this.sim.ownerFollowers(owner.id)]) if (!wantIds.has(f.id)) this.sim.despawn(f.id);
    for (const r of want) {
      const spawn =
        r.kind === "mercenary"
          ? this.mercSpawn(st, r.row as MercRow)
          : this.generalSpawn(st, r.row as GeneralRow);
      const existing = this.sim.get(spawn.id);
      const f = existing ?? this.sim.spawn(spawn, now);
      if (!f) continue;
      if (existing) updateInPlace(existing, spawn);
      this.sim.setBond(f, {
        atk: 1 + totals.atkPercent,
        hp: 1 + totals.hpPercent,
        def: 1 + (r.kind === "mercenary" ? totals.mercDefPercent : 0),
      });
    }
  }

  private mercSpawn(st: FollowerState, m: MercRow): FollowerSpawn {
    const f = this.f;
    const cls = f.classById.get(m.classId)!;
    const traits = parseTraits(m.traits);
    const stats = mercCombatStats(
      {
        classId: m.classId,
        level: m.level,
        quality: m.quality,
        traits,
        originRegionId: m.originRegionId,
        morale: m.morale,
        stats: parseMercStats(m.stats),
      },
      f,
      this.host.data.stats,
    );
    const lineage = classLineage(f.classById, m.classId);
    return {
      id: entityId("mercenary", m.id),
      ownerId: st.owner.player.id,
      kind: "mercenary",
      refId: m.id,
      defId: `merc:${m.classId}`,
      // The client builds the localised name from the seed (mercenaryName).
      name: String(m.appearanceSeed),
      level: m.level,
      line: cls.line,
      role: cls.role,
      era: null,
      stats,
      attackRange: cls.attackRange,
      attackIntervalMs: cls.attackIntervalMs,
      moveSpeed: cls.moveSpeed,
      weaponModel: cls.weaponModel,
      skills: lineage.flatMap((c) => {
        const def = f.skillById.get(c.skill);
        return def ? [{ def, tier2: false }] : [];
      }),
      hp: null,
      taunts: lineage.some((c) => c.taunts),
      mode: st.mode,
    };
  }

  private generalSpawn(st: FollowerState, g: GeneralRow): FollowerSpawn {
    const f = this.f;
    const def = f.generalById.get(g.generalDefId)!;
    const eff = rankMeets(st.owner.prog.courtRank, def.requiredRank)
      ? 1
      : f.stars.loyalty.underRankEffectiveness;
    return {
      id: entityId("general", g.id),
      ownerId: st.owner.player.id,
      kind: "general",
      refId: g.id,
      defId: `gen:${g.generalDefId}`,
      name: def.name.en,
      level: g.level,
      line: null,
      role: def.role,
      era: def.era,
      stats: generalCombatStats(def, g.level, g.stars, f.stars, eff),
      attackRange: def.attackRange,
      attackIntervalMs: def.attackIntervalMs,
      moveSpeed: def.moveSpeed,
      weaponModel: def.weaponModel,
      skills: def.skills.flatMap((id) => {
        const s = f.skillById.get(id);
        return s ? [{ def: s, tier2: g.stars >= f.stars.skillTier2Star }] : [];
      }),
      hp: null,
      taunts: false,
      mode: st.mode,
    };
  }

  // ───────────────────────────── EXP, growth, injuries, loyalty ─────────────────────────────

  private gainExp(st: FollowerState, fe: FollowerEnt, exp: number) {
    if (fe.kind === "mercenary") {
      const m = st.mercs.get(fe.refId);
      if (!m) return;
      const traits = parseTraits(m.traits).flatMap((id) => this.f.traits.find((t) => t.id === id) ?? []);
      const bonus = traits.reduce((s, t) => s + (t.effects.expBonus ?? 0), 0);
      const r = applyMercExp(m, Math.max(1, Math.round(exp * (1 + bonus))), this.f.merc, m.tier);
      if (r.level === m.level && r.exp === m.exp) return;
      m.level = r.level;
      m.exp = r.exp;
      st.dirtyMercs.add(m.id);
      if (r.levelsGained === 0) return;
      // GAME_SPEC 5.2.4: one growth roll per level gained (the tonic boosts the first).
      const cls = this.f.classById.get(m.classId)!;
      const stats = parseMercStats(m.stats);
      const total = { str: 0, agi: 0, int: 0, vit: 0, spi: 0, hp: 0 };
      const leaps = new Set<string>();
      for (let i = 0; i < r.levelsGained; i++) {
        const g = rollGrowth(cls.growthRates, m.quality, traits, this.f.merc.growth, this.host.rng, m.tonic);
        m.tonic = false;
        for (const k of Object.keys(total) as (keyof typeof total)[]) {
          stats.growth[k] += g.gains[k];
          total[k] += g.gains[k];
        }
        for (const l of g.leaps) leaps.add(l);
      }
      m.stats = { spread: stats.spread, growth: stats.growth };
      const msg: FollowerGrowthMsg = { mercenaryId: m.id, level: m.level, gains: total, leaps: [...leaps] };
      st.owner.client.send("followerGrowth", msg);
      void this.flush(st).catch((err) => this.host.log?.("follower save failed", { err: String(err) }));
      this.reconcile(st);
      this.send(st);
    } else {
      const g = st.generals.get(fe.refId);
      if (!g) return;
      const r = applyExp(g, Math.max(1, Math.round(exp)), this.f.stars.expCurve, this.f.stars.maxLevel);
      if (r.level === g.level && r.exp === g.exp) return;
      g.level = r.level;
      g.exp = r.exp;
      st.dirtyGenerals.add(g.id);
      if (r.levelsGained === 0) return;
      const ev: FollowerEventMsg = { kind: "levelUp", followerKind: "general", id: g.id, level: g.level };
      st.owner.client.send("followerEvent", ev);
      void this.flush(st).catch((err) => this.host.log?.("follower save failed", { err: String(err) }));
      this.reconcile(st);
      this.send(st);
    }
  }

  /** HP 0: injured, rests restMinutes in the barracks (no permanent death, GAME_SPEC 5.2.4). */
  private injured(st: FollowerState, fe: FollowerEnt, now: number) {
    const until = new Date(now + this.f.config.injury.restMinutes * 60_000);
    const row = fe.kind === "mercenary" ? st.mercs.get(fe.refId) : st.generals.get(fe.refId);
    if (row) row.injuredUntil = until;
    this.sim.despawn(fe.id);
    void this.store
      .injure(st.characterId, fe.kind, fe.refId, until)
      .catch((err) => this.host.log?.("injury save failed", { err: String(err) }));
    const ev: FollowerEventMsg = { kind: "injured", followerKind: fe.kind, id: fe.refId };
    st.owner.client.send("followerEvent", ev);
    this.reconcile(st);
    this.send(st);
  }

  /** GAME_SPEC 5.3.4: loyalty rises while the owner's rank is enough, falls while it is not (and with some bonds). */
  private loyaltyTick(st: FollowerState, minutes: number, now: number) {
    const cfg = this.f.stars.loyalty;
    const inCombat = now - st.owner.player.lastCombatAt < this.host.data.config.combat.inCombatMs * 6;
    const bonds = this.f.bonds.filter((b) => st.bonds.includes(b.id));
    for (const fe of this.sim.ownerFollowers(st.owner.player.id)) {
      if (fe.kind !== "general") continue;
      const g = st.generals.get(fe.refId);
      const def = g && this.f.generalById.get(g.generalDefId);
      if (!g || !def) continue;
      let delta = rankMeets(st.owner.prog.courtRank, def.requiredRank)
        ? cfg.gainPerMinute
        : -cfg.lossPerMinuteUnderRank;
      if (inCombat)
        for (const b of bonds)
          if (b.members.includes(def.id)) delta -= b.effects.loyaltyLossPerMinuteInCombat ?? 0;
      const before = st.loyalty.get(g.id) ?? g.loyalty;
      const after = Math.max(0, Math.min(cfg.max, before + delta * minutes));
      st.loyalty.set(g.id, after);
      if (Math.round(after) !== g.loyalty) {
        g.loyalty = Math.round(after);
        st.dirtyGenerals.add(g.id);
      }
    }
  }

  private reportWages(
    st: FollowerState,
    w: { paid: number; unpaidMercs: number; deserted: { seed: number }[] },
  ) {
    if (w.paid > 0 || w.unpaidMercs > 0) {
      const ev: FollowerEventMsg = { kind: "wages", paid: w.paid, unpaid: w.unpaidMercs };
      st.owner.client.send("followerEvent", ev);
    }
    if (w.deserted.length) {
      const ev: FollowerEventMsg = { kind: "deserted", names: w.deserted.map((d) => d.seed) };
      st.owner.client.send("followerEvent", ev);
    }
  }

  // ───────────────────────────── messages ─────────────────────────────

  send(st: FollowerState) {
    if (st.closed) return;
    const now = this.host.now();
    const rank = st.owner.prog.courtRank;
    const lim = this.limits(st);
    const b = this.f.config.barracks;
    const msg: FollowersMsg = {
      mercenaries: [...st.mercs.values()].map((m) => this.store.mercView(m, now)),
      generals: [...st.generals.values()].map((g) => this.store.generalView(g, rank, now)),
      barracks: {
        used: st.mercs.size,
        capacity: st.capacity,
        max: b.max,
        nextExpandCost: this.store.nextExpandCost(st.capacity),
      },
      generalRoster: {
        used: st.generals.size,
        capacity: st.generalCapacity,
        max: this.f.config.generalRoster.max,
      },
      autoMerge: st.autoMerge,
      slots: { ...lim.all, inInstance: this.host.inInstance },
      summonPoints: st.summonPoints,
      jade: st.jade,
      boundJade: st.boundJade,
      pity: st.pity,
      mode: st.mode,
      bonds: st.bonds,
      asOf: now,
    };
    st.owner.client.send("followers", msg);
  }

  private fail(owner: FollowerOwner, code: string) {
    owner.client.send("error", { code });
  }

  private state(owner: FollowerOwner): FollowerState | null {
    const st = this.states.get(owner.player.id);
    if (!st) this.fail(owner, "followers_loading");
    return st ?? null;
  }

  /** The follower NPC of `role` in range (sends the error itself). */
  private atNpc(owner: FollowerOwner, npcId: string, role: "recruiter" | "drill_master"): boolean {
    const npc = this.f.config.npcs.find((n) => n.id === npcId);
    if (!npc || npc.role !== role) {
      this.fail(owner, "unknown_npc");
      return false;
    }
    return this.host.npcInRange(owner, npcId);
  }

  private campRegion(npcId: string): string {
    const p = this.f.config.placements.find((x) => x.zoneId === this.host.zoneId && x.npcId === npcId);
    return p?.regionId ?? this.host.regionId ?? this.f.recruit.defaultRegionId;
  }

  private campId(npcId: string) {
    return `${this.host.zoneId}:${npcId}`;
  }

  private sendCamp(
    owner: FollowerOwner,
    npcId: string,
    pool: { applicants: (Applicant | null)[]; expiresAt: number },
  ) {
    const msg: RecruitCampMsg = {
      npcId,
      applicants: pool.applicants.map((a, i) => (a ? this.store.applicantView(i, a) : null)),
      refreshesAt: pool.expiresAt,
      refreshCost: this.f.recruit.refreshCostSilver,
    };
    owner.client.send("recruitCamp", msg);
  }

  /** Run a store request after writing memory progress, then reload, answer and refresh the bag if asked. */
  private async op<T>(
    owner: FollowerOwner,
    run: (st: FollowerState) => Promise<StoreResult<T>>,
    after: {
      inventory?: boolean;
      authoritative?: (v: T) => string[];
      then?: (st: FollowerState, v: T) => void;
    },
  ): Promise<void> {
    const st = this.state(owner);
    if (!st) return;
    await this.flush(st);
    const r = await run(st);
    if (!r.ok) return this.fail(owner, r.reason);
    await this.reload(st, new Set(after.authoritative?.(r.value) ?? []));
    after.then?.(st, r.value);
    this.send(st);
    if (after.inventory) await this.host.sendInventory(owner);
  }

  readonly handlers: FollowerHandlers = {
    followers: (s) => {
      const st = this.state(s);
      if (st) this.send(st);
    },
    recruitOpen: async (s, m) => {
      if (!this.atNpc(s, m.npcId, "recruiter")) return;
      const pool = await this.store.recruitPool(
        s.player.characterId,
        this.campId(m.npcId),
        this.campRegion(m.npcId),
        this.host.now(),
        this.host.rng,
      );
      this.sendCamp(s, m.npcId, pool);
    },
    recruitRefresh: async (s, m) => {
      if (!this.atNpc(s, m.npcId, "recruiter")) return;
      const r = await this.store.refreshPool(
        s.player.characterId,
        this.campId(m.npcId),
        this.campRegion(m.npcId),
        this.host.now(),
        this.host.rng,
        m.useNotice ?? false,
      );
      if (!r.ok) return this.fail(s, r.reason);
      this.sendCamp(s, m.npcId, r.value);
      await this.host.sendInventory(s);
    },
    hireMercenary: async (s, m) => {
      if (!this.atNpc(s, m.npcId, "recruiter")) return;
      await this.op(
        s,
        () => this.store.hire(s.player.characterId, this.campId(m.npcId), m.slot, this.host.now()),
        {
          inventory: true,
        },
      );
      const pool = await this.store.recruitPool(
        s.player.characterId,
        this.campId(m.npcId),
        this.campRegion(m.npcId),
        this.host.now(),
        this.host.rng,
      );
      this.sendCamp(s, m.npcId, pool);
    },
    dismissMercenary: (s, m) => this.op(s, () => this.store.dismiss(s.player.characterId, m.mercenaryId), {}),
    promoteMercenary: async (s, m) => {
      if (!this.atNpc(s, m.npcId, "drill_master")) return;
      await this.op(s, () => this.store.promote(s.player.characterId, m.mercenaryId, m.classId), {
        inventory: true,
        then: (st, row) => {
          const ev: FollowerEventMsg = { kind: "promoted", mercenaryId: row.id, classId: row.classId };
          st.owner.client.send("followerEvent", ev);
        },
      });
    },
    changeMercenaryLine: async (s, m) => {
      if (!this.atNpc(s, m.npcId, "drill_master")) return;
      await this.op(s, () => this.store.changeLine(s.player.characterId, m.mercenaryId, m.classId), {
        inventory: true,
      });
    },
    useGrowthTonic: (s, m) =>
      this.op(s, () => this.store.useTonic(s.player.characterId, m.mercenaryId), {
        inventory: true,
        authoritative: () => [m.mercenaryId],
      }),
    healFollower: (s, m) =>
      this.op(s, () => this.store.heal(s.player.characterId, m.kind, m.id, this.host.now()), {
        inventory: true,
      }),
    deployFollower: (s, m) => {
      const st = this.state(s);
      if (!st) return;
      const lim = this.limits(st);
      return this.op(
        s,
        () =>
          this.store.setDeployed(
            s.player.characterId,
            m.kind,
            m.id,
            true,
            { slots: lim.slots, maxGenerals: lim.maxGenerals },
            this.host.now(),
          ),
        {},
      );
    },
    recallFollower: (s, m) =>
      this.op(
        s,
        () =>
          this.store.setDeployed(s.player.characterId, m.kind, m.id, false, { slots: 0, maxGenerals: 0 }, 0),
        {},
      ),
    followerCommand: (s, m) => {
      const st = this.state(s);
      if (!st) return;
      st.mode = m.mode;
      const cfg = this.f.stars.loyalty;
      for (const fe of this.sim.ownerFollowers(s.player.id)) {
        // GAME_SPEC 5.3.4: a general with low loyalty may ignore the order.
        if (fe.kind === "general") {
          const g = st.generals.get(fe.refId);
          if (g && g.loyalty < cfg.disobeyBelow && this.host.rng() < cfg.disobeyChance) {
            const ev: FollowerEventMsg = { kind: "disobeyed", generalDefId: g.generalDefId };
            s.client.send("followerEvent", ev);
            continue;
          }
        }
        this.sim.setMode(fe.id, m.mode);
      }
      this.send(st);
    },
    expandBarracks: (s) =>
      this.op(s, () => this.store.expandBarracks(s.player.characterId), { inventory: true }),
    summonGenerals: (s, m) =>
      this.op(
        s,
        () =>
          this.store.summon(s.player.characterId, m.bannerId, m.count, m.pay, this.host.now(), this.host.rng),
        {
          inventory: true,
          authoritative: (v) => v.autoMerged.map((x) => x.rowId),
          then: (st, v) => {
            const msg: SummonResultMsg = {
              bannerId: m.bannerId,
              results: v.results.map((r) => ({
                generalId: r.generalId,
                rarity: r.rarity,
                forced: r.forced,
                isNew: r.isNew,
                ...(r.soulItemId ? { soulItemId: r.soulItemId } : {}),
              })),
              pointsGained: v.pointsGained,
              paidWith: v.paidWith,
              autoMerged: v.autoMerged.map((x) => ({ generalId: x.generalId, stars: x.stars })),
            };
            st.owner.client.send("summonResult", msg);
          },
        },
      ),
    mergeGenerals: (s, m) =>
      this.op(s, () => this.store.merge(s.player.characterId, m.targetId, m.materialId ?? null, m.confirm), {
        inventory: true,
        authoritative: () => [m.targetId],
        then: (st, v) => {
          const ev: FollowerEventMsg = {
            kind: "merged",
            generalId: m.targetId,
            stars: v.stars,
            manuals: v.manuals,
          };
          st.owner.client.send("followerEvent", ev);
        },
      }),
    setAutoMerge: (s, m) =>
      this.op(s, () => this.store.setAutoMerge(s.player.characterId, m.enabled), {
        authoritative: (v) => v.map((x) => x.rowId),
        then: (st, v) => {
          for (const x of v) {
            const ev: FollowerEventMsg = { kind: "merged", generalId: x.rowId, stars: x.stars, manuals: 0 };
            st.owner.client.send("followerEvent", ev);
          }
        },
      }),
    releaseGeneral: (s, m) =>
      this.op(s, () => this.store.releaseGeneral(s.player.characterId, m.generalId, m.confirm), {}),
    summonShopBuy: (s, m) =>
      this.op(s, () => this.store.shopBuy(s.player.characterId, m.offerId, m.generalId), { inventory: true }),
    useGeneralExpManual: (s, m) =>
      this.op(s, () => this.store.useExpManual(s.player.characterId, m.generalId, m.qty), {
        inventory: true,
        authoritative: () => [m.generalId],
      }),
  };
}

function ahead(mem: { level: number; exp: number }, db: { level: number; exp: number }): boolean {
  return mem.level > db.level || (mem.level === db.level && mem.exp > db.exp);
}

/** A spawned follower whose row changed (level, promotion, stars): new numbers, same place and HP fraction. */
function updateInPlace(f: FollowerEnt, s: FollowerSpawn) {
  const frac = f.hp / Math.max(1, f.stats.maxHp * f.bond.hp);
  const skillsChanged =
    f.skills.length !== s.skills.length || f.skills.some((k, i) => k.def.id !== s.skills[i]!.def.id);
  Object.assign(f, {
    defId: s.defId,
    name: s.name,
    level: s.level,
    line: s.line,
    role: s.role,
    era: s.era,
    stats: s.stats,
    attackRange: s.attackRange,
    attackIntervalMs: s.attackIntervalMs,
    moveSpeed: s.moveSpeed,
    weaponModel: s.weaponModel,
    skills: s.skills,
    taunts: s.taunts,
  });
  if (skillsChanged) f.skillReadyAt = s.skills.map(() => 0);
  f.hp = Math.max(1, Math.round(f.stats.maxHp * f.bond.hp * frac));
}
