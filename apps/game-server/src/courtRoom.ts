import {
  EXAM_TITLES,
  type ClientMessages,
  type CourtEventMsg,
  type CourtMsg,
  type CourtNpcMsg,
  type ExamMsg,
  type GameData,
} from "@mk7/shared";
import { loadExamBank, validateExamBank, type ExamBank } from "@mk7/shared/exam";
import type { z } from "zod";
import { CourtStore, type CourtCtx, type KillBatch } from "./court.ts";
import { ExamService } from "./exam.ts";
import { MemorialStore } from "./memorials.ts";
import type { QuestEvent } from "./quests.ts";
import type { PlayerEnt, World } from "./sim/world.ts";
import type { GameStore, StoreResult } from "./store.ts";

/**
 * GAME_SPEC 7 — the court side of a WorldRoom: message handlers, kill credit kept in memory and flushed, the court
 * envoy NPC, the season buff and the "court" / "exam" / "courtEvent" messages. The room calls the hooks from
 * delimited "phase 6" blocks; everything else lives here (and in court.ts, exam.ts, memorials.ts).
 */

export interface CourtServices {
  court: CourtStore;
  exams: ExamService;
  memorials: MemorialStore;
}

/** The three court services over one GameStore (the exam bank is loaded and checked here, server side only). */
export function createCourtServices(
  store: GameStore,
  data: GameData,
  serverId: string,
  bank?: ExamBank,
): CourtServices {
  const b = bank ?? loadExamBank();
  const errors = validateExamBank(b, data.court.court.exam.questions);
  if (errors.length) throw new Error(`exam bank is inconsistent:\n- ${errors.join("\n- ")}`);
  const court = new CourtStore(store, data, serverId);
  return { court, exams: new ExamService(court, b), memorials: new MemorialStore(court) };
}

/** What the controller needs from a room session (structurally a subset of WorldRoom's Session). */
export interface CourtOwner {
  client: { sessionId: string; send(type: string, message?: unknown): void };
  player: PlayerEnt;
  prog: { school: string | null };
}

export interface CourtHost {
  world: World;
  data: GameData;
  now(): number;
  /** NPC in this zone and within talk range; sends the error itself. */
  npcInRange(owner: CourtOwner, npcId: string): boolean;
  sendInventory(owner: CourtOwner): Promise<void>;
  questEvent(owner: CourtOwner, ev: QuestEvent): void;
  /** Ranks changed in the database: re-read the build (follower slots, "progress"). */
  ranksChanged(owner: CourtOwner): Promise<void>;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

interface CourtSession {
  owner: CourtOwner;
  characterId: string;
  view: CourtMsg | null;
  kills: KillBatch["kills"];
  lastFlush: number;
  day: string;
  /** Serialises flushes and refreshes per session. */
  chain: Promise<unknown>;
  buffKey: string;
  closed: boolean;
}

type CourtMsgType =
  | "court"
  | "edictComplete"
  | "tribute"
  | "promoteRank"
  | "claimFavorReward"
  | "audience"
  | "examStart"
  | "examAnswer"
  | "fileMemorial"
  | "voteMemorial"
  | "eunuchRespond"
  | "exileChoose"
  | "redeemComplete";

export type CourtHandlers = {
  [K in CourtMsgType]: (s: CourtOwner, msg: z.infer<(typeof ClientMessages)[K]>) => void | Promise<void>;
};

export const COURT_MESSAGES: readonly CourtMsgType[] = [
  "court",
  "edictComplete",
  "tribute",
  "promoteRank",
  "claimFavorReward",
  "audience",
  "examStart",
  "examAnswer",
  "fileMemorial",
  "voteMemorial",
  "eunuchRespond",
  "exileChoose",
  "redeemComplete",
];

/** Handlers for the room's table that look the controller up at call time (it is created in onCreate). */
export function delegateCourtHandlers(get: () => CourtController): CourtHandlers {
  return Object.fromEntries(
    COURT_MESSAGES.map((k) => [
      k,
      (s: CourtOwner, m: unknown) =>
        (get().handlers[k] as (s: CourtOwner, m: unknown) => void | Promise<void>)(s, m),
    ]),
  ) as CourtHandlers;
}

export class CourtController {
  private readonly states = new Map<string, CourtSession>();
  private lastSecond = 0;

  constructor(
    private readonly host: CourtHost,
    readonly services: CourtServices,
  ) {}

  private get court() {
    return this.services.court;
  }

  private ctx(o: CourtOwner): CourtCtx {
    return { now: this.host.now(), level: o.player.level, school: o.prog.school };
  }

  private fail(o: CourtOwner, code: string) {
    o.client.send("error", { code });
  }

  private event(o: CourtOwner, e: CourtEventMsg) {
    o.client.send("courtEvent", e);
  }

  private st(o: CourtOwner): CourtSession | null {
    const st = this.states.get(o.client.sessionId);
    if (!st) this.fail(o, "court_loading");
    return st ?? null;
  }

  /** A court envoy of this zone within range. */
  private envoy(o: CourtOwner, npcId: string): boolean {
    if (!this.host.data.court.court.npcs.some((n) => n.id === npcId)) {
      this.fail(o, "not_court_envoy");
      return false;
    }
    return this.host.npcInRange(o, npcId);
  }

  // ───────────────────────────── session lifecycle ─────────────────────────────

  async join(o: CourtOwner) {
    const st: CourtSession = {
      owner: o,
      characterId: o.player.characterId,
      view: null,
      kills: new Map(),
      lastFlush: this.host.now(),
      day: this.court.day(this.host.now()),
      chain: Promise.resolve(),
      buffKey: "",
      closed: false,
    };
    this.states.set(o.client.sessionId, st);
    await this.refresh(st, true);
  }

  /** Before the player leaves: write kill credit. */
  async leave(sessionId: string) {
    const st = this.states.get(sessionId);
    if (!st) return;
    this.states.delete(sessionId);
    await this.flush(st).catch((err) => this.host.log?.("court flush failed", { err: String(err) }));
    st.closed = true;
  }

  async dispose() {
    await Promise.all([...this.states.keys()].map((id) => this.leave(id)));
  }

  /** Talking to a court envoy opens the court window at that NPC. */
  talk(o: CourtOwner, npcId: string): boolean {
    if (!this.host.data.court.court.npcs.some((n) => n.id === npcId)) return false;
    const st = this.st(o);
    if (st) void this.run(st, () => this.refresh(st));
    const msg: CourtNpcMsg = { npcId };
    o.client.send("courtNpc", msg);
    return true;
  }

  /** Kill credit (merit, boss favour, edict and redemption progress), kept in memory until the next flush. */
  onKill(o: CourtOwner, monsterId: string, monsterLevel: number) {
    const st = this.states.get(o.client.sessionId);
    if (!st) return;
    const k = st.kills.get(monsterId) ?? { level: monsterLevel, count: 0 };
    k.count++;
    st.kills.set(monsterId, k);
    const boss = !!this.host.data.court.court.merit.bosses[monsterId];
    const edict = st.view?.edict;
    const def = edict ? this.host.data.court.court.edicts.list.find((e) => e.id === edict.id) : undefined;
    const edictKill = !!edict && !edict.done && def?.monsterId === monsterId && edict.count < def.count;
    const redeeming = st.view?.status === "exiled" && st.view.exilePath === "redeem";
    if (boss || redeeming || (edictKill && edict.count + 1 >= def.count))
      void this.run(st, () => this.flushAndRefresh(st));
    else if (edictKill && st.view?.edict) {
      // Show progress at once; the database catches up at the next flush.
      st.view.edict.count++;
      o.client.send("court", st.view);
    }
  }

  /** Once a second: periodic kill flush and the server-day rollover (new edict, decay). */
  tick(now: number) {
    if (Math.abs(now - this.lastSecond) < 1000) return;
    this.lastSecond = now;
    const every = this.host.data.court.court.merit.flushSeconds * 1000;
    const today = this.court.day(now);
    for (const st of this.states.values()) {
      if (st.day !== today) {
        st.day = today;
        void this.run(st, () => this.flushAndRefresh(st));
      } else if (st.kills.size > 0 && now - st.lastFlush >= every) void this.run(st, () => this.flush(st));
    }
  }

  /** The scheduler changed these characters (decay sweep, weekly ranking, exam titles, memorial verdicts). */
  refreshCharacters(ids: Iterable<string>) {
    const set = new Set(ids);
    for (const st of this.states.values())
      if (set.has(st.characterId))
        void this.run(st, async () => {
          await this.refresh(st);
          await this.host.ranksChanged(st.owner);
        });
  }

  /** Run court work for one session in order; errors are logged, never thrown into the room. */
  private run(st: CourtSession, fn: () => Promise<unknown>) {
    const next = st.chain
      .then(fn)
      .catch((err) =>
        this.host.log?.("court task failed", { characterId: st.characterId, err: String(err) }),
      );
    st.chain = next;
    return next;
  }

  private async flush(st: CourtSession) {
    st.lastFlush = this.host.now();
    if (st.kills.size === 0) return null;
    const kills = st.kills;
    st.kills = new Map();
    const r = await this.court.flushKills(st.characterId, { kills }, this.ctx(st.owner));
    if (r.favor)
      this.event(st.owner, {
        kind: "favor",
        delta: r.favor,
        favor: (st.view?.favor ?? 0) + r.favor,
        reason: "boss_kill",
      });
    return r;
  }

  private async flushAndRefresh(st: CourtSession) {
    await this.flush(st);
    await this.refresh(st);
  }

  /** Re-read the court state, send "court" (and "exam" on join), apply the season buff, announce status changes. */
  private async refresh(st: CourtSession, withExam = false) {
    if (st.closed) return;
    const ctx = this.ctx(st.owner);
    const base = await this.court.view(st.characterId, ctx);
    const view = await this.services.memorials.decorate(st.characterId, base, ctx.now);
    const prev = st.view;
    st.view = view;
    if (prev && prev.status !== view.status) {
      if (view.status === "exiled") this.event(st.owner, { kind: "exiled", favor: view.favor });
      if (view.status === "rebel") this.event(st.owner, { kind: "rebel" });
      if (view.status === "loyal") this.event(st.owner, { kind: "redeemed", favor: view.favor });
    }
    if (prev && prev.rank !== view.rank && view.line)
      this.event(st.owner, {
        kind: "rank",
        line: view.line,
        from: prev.rank,
        to: view.rank,
        reason: "court",
      });
    if (prev) {
      // Results of the scheduled jobs: exam titles and memorial verdicts.
      for (const title of EXAM_TITLES)
        if (view.titles.includes(title) && !prev.titles.includes(title))
          this.event(st.owner, { kind: "examTitle", title });
      const wasOpen = new Set(
        [...prev.memorials.mine, ...prev.memorials.againstMe]
          .filter((m) => m.status === "open")
          .map((m) => m.id),
      );
      for (const [role, list] of [
        ["accuser", view.memorials.mine],
        ["target", view.memorials.againstMe],
      ] as const)
        for (const m of list)
          if (m.status === "resolved" && wasOpen.has(m.id))
            this.event(st.owner, { kind: "memorialResolved", id: m.id, success: m.success === true, role });
    }
    // Unseen pending kills still count in the edict progress shown.
    if (view.edict && !view.edict.done) {
      const def = this.host.data.court.court.edicts.list.find((e) => e.id === view.edict!.id);
      const pending = def ? (st.kills.get(def.monsterId)?.count ?? 0) : 0;
      if (def) view.edict.count = Math.min(def.count, view.edict.count + pending);
    }
    st.owner.client.send("court", view);
    const key = JSON.stringify(view.buff);
    if (key !== st.buffKey) {
      st.buffKey = key;
      this.host.world.setCourtBuff(st.owner.player.id, view.buff);
    }
    if (withExam) await this.sendExam(st);
  }

  private async sendExam(st: CourtSession) {
    const msg: ExamMsg = await this.services.exams.state(st.characterId, this.ctx(st.owner));
    st.owner.client.send("exam", msg);
  }

  /** Common shape of a court action: flush kill credit first, run, report the error or refresh. */
  private async act<T>(
    o: CourtOwner,
    fn: (ctx: CourtCtx) => Promise<StoreResult<T>>,
    after?: (v: T, st: CourtSession) => Promise<void> | void,
  ) {
    const st = this.st(o);
    if (!st) return;
    await this.run(st, async () => {
      await this.flush(st);
      const r = await fn(this.ctx(o));
      if (!r.ok) return this.fail(o, r.reason);
      await after?.(r.value, st);
      await this.refresh(st);
    });
  }

  // ───────────────────────────── handlers ─────────────────────────────

  readonly handlers: CourtHandlers = {
    court: async (o) => {
      const st = this.st(o);
      if (st) await this.run(st, () => this.refresh(st, true));
    },
    edictComplete: async (o, m) => {
      if (!this.envoy(o, m.npcId)) return;
      await this.act(
        o,
        (ctx) => this.court.completeEdict(o.player.characterId, ctx),
        async (v) => {
          if (v.unlocked) this.event(o, { kind: "unlocked", favor: this.host.data.court.court.favor.start });
          this.event(o, { kind: "favor", delta: v.favor, favor: 0, reason: "edict" });
          this.host.questEvent(o, { type: "edict" });
          await this.host.sendInventory(o);
        },
      );
    },
    tribute: async (o, m) => {
      if (!this.envoy(o, m.npcId)) return;
      await this.act(
        o,
        (ctx) => this.court.tribute(o.player.characterId, m.tributeId, ctx),
        async (v) => {
          this.event(o, { kind: "favor", delta: v.favor, favor: 0, reason: "tribute" });
          await this.host.sendInventory(o);
        },
      );
    },
    promoteRank: async (o, m) => {
      if (!this.envoy(o, m.npcId)) return;
      await this.act(
        o,
        (ctx) => this.court.promote(o.player.characterId, m.toRank, ctx),
        async (v, st) => {
          if (st.view) st.view = { ...st.view, rank: v.to }; // the rank event is sent here, not by refresh
          this.event(o, { kind: "rank", line: v.line, from: v.from, to: v.to, reason: "promotion" });
          await this.host.ranksChanged(o);
          await this.host.sendInventory(o);
        },
      );
    },
    claimFavorReward: async (o, m) => {
      if (!this.envoy(o, m.npcId)) return;
      await this.act(
        o,
        (ctx) => this.court.claimReward(o.player.characterId, m.rewardId, ctx),
        async (v) => {
          this.event(o, { kind: "reward", rewardId: v.reward.id });
          await this.host.sendInventory(o);
        },
      );
    },
    audience: async (o, m) => {
      if (!this.envoy(o, m.npcId)) return;
      await this.act(
        o,
        (ctx) => this.court.audience(o.player.characterId, ctx),
        (v) => this.event(o, { kind: "audience", line: v.line, favor: v.favor }),
      );
    },
    examStart: async (o, m) => {
      if (!this.envoy(o, m.npcId)) return;
      const st = this.st(o);
      if (!st) return;
      await this.run(st, async () => {
        const r = await this.services.exams.start(o.player.characterId, this.ctx(o));
        if (!r.ok) return this.fail(o, r.reason);
        o.client.send("exam", r.value);
      });
    },
    examAnswer: async (o, m) => {
      const st = this.st(o);
      if (!st) return;
      await this.run(st, async () => {
        const r = await this.services.exams.answer(o.player.characterId, m.index, m.choice, this.ctx(o));
        if (!r.ok) {
          this.fail(o, r.reason);
          return this.sendExam(st);
        }
        o.client.send("exam", r.value.msg);
        if (r.value.graded) {
          this.event(o, { kind: "examGraded", score: r.value.graded.score, grade: r.value.graded.grade });
          await this.host.sendInventory(o);
          await this.refresh(st);
        }
      });
    },
    fileMemorial: async (o, m) => {
      await this.act(
        o,
        (ctx) => this.services.memorials.file(o.player.characterId, m.targetName, m.charge, ctx),
        async (v) => {
          this.event(o, { kind: "memorialFiled", targetName: m.targetName });
          await this.host.sendInventory(o);
          // The accused sees it at once when in this room (other rooms: on their next refresh).
          // TODO(phase 8): cross-process notification through world-service.
          this.refreshCharacters([v.targetId]);
        },
      );
    },
    voteMemorial: async (o, m) => {
      await this.act(o, (ctx) =>
        this.services.memorials.vote(o.player.characterId, m.memorialId, m.support, ctx),
      );
    },
    eunuchRespond: async (o, m) => {
      await this.act(
        o,
        (ctx) => this.court.eunuchRespond(o.player.characterId, m.choiceId, ctx),
        async (v) => {
          this.event(o, { kind: "eunuch", text: v.text, favor: v.favor });
          await this.host.sendInventory(o);
        },
      );
    },
    exileChoose: async (o, m) => {
      // TODO(phase 8): move exiles to the หลิงหนาน zone (court.json exile.zoneId) once the nine-region map exists.
      await this.act(o, (ctx) => this.court.exileChoose(o.player.characterId, m.path, ctx));
    },
    redeemComplete: async (o, m) => {
      if (!this.envoy(o, m.npcId)) return;
      await this.act(o, (ctx) => this.court.redeemComplete(o.player.characterId, ctx));
    },
  };
}
