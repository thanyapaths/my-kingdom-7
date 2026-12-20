import { performance } from "node:perf_hooks";
import { Room, ServerError, type AuthContext, type Client } from "@colyseus/core";
import { StateView } from "@colyseus/schema";
import {
  ClientMessages,
  gameData,
  rollDrops,
  serverDay,
  synergySkill,
  unspentStatPoints,
  type BotMsg,
  type BotSettings,
  type CampMsg,
  type ClientMessageType,
  type GameData,
  type ItemDef,
  type NpcMsg,
  type NpcOption,
  type ProgressMsg,
  type QuestDef,
  type Rng,
  type SkillFx,
  type SkillsMsg,
  type ZoneChangeMsg,
  // phase 5: equipment
  type CraftingMsg,
  type CraftResultMsg,
  type DismantleResultMsg,
  type EnhanceAnnounceMsg,
  type EnhanceResultMsg,
  type RefineResultMsg,
  courtRank, // phase 6
} from "@mk7/shared";
import type { z } from "zod";
import { authoriseJoin, type JoinCharacter, type JoinRepo } from "../auth.ts";
import { loadZone, portalArrival, type Zone } from "../zones.ts";
import { TickMetrics } from "../sim/tickMetrics.ts";
import {
  World,
  type Ent,
  type KnownSkillState,
  type MonsterEnt,
  type PlayerEnt,
  type WorldEvent,
} from "../sim/world.ts";
import type { GameStore } from "../store.ts";
import {
  ProgressStore,
  skillStates,
  type FormerSchool,
  type ProgressSnapshot,
  type QiWallet,
} from "../progress.ts";
import {
  applyQuestEvent,
  canAccept,
  isComplete,
  isGiver,
  newQuestState,
  questsMessage,
  type QuestEvent,
  type QuestState,
} from "../quests.ts";
import type { RatesService } from "../rates.ts";
import { AfkStore, type BotRecord } from "../afk.ts";
import { Entity, WorldState } from "../state.ts";
import { EquipmentStore } from "../equipment.ts"; // phase 5: equipment
// ── phase 5: followers ──
import { FollowerStore } from "../followers.ts";
import { delegateFollowerHandlers, FollowerController } from "../followerRoom.ts";
import type { FollowerEnt } from "../sim/followerAi.ts";
// ── end phase 5: followers ──
// ── phase 6: court ──
import {
  CourtController,
  createCourtServices,
  delegateCourtHandlers,
  type CourtServices,
} from "../courtRoom.ts";
// ── end phase 6: court ──
// ── phase 7: Item Mall and top-up ──
import type { WalletEvent } from "@mk7/shared";
import { MallStore } from "../mall.ts";
import { delegateMallHandlers, MallController } from "../mallRoom.ts";
// ── end phase 7 ──

export interface WorldDeps {
  secret: string;
  serverId: string;
  repo: JoinRepo;
  store: GameStore;
  /** Phase 3 progression services; built from `store` when omitted. */
  progress?: ProgressStore;
  rates: RatesService;
  /** Phase 4 bot/camp services; built from `store` when omitted. */
  afk?: AfkStore;
  /**
   * Server clock (epoch ms) for bot time, daily resets and the offline camp. Injected so tests can move time; never
   * anything the client sends. Defaults to Date.now.
   */
  now?: () => number;
  /** RNG for the offline camp drops (server side). Defaults to Math.random. */
  campRng?: Rng;
  /** Phase 5: equipment services (enhance, craft, refine, dismantle); built from `store` when omitted. */
  equipment?: EquipmentStore;
  // ── phase 5: followers ──
  /** Follower services; built from `store` when omitted. */
  followers?: FollowerStore;
  /** RNG for recruiting, growth rolls, summons and the follower AI. Defaults to Math.random. */
  followerRng?: Rng;
  // ── end phase 5: followers ──
  // ── phase 6: court ──
  /** Court services (ranks, favour, exam, memorials); built from `store` when omitted. */
  court?: CourtServices;
  // ── end phase 6: court ──
  /** Phase 7: Item Mall services; built from `store` when omitted. */
  mall?: MallStore;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

let deps: WorldDeps | undefined;
/** Rooms are created by the matchmaker, so dependencies are provided once per process. */
export function configureWorld(d: WorldDeps) {
  deps = d;
}

/** Every live room, for /metrics and the load test. */
export const liveRooms = new Set<WorldRoom>();

/**
 * Metres a "usePortal" may come from outside the gate's ring: the client sends it as soon as its predicted position
 * is inside, a moment before the server has moved the character that far. Kept below the arrival clearance
 * (zones.ts) so arriving next to a gate never counts as standing in it.
 */
const PORTAL_SLACK = 1.5;

interface ClientAuth {
  accountId: string;
  sessionId: string;
  character: JoinCharacter;
}
type GameClient = Client<{ auth: ClientAuth }>;

/** Character build kept in memory for the session (the World holds the combat-relevant part). */
interface SessionProgress {
  school: string | null;
  schoolTier: number;
  formerSchools: FormerSchool[];
  freeStatResets: number;
  rankMilitary: number;
  // ── phase 6: court ──
  rankCivil: number;
  /** The better of the two rank lines (1 best, 0 none); follower slots and requirements use it. */
  courtRank: number;
  // ── end phase 6: court ──
  hotbar: (string | null)[];
  quests: Map<string, QuestState>;
}

interface Session {
  client: GameClient;
  player: PlayerEnt;
  visible: Set<string>;
  lastSave: number;
  itemCooldownUntil: number;
  prog: SessionProgress;
  /** Set once the character has been moved to another zone (zoneChange sent); later messages are ignored. */
  transfer: { zoneId: string; x: number; z: number; facing: number } | null;
  bot: BotSession;
}

/**
 * The loyal-guard bot for one session (GAME_SPEC 3.3). The automation runs on the client and sends ordinary intents;
 * the server only meters edict-token time by its own clock and applies the 0.8 gain multiplier while active.
 */
interface BotSession {
  settings: BotSettings | null;
  active: boolean;
  /** Stored seconds as last written to the database (grants and settled use applied as deltas). */
  seconds: number;
  /** Server time up to which use has been settled (meaningful while active). */
  since: number;
  /** Ledger reference of the current run. */
  runRef: string;
  lastGrantDay: string | null;
  purchaseDay: string | null;
  purchasesToday: number;
  granting: boolean;
  stoppedReason?: "tokens" | "zone" | "dead";
}

type FxEvent = Extract<WorldEvent, { t: "hit" | "death" | "skill" | "buff" | "heal" }> | SkillFx;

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
  /** npcId → position in this zone (zone meta), for talk/shop/join range checks. */
  private npcPos = new Map<string, { x: number; z: number }>();
  /** Instances (graduation battle) belong to one character (GAME_SPEC 4.3.1 "ดันเจี้ยนเดี่ยว"). */
  private ownerCharacterId: string | null = null;
  private progressStore?: ProgressStore;
  private afkStore?: AfkStore;
  private equipmentStore?: EquipmentStore; // phase 5: equipment
  private lastBotDayCheck = 0;
  metrics!: TickMetrics;
  /** Time spent encoding and sending state patches (per-client AOI views included). */
  patchMetrics!: TickMetrics;
  /** AOI bucket refreshed this tick (see tick). */
  private lastAoi = 0;
  private ratesVersion = 0;
  // ── phase 5: followers ──
  followers!: FollowerController;
  // ── end phase 5: followers ──
  // ── phase 6: court ──
  court!: CourtController;
  // ── end phase 6: court ──
  mall!: MallController; // phase 7

  override maxClients = gameData().config.server.zoneSoftCap;
  override maxMessagesPerSecond = 40;

  get deps(): WorldDeps {
    if (!deps) throw new Error("configureWorld() was not called");
    return deps;
  }

  get progress(): ProgressStore {
    this.progressStore ??=
      this.deps.progress ?? new ProgressStore(this.deps.store.prisma, this.deps.store, this.data);
    return this.progressStore;
  }

  get afk(): AfkStore {
    this.afkStore ??= this.deps.afk ?? new AfkStore(this.deps.store, this.data);
    return this.afkStore;
  }

  // phase 5: equipment
  get equipment(): EquipmentStore {
    this.equipmentStore ??= this.deps.equipment ?? new EquipmentStore(this.deps.store, this.data);
    return this.equipmentStore;
  }

  /** The server clock (injectable for tests). Client-supplied times are never used. */
  private nowMs(): number {
    return this.deps.now?.() ?? Date.now();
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
    toggleMount: async (s) => {
      if (s.player.mount) return this.toggleMount(s, null);
      const [best] = await this.deps.store.bagMounts(s.player.characterId);
      if (!best) return this.fail(s, "no_mount");
      await this.toggleMount(s, best);
    },
    respawn: (s) => {
      if (!this.world.respawn(s.player.id)) s.client.send("error", { code: "cannot_respawn" });
    },
    equip: async (s, m) => {
      const r = await this.deps.store.equip(s.player.characterId, m.itemId, s.player.level);
      if (!r.ok) return s.client.send("error", { code: r.reason });
      await this.refreshEquipment(s);
      for (const e of s.player.equipment) this.questEvent(s, { type: "equip", slot: e.slot });
    },
    unequip: async (s, m) => {
      const r = await this.deps.store.unequip(s.player.characterId, m.slot);
      if (!r.ok) return s.client.send("error", { code: r.reason });
      await this.refreshEquipment(s);
    },
    useItem: async (s, m) => {
      if (s.player.dead) return;
      const now = Date.now();
      const [mount] = await this.deps.store.bagMounts(s.player.characterId, m.itemId);
      if (mount) return this.toggleMount(s, mount);
      if (now < s.itemCooldownUntil) return s.client.send("error", { code: "cooldown" });
      if (await this.mall.tryUse(s, m.itemId)) return this.onItemUsed(s, "exp_elixir"); // phase 7: EXP elixir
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
    discardItem: async (s, m) => {
      const r = await this.deps.store.discard(s.player.characterId, m.itemId);
      if (!r.ok) return s.client.send("error", { code: r.reason });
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

    // ── phase 3 ──
    useSkill: (s, m) => {
      if (m.targetId && !s.visible.has(m.targetId)) return this.fail(s, "bad_target");
      const r = this.world.useSkill(s.player.id, m.skillId, m);
      if (!r.ok) return this.fail(s, r.code);
      this.sendSkills(s);
    },
    study: async (s, m) => {
      const p = s.player;
      const r = await this.progress.study(p.characterId, m.itemId, {
        level: p.level,
        spi: p.baseStats.spi + (p.bonuses.flat.spi ?? 0),
        qi: this.qiWallet(p),
        rng: Math.random,
      });
      if (!r.ok) return this.fail(s, r.reason);
      if (r.value.enlightened) s.client.send("fx", [{ t: "enlightened", skillId: r.value.skillId }]);
      await this.refreshProgress(s);
      this.questEvent(s, { type: "study" });
      await this.sendInventory(s);
    },
    upgradeSkill: async (s, m) => {
      const r = await this.progress.upgradeSkill(s.player.characterId, m.skillId, {
        school: s.prog.school,
        qi: this.qiWallet(s.player),
      });
      if (!r.ok) return this.fail(s, r.reason);
      await this.refreshProgress(s);
      if (r.value.level === 10) await this.sendInventory(s);
    },
    setHotbar: async (s, m) => {
      if (m.slots.some((id) => id !== null && !s.player.skills.has(id))) return this.fail(s, "unknown_skill");
      s.prog.hotbar = [...m.slots];
      await this.progress.saveHotbar(s.player.characterId, s.prog.hotbar);
      this.sendSkills(s);
    },
    openMeridian: async (s, m) => {
      const r = await this.progress.openMeridian(s.player.characterId, m.meridianId, {
        level: s.player.level,
        qi: this.qiWallet(s.player),
      });
      if (!r.ok) return this.fail(s, r.reason);
      await this.refreshProgress(s);
    },
    allocateStats: async (s, m) => {
      const r = await this.progress.allocateStats(s.player.characterId, m, s.player.level);
      if (!r.ok) return this.fail(s, r.reason);
      this.world.setBaseStats(s.player.id, r.value);
      this.sendProgress(s);
    },
    resetStats: async (s) => {
      const r = await this.progress.resetStats(s.player.characterId);
      if (!r.ok) return this.fail(s, r.reason);
      this.world.setBaseStats(s.player.id, r.value.stats);
      await this.refreshProgress(s);
      if (r.value.usedScroll) await this.sendInventory(s);
    },
    setStance: async (s, m) => {
      const code = this.world.setStance(s.player.id, m.stance);
      if (code) return this.fail(s, code);
      this.sendProgress(s);
      await this.progress.saveStance(s.player.characterId, m.stance);
    },
    npcTalk: (s, m) => {
      if (!this.npcInRange(s, m.npcId)) return;
      this.questEvent(s, { type: "talk", npcId: m.npcId });
      if (this.followers.talk(s, m.npcId)) return; // phase 5: recruiter / drill master
      if (this.court.talk(s, m.npcId)) return; // phase 6: court envoy
      const msg: NpcMsg = { npcId: m.npcId, options: this.npcOptions(s, m.npcId) };
      s.client.send("npc", msg);
    },
    acceptQuest: async (s, m) => {
      const def = this.data.quests.find((q) => q.id === m.questId);
      if (!def || !canAccept(this.data, def, this.questCtx(s))) return this.fail(s, "quest_unavailable");
      const giver = this.giverNpc(s, def);
      if (!giver || !this.npcInRange(s, giver)) return;
      const state = newQuestState(def);
      // Objectives already satisfied by the current state count straight away: the weapon already worn, and
      // "report to X" when X is the one handing out the quest.
      def.objectives.forEach((o, i) => {
        if (o.type === "equip" && s.player.equipment.some((e) => !o.slot || e.slot === o.slot))
          state.counts[i] = o.count;
        if (o.type === "talk" && o.npcId === giver) state.counts[i] = o.count;
      });
      const r = await this.progress.acceptQuest(s.player.characterId, def, state);
      if (!r.ok) return this.fail(s, r.reason);
      s.prog.quests.set(def.id, state);
      this.sendQuests(s);
      if (def.onAccept?.items?.length) await this.sendInventory(s);
    },
    turnInQuest: async (s, m) => {
      const def = this.data.quests.find((q) => q.id === m.questId);
      const state = s.prog.quests.get(m.questId);
      if (!def || !state || state.status !== "active") return this.fail(s, "quest_not_active");
      if (!isComplete(def, state.counts)) return this.fail(s, "quest_incomplete");
      const giver = this.giverNpc(s, def);
      if (!giver || !this.npcInRange(s, giver)) return;
      const p = s.player;
      // Bot time already used is written first, so the cap is checked against the real balance.
      if (def.rewards.botSeconds) this.settleBot(s);
      const r = await this.progress.turnInQuest(p.characterId, def, { level: p.level, exp: p.exp });
      if (!r.ok) return this.fail(s, r.reason);
      state.status = "completed";
      if (r.value.exp > 0) this.world.grant(p, r.value.exp, 0);
      if (def.rewards.botSeconds) {
        s.bot.seconds += r.value.botSeconds;
        this.sendBot(s);
      }
      this.sendQuests(s);
      if (r.value.silver > 0 || r.value.items.length > 0) await this.sendInventory(s);
    },
    buy: async (s, m) => {
      const npc = this.data.npcs.find((n) => n.id === m.npcId);
      if (!npc?.shopId) return this.fail(s, "not_a_shop");
      if (!this.npcInRange(s, m.npcId)) return;
      const r = await this.progress.buy(s.player.characterId, npc.shopId, m.itemId, m.qty);
      if (!r.ok) return this.fail(s, r.reason);
      s.client.send("shopDone", { kind: "buy", silver: -r.value.spent, count: m.qty, itemDefId: m.itemId });
      await this.sendInventory(s);
    },
    sell: async (s, m) => {
      if (!this.nearShop(s)) return;
      const r = await this.progress.sellMany(s.player.characterId, [{ itemId: m.itemId, qty: m.qty }]);
      if (!r.ok) return this.fail(s, r.reason);
      s.client.send("shopDone", { kind: "sell", silver: r.value.earned, count: r.value.sold });
      await this.sendInventory(s);
    },
    // Several bag stacks at once (the shop's "sell selected"); all or nothing.
    sellMany: async (s, m) => {
      if (!this.nearShop(s)) return;
      const r = await this.progress.sellMany(s.player.characterId, m.items);
      if (!r.ok) return this.fail(s, r.reason);
      s.client.send("shopDone", { kind: "sell", silver: r.value.earned, count: r.value.sold });
      await this.sendInventory(s);
    },
    // Undo a sale: the item comes back for what it sold for.
    buyback: async (s, m) => {
      if (!this.nearShop(s)) return;
      const r = await this.progress.buyback(s.player.characterId, m.itemId);
      if (!r.ok) return this.fail(s, r.reason);
      s.client.send("shopDone", { kind: "buyback", silver: -r.value.spent, count: 1 });
      await this.sendInventory(s);
    },
    joinSchool: async (s, m) => {
      const school = this.data.schools.find((x) => x.id === m.schoolId);
      if (!school) return this.fail(s, "unknown_school");
      if (!this.npcInRange(s, school.masterNpcId)) return;
      // phase 6: the rank line is chosen with the school; the court ledger row is written in the same transaction.
      const r = await this.progress.joinSchool(s.player.characterId, m.schoolId, m.line, (tx, line, rank) =>
        this.court.services.court.joinedLine(tx, s.player.characterId, line, rank, this.nowMs()),
      );
      if (!r.ok) return this.fail(s, r.reason);
      s.player.trial = null;
      await this.refreshProgress(s);
      this.sendQuests(s);
      await this.sendInventory(s);
    },
    advanceTier: async (s) => {
      const school = this.data.schools.find((x) => x.id === s.prog.school);
      if (!school) return this.fail(s, "no_school");
      if (!this.npcInRange(s, school.masterNpcId)) return;
      const r = await this.progress.advanceTier(s.player.characterId, s.player.level);
      if (!r.ok) return this.fail(s, r.reason);
      await this.refreshProgress(s);
      this.sendQuests(s);
      await this.sendInventory(s);
    },
    resignSchool: async (s) => {
      const r = await this.progress.resignSchool(s.player.characterId);
      if (!r.ok) return this.fail(s, r.reason);
      await this.refreshProgress(s);
      this.sendQuests(s);
      await this.sendInventory(s);
    },
    choosePath: async (s, m) => {
      const r = await this.progress.choosePath(s.player.characterId, m.slot, m.pathId, s.player.level);
      if (!r.ok) return this.fail(s, r.reason);
      await this.refreshProgress(s);
    },
    trySchoolSkill: (s, m) => {
      const skill = this.data.skills.find((k) => k.school === m.schoolId && k.trialSignature);
      if (!skill) return this.fail(s, "no_trial_skill");
      if (s.prog.school || s.prog.schoolTier > 0) return this.fail(s, "not_recruit");
      if (!this.world.inArea(s.player, "trial_ground")) return this.fail(s, "not_in_trial_ground");
      this.world.grantTrialSkill(s.player.id, skill.id, this.data.config.skills.trialDurationMs);
      this.sendSkills(s);
    },
    startGraduation: async (s) => {
      const def = this.graduationQuest();
      const state = def && s.prog.quests.get(def.id);
      if (!def?.instanceZoneId || !state || state.status !== "active" || isComplete(def, state.counts))
        return this.fail(s, "quest_not_active");
      if (this.zone.def.kind !== "zone") return this.fail(s, "already_in_instance");
      const giver = this.giverNpc(s, def);
      if (!giver || !this.npcInRange(s, giver)) return;
      await this.transfer(s, def.instanceZoneId);
    },
    leaveInstance: async (s) => {
      const back = this.zone.def.kind === "instance" ? this.zone.def.returnZoneId : undefined;
      if (!back) return this.fail(s, "not_in_instance");
      await this.transfer(s, back);
    },
    usePortal: async (s, m) => {
      const portal = this.zone.meta.portals.find((p) => p.id === m.portalId);
      if (!portal) return this.fail(s, "unknown_portal");
      if (s.player.dead) return this.fail(s, "dead");
      const slack = PORTAL_SLACK;
      if (Math.hypot(s.player.x - portal.x, s.player.z - portal.z) > portal.radius + slack)
        return this.fail(s, "portal_too_far");
      await this.transfer(s, portal.targetZoneId, this.zone.def.id);
    },

    // ── phase 4: bot and offline camp (GAME_SPEC 3.3–3.4) ──
    setBotSettings: async (s, m) => {
      const cfg = this.data.bot;
      const st = m.settings;
      if (st.huntRadius < cfg.huntRadius.min || st.huntRadius > cfg.huntRadius.max)
        return this.fail(s, "bad_hunt_radius");
      if (st.targetMonsterIds.some((id) => !this.data.monsterById.has(id)))
        return this.fail(s, "unknown_monster");
      if (st.skillOrder.length > cfg.maxSkills) return this.fail(s, "too_many_skills");
      if (st.skillOrder.some((id) => !s.player.skills.has(id))) return this.fail(s, "unknown_skill");
      const settings: BotSettings = {
        ...st,
        targetMonsterIds: [...new Set(st.targetMonsterIds)],
        skillOrder: [...new Set(st.skillOrder)],
        keepGrades: [...new Set(st.keepGrades)],
      };
      await this.afk.saveBotSettings(s.player.characterId, settings);
      s.bot.settings = settings;
      // Same objective in memory, or the next quest save would overwrite the database (tutorial lesson 5).
      this.questEvent(s, { type: "bot_setup" });
      this.sendBot(s);
    },
    botStart: (s) => {
      const b = s.bot;
      if (b.active) return this.sendBot(s);
      if (!b.settings) return this.fail(s, "bot_no_settings");
      if (this.zone.def.kind !== "zone") return this.fail(s, "bot_not_here");
      if (s.player.dead) return this.fail(s, "dead");
      if (b.seconds <= 0) return this.fail(s, "bot_no_time");
      const now = this.nowMs();
      b.active = true;
      b.since = now;
      b.runRef = `bot:${this.roomId}:${now}`;
      b.stoppedReason = undefined;
      s.player.gainMultiplier = this.data.bot.expQiMultiplier;
      this.sendBot(s);
    },
    botStop: (s) => {
      this.stopBot(s);
    },
    buyBotTime: async (s) => {
      this.settleBot(s);
      const r = await this.afk.buyBotTime(s.player.characterId, this.nowMs());
      if (!r.ok) return this.fail(s, r.reason);
      s.bot.seconds += r.value.added;
      s.bot.purchaseDay = r.value.day;
      s.bot.purchasesToday = r.value.purchasesToday;
      this.sendBot(s);
      await this.sendInventory(s);
    },
    claimCamp: async (s) => {
      const p = s.player;
      const r = await this.afk.claimCamp(p.characterId, { level: p.level, exp: p.exp, qi: p.qi });
      if (!r.ok) return this.fail(s, r.reason);
      const got = r.value.pending;
      // Same EXP/qi in memory (level-ups as from kills); the camp reward is not reduced by the bot multiplier.
      if (got.exp > 0 || got.qi > 0) this.world.grant(p, got.exp, got.qi);
      s.client.send("camp", await this.afk.camp(p.characterId));
      await this.sendInventory(s);
    },
    upgradeCamp: async (s) => {
      const r = await this.afk.upgradeCamp(s.player.characterId);
      if (!r.ok) return this.fail(s, r.reason);
      const msg: CampMsg = r.value;
      s.client.send("camp", msg);
      await this.sendInventory(s);
    },

    // ── phase 5: equipment (GAME_SPEC 6) — every action needs a blacksmith in range ──
    enhance: async (s, m) => {
      if (!this.forgeInRange(s)) return;
      const p = s.player;
      const rate = this.deps.rates.multiplier("enhanceSuccess", this.zone.def.id, p.level);
      const r = await this.equipment.enhance(p.characterId, m.itemId, {
        protect: m.protect,
        fortune: m.fortune,
        rate,
      });
      if (!r.ok) return this.fail(s, r.reason);
      const msg: EnhanceResultMsg = r.value.result;
      s.client.send("enhanceResult", msg);
      // TODO(GAME_SPEC 6.1): announce to the whole region (แคว้น) once cross-room chat exists (world-service, phase 8).
      if (r.value.announce) {
        const ann: EnhanceAnnounceMsg = { name: p.name, itemDefId: msg.itemDefId, level: msg.to };
        this.broadcast("enhanceAnnounce", ann);
      }
      if (r.value.equipped) await this.refreshEquipment(s);
      else await this.sendInventory(s);
    },
    craft: async (s, m) => {
      if (!this.forgeInRange(s)) return;
      const p = s.player;
      const rate = this.deps.rates.multiplier("craftGreatSuccess", this.zone.def.id, p.level);
      const r = await this.equipment.craft(p.characterId, m.recipeId, {
        ...(m.catalystItemId ? { catalystItemId: m.catalystItemId } : {}),
        rate,
      });
      if (!r.ok) return this.fail(s, r.reason);
      const msg: CraftResultMsg = r.value;
      s.client.send("craftResult", msg);
      await this.sendCrafting(s);
      await this.sendInventory(s);
    },
    refine: async (s, m) => {
      if (!this.forgeInRange(s)) return;
      const r = await this.equipment.refine(s.player.characterId, m.itemId, m.locks);
      if (!r.ok) return this.fail(s, r.reason);
      const { equipped, ...rest } = r.value;
      const msg: RefineResultMsg = rest;
      s.client.send("refineResult", msg);
      if (equipped) await this.refreshEquipment(s);
      else await this.sendInventory(s);
    },
    dismantle: async (s, m) => {
      if (!this.forgeInRange(s)) return;
      const r = await this.equipment.dismantle(s.player.characterId, m.itemId);
      if (!r.ok) return this.fail(s, r.reason);
      const msg: DismantleResultMsg = r.value;
      s.client.send("dismantleResult", msg);
      await this.sendInventory(s);
    },
    learnProfession: async (s, m) => {
      if (!this.forgeInRange(s)) return;
      const r = await this.equipment.learnProfession(s.player.characterId, m.craftType);
      if (!r.ok) return this.fail(s, r.reason);
      const msg: CraftingMsg = r.value;
      s.client.send("crafting", msg);
    },
    learnRecipe: async (s, m) => {
      if (!this.forgeInRange(s)) return;
      const r = await this.equipment.learnRecipe(s.player.characterId, m.recipeId);
      if (!r.ok) return this.fail(s, r.reason);
      const msg: CraftingMsg = r.value;
      s.client.send("crafting", msg);
      await this.sendInventory(s);
    },
    crafting: (s) => this.sendCrafting(s),
    // ── end phase 5: equipment ──
    // ── phase 5: followers (GAME_SPEC 5) — implemented in followerRoom.ts ──
    ...delegateFollowerHandlers(() => this.followers),
    // ── phase 6: court (GAME_SPEC 7) — implemented in courtRoom.ts ──
    ...delegateCourtHandlers(() => this.court),
    // ── phase 7: Item Mall (GAME_SPEC 3.5) — implemented in mallRoom.ts ──
    ...delegateMallHandlers(() => this.mall),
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
    if (!s || s.transfer) return;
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

  override async onCreate(options: { zoneId: string; characterId?: string }) {
    this.data = gameData();
    const def = this.data.maps.find((m) => m.id === options.zoneId);
    if (!def) throw new Error(`unknown zone ${options.zoneId}`);
    if (def.kind === "instance") {
      // Solo instance: one seat, owned by the character it was created for (createServer filters by characterId).
      this.maxClients = 1;
      this.ownerCharacterId = typeof options.characterId === "string" ? options.characterId : null;
    }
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
      rate: (key, p) =>
        this.deps.rates.multiplier(
          key,
          def.id,
          p.level,
          undefined,
          key === "exp" ? (this.mall?.expMultiplier(p.characterId) ?? 1) : 1, // phase 7: EXP elixir / Insight Pill
        ),
      areas: this.zone.meta.areas,
    });
    // ── phase 5: followers ──
    this.followers = new FollowerController(
      {
        world: this.world,
        data: this.data,
        zoneId: def.id,
        regionId: def.regionId,
        inInstance: def.kind === "instance",
        now: () => this.nowMs(),
        rate: (key, level) => this.deps.rates.multiplier(key, def.id, level),
        rng: this.deps.followerRng ?? Math.random,
        npcInRange: (s, npcId) => this.npcInRange(s as Session, npcId),
        sendInventory: (s) => this.sendInventory(s as Session),
        log: this.deps.log,
      },
      this.deps.followers ?? new FollowerStore(this.deps.store, this.data),
    );
    for (const p of this.data.followers.config.placements) {
      if (p.zoneId !== def.id) continue;
      const npc = this.data.followers.config.npcs.find((n) => n.id === p.npcId)!;
      const e = new Entity();
      e.kind = "npc";
      e.defId = p.npcId;
      e.name = npc.name.en;
      e.x = p.x;
      e.z = p.z;
      e.hp = e.maxHp = 1;
      e.facing = 0;
      const id = `n:f:${p.npcId}`;
      this.npcPos.set(p.npcId, { x: p.x, z: p.z });
      this.state.entities.set(id, e);
      this.entities.set(id, e);
      this.npcIds.push(id);
    }
    // ── end phase 5: followers ──
    // ── phase 6: court ──
    this.court = new CourtController(
      {
        world: this.world,
        data: this.data,
        now: () => this.nowMs(),
        npcInRange: (s, npcId) => this.npcInRange(s as Session, npcId),
        sendInventory: (s) => this.sendInventory(s as Session),
        questEvent: (s, ev) => this.questEvent(s as Session, ev),
        ranksChanged: (s) => this.refreshProgress(s as Session),
        log: this.deps.log,
      },
      this.deps.court ?? createCourtServices(this.deps.store, this.data, this.deps.serverId),
    );
    for (const p of this.data.court.court.placements) {
      if (p.zoneId !== def.id) continue;
      const npc = this.data.court.court.npcs.find((n) => n.id === p.npcId)!;
      const e = new Entity();
      e.kind = "npc";
      e.defId = p.npcId;
      e.name = npc.name.en;
      e.x = p.x;
      e.z = p.z;
      e.hp = e.maxHp = 1;
      e.facing = 0;
      const id = `n:c:${p.npcId}`;
      this.npcPos.set(p.npcId, { x: p.x, z: p.z });
      this.state.entities.set(id, e);
      this.entities.set(id, e);
      this.npcIds.push(id);
    }
    // ── end phase 6: court ──
    // ── phase 7: Item Mall ──
    this.mall = new MallController(
      {
        now: () => this.nowMs(),
        sendInventory: (s) => this.sendInventory(s as Session),
        settleBot: (s) => this.settleBot(s as Session),
        botSecondsAdded: (o, seconds) => {
          const s = o as Session;
          s.bot.seconds += seconds;
          this.sendBot(s);
        },
        followersChanged: (s) => this.followers.refresh(s.player.id),
        log: this.deps.log,
      },
      this.deps.mall ?? new MallStore(this.deps.store, this.data),
    );
    // ── end phase 7 ──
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
      e.facing = 0;
      const id = `n:${n.id}`;
      this.npcPos.set(n.npcId, { x: n.x, z: n.z });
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
    if (this.zone.def.kind === "instance" && result.character.id !== this.ownerCharacterId)
      throw new ServerError(403, "not_your_instance");
    return { accountId: result.accountId, sessionId: result.sessionId, character: result.character };
  }

  override async onJoin(client: GameClient) {
    if (!client.auth) return client.leave(4003, "unauthorised"); // onAuth always sets it; defensive
    const { accountId, character } = client.auth;
    // One live connection per account: a newer login kicks the older one.
    const previous = this.byAccount.get(accountId);
    if (previous && previous !== client) {
      // Bot time the old session used is written before this login reads the balance (same per-character queue).
      const old = this.sessions.get(previous.sessionId);
      if (old) this.stopBot(old, "zone", false);
      previous.send("kicked", { reason: "duplicate_login" });
      previous.leave(4001, "duplicate_login");
    }
    this.byAccount.set(accountId, client);

    const zoneId = this.zone.def.id;
    const [loaded, equipment, snap, afk] = await Promise.all([
      this.deps.store.loadCharacter(character.id),
      this.deps.store.equipped(character.id),
      this.progress.loadProgress(character.id),
      // Daily bot time and the offline camp, from the server clock only (GAME_SPEC 3.4).
      this.afk.login(character.id, {
        now: this.nowMs(),
        rng: this.deps.campRng ?? Math.random,
        rate: (key, level) => this.deps.rates.multiplier(key, zoneId, level),
      }),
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
      baseStats: snap.stats,
      equipment,
      skills: this.skillMap(snap),
      mainPath: snap.mainPath,
      subPath: snap.subPath,
      stance: snap.stance,
      meridians: new Map(Object.entries(snap.meridians)),
    });
    const s: Session = {
      client,
      player,
      visible: new Set(),
      lastSave: Date.now(),
      itemCooldownUntil: 0,
      prog: {
        school: snap.school,
        schoolTier: snap.schoolTier,
        formerSchools: snap.formerSchools,
        freeStatResets: snap.freeStatResets,
        rankMilitary: snap.rankMilitary,
        rankCivil: snap.rankCivil, // phase 6
        courtRank: courtRank(snap.rankMilitary, snap.rankCivil).rank, // phase 6
        hotbar: snap.hotbar,
        quests: new Map(snap.quests.map((q) => [q.questId, q])),
      },
      transfer: null,
      bot: this.botSession(afk.bot),
    };
    this.sessions.set(client.sessionId, s);
    client.view = new StateView();
    this.syncEntity(player);
    // Everyone's view is refreshed now rather than at the next AOI pass, so arrivals show up immediately.
    for (const other of this.sessions.values()) this.updateAoi(other);
    this.onPlayerJoined(s);
    this.sendMe(s);
    this.sendSkills(s);
    this.sendProgress(s);
    this.sendQuests(s);
    this.sendBot(s);
    client.send("camp", afk.camp);
    await this.sendInventory(s);
    await this.sendCrafting(s); // phase 5: equipment
    client.send("rateEvents", this.deps.rates.activeEvents(this.zone.def.id, player.level));
    // ── phase 5: followers ──
    await this.followers
      .join(s)
      .catch((err) =>
        this.deps.log?.("followers join failed", { characterId: character.id, err: String(err) }),
      );
    // ── end phase 5: followers ──
    // ── phase 6: court ──
    await this.court
      .join(s)
      .catch((err) => this.deps.log?.("court join failed", { characterId: character.id, err: String(err) }));
    // ── end phase 6: court ──
    // phase 7: wallet balances and a running EXP elixir.
    await this.mall
      .join(s)
      .catch((err) => this.deps.log?.("mall join failed", { characterId: character.id, err: String(err) }));
  }

  override async onLeave(client: GameClient) {
    const s = this.sessions.get(client.sessionId);
    this.sessions.delete(client.sessionId);
    const accountId = client.auth?.accountId;
    if (accountId && this.byAccount.get(accountId) === client) this.byAccount.delete(accountId);
    if (!s) return;
    this.stopBot(s, "zone", false);
    const followersSaved = this.followers.leave(s.player.id); // phase 5
    const courtSaved = this.court.leave(client.sessionId); // phase 6: kill credit
    this.mall.leave(s.player.characterId); // phase 7
    this.world.removePlayer(s.player.id);
    this.state.entities.delete(s.player.id);
    this.entities.delete(s.player.id);
    client.view?.dispose();
    await Promise.all([this.save(s, true), followersSaved, courtSaved]);
  }

  override async onDispose() {
    liveRooms.delete(this);
    for (const s of this.sessions.values()) this.stopBot(s, "zone", false);
    await Promise.all([...this.sessions.values()].map((s) => this.save(s, true)));
    await this.followers?.dispose(); // phase 5
    await this.court?.dispose(); // phase 6
  }

  // ── phase 7: a top-up credited by the api-server (Redis "mk7:wallet") for a character in this room ──
  async walletEvent(ev: WalletEvent): Promise<boolean> {
    for (const s of this.sessions.values()) {
      if (s.player.characterId !== ev.characterId || s.transfer) continue;
      await this.mall.walletEvent(s, ev);
      return true;
    }
    return false;
  }
  // ── end phase 7 ──

  /** Hook for subclasses / later phases (bot timers). */
  protected onPlayerJoined(_s: Session) {}
  protected onItemUsed(s: Session, itemDefId: string) {
    this.questEvent(s, { type: "use_item", itemId: itemDefId });
  }
  protected onKill(s: Session, m: MonsterEnt) {
    // Personal kill credit: every loot-eligible player (GAME_SPEC 3.8) counts the kill.
    this.questEvent(s, { type: "kill", monsterId: m.def.id });
    this.court.onKill(s, m.def.id, m.def.level); // phase 6: merit, edict and redemption credit
  }
  protected onLeaveSave(_s: Session): Record<string, unknown> {
    return {};
  }

  private save(s: Session, leaving = false) {
    s.lastSave = Date.now();
    const p = s.player;
    // After a zone change the destination is what gets saved, never this room's zone.
    const at = s.transfer ?? { zoneId: this.zone.def.id, x: p.x, z: p.z, facing: p.facing };
    return this.deps.store
      .saveCharacter(p.characterId, {
        x: at.x,
        z: at.z,
        facing: at.facing,
        zoneId: at.zoneId,
        level: p.level,
        exp: p.exp,
        qi: p.qi,
        hp: p.dead ? 1 : p.hp,
        mp: p.mp,
        // Leaving starts the offline camp (server time). While online it is cleared, so a logout time written by an
        // older session that left after this one joined (zone change, duplicate login) is never counted as offline.
        lastLogoutAt: leaving ? new Date(this.nowMs()) : null,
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
      /** Movement speed relative to the base walk speed (1.4 = +40%), for the character window. */
      speedMul: p.stats.speedMul,
      /** Item def id of the ridden mount, or null on foot. */
      mount: p.mount?.itemId ?? null,
      dead: p.dead,
      respawnAt: p.dead ? p.deadAt + this.data.config.combat.respawnMs : 0,
    });
  }

  /**
   * Get on `def` (a mount item already checked to be in the bag), or off when already riding it or when `def` is
   * null. Riding another horse switches to it.
   */
  private toggleMount(s: Session, def: ItemDef | null) {
    const p = s.player;
    if (p.dead) return;
    if (!def || p.mount?.itemId === def.id) {
      this.world.dismount(p.id);
      return;
    }
    if (p.level < def.levelReq) return this.fail(s, "level_too_low");
    const err = this.world.mount(p.id, { itemId: def.id, ...def.mount! });
    if (err) this.fail(s, err);
  }

  // ───────────────────────────── phase 3 helpers ─────────────────────────────

  private fail(s: Session, code: string) {
    s.client.send("error", { code });
  }

  /** Qi lives in the World's memory; spends reserve it there inside the DB transaction (see ProgressStore). */
  private qiWallet(p: PlayerEnt): QiWallet {
    return {
      reserve: (n) => {
        if (p.qi < n) return null;
        p.qi -= n;
        p.dirty = true;
        return p.qi;
      },
      refund: (n) => {
        p.qi += n;
        p.dirty = true;
      },
    };
  }

  private skillMap(snap: ProgressSnapshot): Map<string, KnownSkillState> {
    return skillStates(this.data, snap);
  }

  /** Re-read the build after a progression change and push it into the World and to the client. */
  private async refreshProgress(s: Session) {
    const snap = await this.progress.loadProgress(s.player.characterId);
    s.prog.school = snap.school;
    s.prog.schoolTier = snap.schoolTier;
    s.prog.formerSchools = snap.formerSchools;
    s.prog.freeStatResets = snap.freeStatResets;
    s.prog.rankMilitary = snap.rankMilitary;
    // ── phase 6: court ──
    s.prog.rankCivil = snap.rankCivil;
    s.prog.courtRank = courtRank(snap.rankMilitary, snap.rankCivil).rank;
    // ── end phase 6: court ──
    s.prog.hotbar = snap.hotbar;
    // Quests are not reloaded: memory is ahead of the database for objective progress still being written.
    this.world.setProgress(s.player.id, {
      skills: this.skillMap(snap),
      mainPath: snap.mainPath,
      subPath: snap.subPath,
      stance: snap.stance,
      meridians: new Map(Object.entries(snap.meridians)),
    });
    this.world.setBaseStats(s.player.id, snap.stats);
    this.sendSkills(s);
    this.sendProgress(s);
    this.followers.ranksChanged(s.player.id); // phase 5: follower slots follow the rank (phase 6: courtRank)
  }

  sendSkills(s: Session) {
    const p = s.player;
    const now = this.world.now || Date.now();
    const cooldowns: Record<string, number> = {};
    for (const [id, t] of p.cooldowns) if (t > now) cooldowns[id] = t;
    const msg: SkillsMsg = {
      known: [...p.skills].map(([skillId, k]) => ({ skillId, ...k })),
      hotbar: s.prog.hotbar,
      cooldowns,
      trialSkill: p.trial && p.trial.until > now ? p.trial.skillId : null,
    };
    s.client.send("skills", msg);
  }

  sendProgress(s: Session) {
    const p = s.player;
    const cfg = this.data.config.character;
    const msg: ProgressMsg = {
      baseStats: p.baseStats,
      unspentStatPoints: unspentStatPoints(p.baseStats, cfg.startingStats, p.level, cfg.statPointsPerLevel),
      freeStatResets: s.prog.freeStatResets,
      school: s.prog.school,
      schoolTier: s.prog.schoolTier,
      formerSchools: s.prog.formerSchools.map((f) => f.schoolId),
      mainPath: p.mainPath,
      subPath: p.subPath,
      stance: p.stance,
      stanceReadyAt: p.stanceReadyAt,
      meridians: Object.fromEntries(p.meridians),
      rankMilitary: s.prog.rankMilitary,
      rankCivil: s.prog.rankCivil, // phase 6
      rankLine: courtRank(s.prog.rankMilitary, s.prog.rankCivil).line, // phase 6
      synergySkill: synergySkill(this.data.paths, p.mainPath, p.subPath),
      deviation: p.deviation,
    };
    s.client.send("progress", msg);
  }

  private questCtx(s: Session) {
    return {
      level: s.player.level,
      school: s.prog.school,
      schoolTier: s.prog.schoolTier,
      quests: s.prog.quests,
    };
  }

  sendQuests(s: Session) {
    s.client.send("quests", questsMessage(this.data, this.questCtx(s)));
  }

  /** Advance matching objectives in memory, persist them (queued per character) and tell the client. */
  questEvent(s: Session, ev: QuestEvent) {
    const changed = applyQuestEvent(this.data, s.prog.quests, ev);
    if (changed.length === 0) return;
    for (const q of changed)
      void this.progress
        .saveQuestProgress(s.player.characterId, q)
        .catch((err) => this.deps.log?.("quest save failed", { questId: q.questId, err: String(err) }));
    this.sendQuests(s);
  }

  private graduationQuest(): QuestDef | undefined {
    return this.data.quests.find((q) => q.unlocks === "choose_school");
  }

  /** The NPC that gives / takes a quest for this character, if any. */
  private giverNpc(s: Session, def: QuestDef): string | null {
    if (def.giver === "school_master")
      return this.data.schools.find((x) => x.id === s.prog.school)?.masterNpcId ?? null;
    return def.giver ?? null;
  }

  // ── phase 5: equipment ──
  /** A blacksmith of this zone within talk range; sends the error itself. */
  private forgeInRange(s: Session): boolean {
    const smiths = this.data.npcs.filter((n) => n.role === "blacksmith" && this.npcPos.has(n.id));
    if (smiths.length === 0) {
      this.fail(s, "no_forge");
      return false;
    }
    const nearest = smiths.reduce((a, b) => (this.npcDistance(s, b.id) < this.npcDistance(s, a.id) ? b : a));
    return this.npcInRange(s, nearest.id);
  }

  async sendCrafting(s: Session) {
    const msg: CraftingMsg = await this.equipment.crafting(s.player.characterId);
    s.client.send("crafting", msg);
  }
  // ── end phase 5: equipment ──

  private npcDistance(s: Session, npcId: string): number {
    const pos = this.npcPos.get(npcId);
    return pos ? Math.hypot(pos.x - s.player.x, pos.z - s.player.z) : Infinity;
  }

  /** NPC interactions need the NPC in this zone and within npcTalkRange; sends the error itself. */
  /** Selling and buy-back work at any shop NPC (merchant or blacksmith) within talk range. */
  private nearShop(s: Session): boolean {
    if (s.player.dead) {
      this.fail(s, "dead");
      return false;
    }
    const range = this.data.config.skills.npcTalkRange;
    const near = this.data.npcs.some(
      (n) => n.shopId && this.npcPos.has(n.id) && this.npcDistance(s, n.id) <= range,
    );
    if (!near) this.fail(s, "too_far");
    return near;
  }

  private npcInRange(s: Session, npcId: string): boolean {
    if (!this.npcPos.has(npcId)) {
      this.fail(s, "unknown_npc");
      return false;
    }
    if (s.player.dead) {
      this.fail(s, "dead");
      return false;
    }
    if (this.npcDistance(s, npcId) > this.data.config.skills.npcTalkRange) {
      this.fail(s, "too_far");
      return false;
    }
    return true;
  }

  /** What an NPC offers this character right now (the "npc" message). */
  private npcOptions(s: Session, npcId: string): NpcOption[] {
    const npc = this.data.npcs.find((n) => n.id === npcId);
    if (!npc) return [];
    const options: NpcOption[] = [];
    const ctx = this.questCtx(s);
    for (const q of this.data.quests) {
      if (!isGiver(this.data, q, npcId, s.prog.school)) continue;
      const st = s.prog.quests.get(q.id);
      if (!st && canAccept(this.data, q, ctx)) options.push({ kind: "accept", questId: q.id });
      else if (st?.status === "active" && isComplete(q, st.counts))
        options.push({ kind: "turnIn", questId: q.id });
    }
    const grad = this.graduationQuest();
    const gradState = grad && s.prog.quests.get(grad.id);
    if (
      grad?.instanceZoneId &&
      grad.giver === npcId &&
      gradState?.status === "active" &&
      !isComplete(grad, gradState.counts) &&
      this.zone.def.kind === "zone"
    )
      options.push({ kind: "startGraduation" });
    if (npc.role === "shop" && npc.shopId) {
      const shop = this.data.shops[npc.shopId];
      const open = !shop?.unlockQuestId || s.prog.quests.get(shop.unlockQuestId)?.status === "completed";
      if (shop && open) options.push({ kind: "shop", items: shop.items.map((i) => ({ ...i })) });
    }
    // phase 5: equipment — the blacksmith sells materials and opens the forge.
    if (npc.role === "blacksmith") {
      const shop = npc.shopId ? this.data.shops[npc.shopId] : undefined;
      if (shop) options.push({ kind: "shop", items: shop.items.map((i) => ({ ...i })) });
      options.push({ kind: "forge" });
    }
    if (npc.role === "school_master" && npc.schoolId) {
      const graduated = !grad || s.prog.quests.get(grad.id)?.status === "completed";
      if (!s.prog.school && s.prog.schoolTier === 0 && graduated)
        options.push({ kind: "joinSchool", schoolId: npc.schoolId });
      if (s.prog.school === npc.schoolId) {
        const next = this.data.schoolTiers.tiers.find((t) => t.tier === s.prog.schoolTier + 1);
        if (next)
          options.push({ kind: "advanceTier", tier: next.tier, fee: next.fee, levelReq: next.levelReq });
      }
      const sig = this.data.skills.find((k) => k.school === npc.schoolId && k.trialSignature);
      if (!s.prog.school && s.prog.schoolTier === 0 && sig && this.world.inArea(s.player, "trial_ground"))
        options.push({ kind: "trySchoolSkill", schoolId: npc.schoolId, skillId: sig.id });
    }
    return options;
  }

  /**
   * Move the character to another zone or instance: the destination is written to the database first (the join
   * check requires character.zoneId to match the room), then "zoneChange" tells the client to leave and rejoin.
   */
  private async transfer(s: Session, zoneId: string, viaPortalFrom?: string) {
    const def = this.data.maps.find((m) => m.id === zoneId);
    if (!def) return this.fail(s, "unknown_zone");
    if (s.transfer) return; // already on the way (two portal messages in a row)
    const target = await loadZone(def);
    if (s.transfer) return;
    const spawn = (viaPortalFrom !== undefined ? portalArrival(target, viaPortalFrom) : null) ??
      target.meta.spawnPoints[0] ?? { x: 0, z: 0, facing: 0 };
    this.stopBot(s, "zone");
    s.transfer = { zoneId, x: spawn.x, z: spawn.z, facing: spawn.facing };
    await this.followers.leave(s.player.id); // phase 5: followers are written before the new zone reads them
    await this.court.leave(s.client.sessionId); // phase 6: kill credit is written before the new zone reads it
    this.world.removePlayer(s.player.id);
    this.state.entities.delete(s.player.id);
    this.entities.delete(s.player.id);
    await this.save(s);
    const msg: ZoneChangeMsg = { zoneId };
    s.client.send("zoneChange", msg);
    // A client that ignores zoneChange is disconnected rather than left behind as a ghost.
    this.clock.setTimeout(() => {
      if (this.sessions.get(s.client.sessionId) === s) s.client.leave();
    }, 15_000);
  }

  // ───────────────────────────── phase 4: bot (GAME_SPEC 3.3) ─────────────────────────────

  private botSession(r: BotRecord): BotSession {
    return {
      settings: r.settings,
      active: false,
      seconds: r.storedSeconds,
      since: 0,
      runRef: "",
      lastGrantDay: r.lastGrantDay,
      purchaseDay: r.purchaseDay,
      purchasesToday: r.purchasesToday,
      granting: false,
    };
  }

  /** Edict-token seconds left right now (drained by the server clock while the bot is active). */
  private botSeconds(s: Session, now = this.nowMs()): number {
    const b = s.bot;
    return b.active ? Math.max(0, b.seconds - (now - b.since) / 1000) : b.seconds;
  }

  /**
   * Write the whole seconds used since the last settle (one ledger row).
   * TODO(phase 10): if the process crashes while a bot runs, the unsettled time is not charged; settle periodically
   * (or keep the run start in Redis) once crash recovery is designed. Memory is updated synchronously and the
   * write is queued per character, so a grant queued after it sees the settled balance.
   */
  private settleBot(s: Session, now = this.nowMs()) {
    const b = s.bot;
    if (!b.active) return;
    const used = Math.min(b.seconds, Math.floor(Math.max(0, now - b.since) / 1000));
    if (used <= 0) return;
    b.seconds -= used;
    b.since += used * 1000;
    void this.afk
      .useBotSeconds(s.player.characterId, used, b.runRef)
      .catch((err) => this.deps.log?.("bot use save failed", { err: String(err) }));
  }

  private stopBot(s: Session, reason?: BotSession["stoppedReason"], notify = true) {
    const b = s.bot;
    if (b.active) {
      const now = this.nowMs();
      // Out of time: everything left is used (the fraction of the last second included).
      if (reason === "tokens") b.since = Math.min(now, b.since + b.seconds * 1000);
      this.settleBot(s, now);
      b.active = false;
      s.player.gainMultiplier = 1;
    }
    b.stoppedReason = reason;
    if (notify) this.sendBot(s);
  }

  sendBot(s: Session) {
    const cfg = this.data.bot;
    const now = this.nowMs();
    const b = s.bot;
    const msg: BotMsg = {
      settings: b.settings,
      active: b.active,
      storedSeconds: Math.floor(this.botSeconds(s, now)),
      asOf: now,
      maxStoredSeconds: cfg.maxStoredSeconds,
      purchasesToday: b.purchaseDay === serverDay(now, cfg.timezone) ? b.purchasesToday : 0,
      maxPurchasesPerDay: cfg.purchase.maxPerDay,
      purchaseSeconds: cfg.purchase.seconds,
      purchasePriceSilver: cfg.purchase.priceSilver,
      gainMultiplier: cfg.expQiMultiplier,
      ...(b.stoppedReason ? { stoppedReason: b.stoppedReason } : {}),
    };
    s.client.send("bot", msg);
  }

  /** Per tick: stop bots that died or ran out of time; once a second, the daily grant at server-day rollover. */
  private tickBots() {
    const now = this.nowMs();
    for (const s of this.sessions.values()) {
      if (!s.bot.active || s.transfer) continue;
      if (s.player.dead) this.stopBot(s, "dead");
      else if (this.botSeconds(s, now) <= 0) this.stopBot(s, "tokens");
    }
    if (Math.abs(now - this.lastBotDayCheck) < 1000) return;
    this.lastBotDayCheck = now;
    const today = serverDay(now, this.data.bot.timezone);
    for (const s of this.sessions.values()) {
      if (s.transfer || s.bot.granting || s.bot.lastGrantDay === today) continue;
      s.bot.granting = true;
      this.settleBot(s, now);
      void this.afk
        .dailyGrant(s.player.characterId, now)
        .then((g) => {
          s.bot.seconds += g.granted;
          s.bot.lastGrantDay = g.day;
          if (this.sessions.get(s.client.sessionId) === s) this.sendBot(s);
        })
        .catch((err) => this.deps.log?.("daily bot grant failed", { err: String(err) }))
        .finally(() => (s.bot.granting = false));
    }
  }

  // ───────────────────────────── tick ─────────────────────────────

  private tick(dtMs: number) {
    const start = performance.now();
    const now = Date.now();
    this.world.tick(dtMs, now);
    // ── phase 5: followers act after the World, then kill EXP / injuries from this tick's events ──
    this.followers.tick(dtMs, now);
    this.followers.afterEvents(this.world.events, now);
    // ── end phase 5: followers ──
    this.court.tick(this.nowMs()); // phase 6: kill-credit flush and server-day rollover
    this.handleEvents(this.world.events);
    this.world.events = [];
    for (const p of this.world.players.values()) this.syncEntity(p);
    for (const m of this.world.monsters.values()) this.syncEntity(m);
    this.syncFollowers(); // phase 5

    // AOI refresh every aoiUpdateMs per client, staggered over the ticks in between (phase 5: with followers the
    // entity count per view triples, and refreshing every client in the same tick made that tick a p99 spike).
    const aoiBuckets = Math.max(
      1,
      Math.round(this.data.config.combat.aoiUpdateMs / (1000 / this.data.config.server.tickRateHz)),
    );
    this.lastAoi = (this.lastAoi + 1) % aoiBuckets;
    let aoiIndex = 0;
    for (const s of this.sessions.values()) if (aoiIndex++ % aoiBuckets === this.lastAoi) this.updateAoi(s);
    // Rate events edited while the room runs reach every client without a reconnect (GAME_SPEC 3.9).
    if (this.deps.rates.version !== this.ratesVersion) {
      this.ratesVersion = this.deps.rates.version;
      for (const s of this.sessions.values())
        s.client.send("rateEvents", this.deps.rates.activeEvents(this.zone.def.id, s.player.level));
    }
    this.tickBots();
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
    const weaponGlow = ent.kind === "player" && !!ent.weapon.glow; // phase 5: equipment
    const mount = ent.kind === "player" ? (ent.mount?.model ?? "") : "";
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
    if (e.weaponGlow !== weaponGlow) e.weaponGlow = weaponGlow; // phase 5: equipment
    if (e.mount !== mount) e.mount = mount;
    if (e.action !== action) e.action = action;
    if (e.targetId !== targetId) e.targetId = targetId;
  }

  // ── phase 5: followers ──
  private syncFollowers() {
    const sim = this.followers.sim;
    for (const id of sim.removed) {
      if (sim.followers.has(id)) continue; // despawned and spawned again in the same tick
      const e = this.entities.get(id);
      for (const s of this.sessions.values()) {
        if (!s.visible.delete(id)) continue;
        if (e) s.client.view?.remove(e);
      }
      this.state.entities.delete(id);
      this.entities.delete(id);
    }
    sim.removed = [];
    for (const f of sim.followers.values()) this.syncFollower(f);
  }

  private syncFollower(f: FollowerEnt) {
    let e = this.entities.get(f.id);
    if (!e) {
      e = new Entity();
      e.kind = "follower";
      e.ownerId = f.ownerId;
      this.entities.set(f.id, e);
      this.state.entities.set(f.id, e);
      // Visible at once to everyone who sees the owner (AOI shows followers with their owner).
      for (const s of this.sessions.values()) if (s.visible.has(f.ownerId)) this.showFollower(s, f.id);
    }
    const x = Math.round(f.x * 100) / 100;
    const z = Math.round(f.z * 100) / 100;
    const facing = Math.round(f.facing * 100) / 100;
    const hp = Math.ceil(f.hp);
    const maxHp = this.followers.sim.maxHp(f);
    const action = f.actionSeq & 0xffff;
    const targetId = f.targetId ?? "";
    if (e.defId !== f.defId) e.defId = f.defId;
    if (e.name !== f.name) e.name = f.name;
    if (e.x !== x) e.x = x;
    if (e.z !== z) e.z = z;
    if (e.facing !== facing) e.facing = facing;
    if (e.moving !== f.moving) e.moving = f.moving;
    if (e.level !== f.level) e.level = f.level;
    if (e.hp !== hp) e.hp = hp;
    if (e.maxHp !== maxHp) e.maxHp = maxHp;
    if (e.dead !== f.dead) e.dead = f.dead;
    if (e.weapon !== f.weaponModel) e.weapon = f.weaponModel;
    if (e.action !== action) e.action = action;
    if (e.targetId !== targetId) e.targetId = targetId;
  }
  // ── end phase 5: followers ──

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
    const sim = this.followers.sim;
    for (const id of s.visible) {
      if (near.has(id)) continue;
      // phase 5: a follower stays in view while its owner does (followers keep within the leash).
      const f = sim.get(id);
      if (f && near.has(f.ownerId)) continue;
      const e = this.entities.get(id);
      if (e) view.remove(e);
      s.visible.delete(id);
    }
    for (const id of near) {
      if (!s.visible.has(id)) {
        const e = this.entities.get(id);
        if (e) view.add(e);
        s.visible.add(id);
        // phase 5: an owner coming into view brings its followers (later spawns: see syncFollower).
        for (const f of sim.ownerFollowers(id)) this.showFollower(s, f.id);
      }
    }
  }

  // ── phase 5: followers ──
  private showFollower(s: Session, id: string) {
    const e = this.entities.get(id);
    if (!e || s.visible.has(id)) return;
    s.client.view?.add(e);
    s.visible.add(id);
  }
  // ── end phase 5: followers ──

  private handleEvents(events: WorldEvent[]) {
    if (events.length === 0) return;
    const fx: FxEvent[] = [];
    for (const ev of events) {
      switch (ev.t) {
        case "hit":
        case "death":
        case "skill":
        case "buff":
        case "heal":
          fx.push(ev);
          break;
        case "skills": {
          const s = this.sessions.get(ev.player.id);
          if (s) this.sendSkills(s);
          break;
        }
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
          if (s && ev.levelsGained > 0) {
            // New stat points and possibly new quests.
            this.sendProgress(s);
            this.sendQuests(s);
          }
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
      const mine = fx.filter((e) => "x" in e && (e.x - s.player.x) ** 2 + (e.z - s.player.z) ** 2 <= r2);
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
    // While the bot runs, equipment of grades its settings do not keep is converted to silver (GAME_SPEC 3.3).
    const keep = s?.bot.active ? (s.bot.settings?.keepGrades ?? []) : undefined;
    void this.deps.store
      .grantLoot(
        p.characterId,
        roll,
        refId,
        "monster_drop",
        keep,
        // phase 5: equipment — option lines by drop source (GAME_SPEC 6.2).
        this.data.itemOptions.bossMonsterIds.includes(m.def.id) ? "boss" : "monster",
      )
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
