import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProgressMsg, QuestsMsg, SkillsMsg } from "@mk7/shared";
import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import { setLocale } from "../src/i18n.ts";
import { mountGameUiOn, type UiRoom } from "../src/ui/game/index.ts";
import { addBuff, BuffBar, buffIsDebuff, buffTimeText } from "../src/ui/game/buffs.ts";
import {
  canUpgradeSkill,
  questNeedsAttention,
  statPointsToSpend,
  stipendToClaim,
} from "../src/ui/game/dock.ts";
import { currentHint, HINTS } from "../src/ui/game/hints.ts";
import {
  goalPoint,
  npcQuestMarkers,
  questGiver,
  questGoal,
  type QuestGoal,
} from "../src/ui/game/questNav.ts";
import { difficulty, TargetFrame } from "../src/ui/game/target.ts";
import { CONTROL_KEYS } from "../src/ui/game/system.ts";
import { DEFAULT_SETTINGS, parseSettings, resetSettingsCache, updateSettings } from "../src/ui/settings.ts";
import type { MeMsg } from "../src/ui/game/logic.ts";
import { questDef } from "../src/ui/game/progression.ts";

const me = (p: Partial<MeMsg> = {}): MeMsg =>
  ({
    id: "p1",
    level: 5,
    exp: 0,
    expToNext: 40,
    qi: 0,
    hp: 10,
    maxHp: 10,
    mp: 10,
    maxMp: 10,
    stats: {},
    dead: false,
    respawnAt: 0,
    ...p,
  }) as MeMsg;
const quests = (p: Partial<QuestsMsg> = {}): QuestsMsg => ({
  active: [],
  completed: [],
  available: [],
  ...p,
});
const progress = (p: Partial<ProgressMsg> = {}) =>
  ({ unspentStatPoints: 0, school: null, ...p }) as ProgressMsg;

function fakeRoom() {
  const handlers = new Map<string, (payload: never) => void>();
  const sent: [string, unknown][] = [];
  const room: UiRoom = {
    onMessage(type, cb) {
      handlers.set(type, cb);
      return () => handlers.delete(type);
    },
    send(type, payload) {
      sent.push([type, payload]);
    },
  };
  const emit = (type: string, payload: unknown) => handlers.get(type)?.(payload as never);
  return { room, sent, emit };
}

beforeEach(() => {
  localStorage.clear();
  resetSettingsCache();
  setLocale("en");
});
afterEach(() => document.body.replaceChildren());

describe("target frame", () => {
  it("bands a monster's level against ours", () => {
    expect(difficulty(10, 20)).toBe("deadly");
    expect(difficulty(10, 13)).toBe("hard");
    expect(difficulty(10, 10)).toBe("even");
    expect(difficulty(10, 8)).toBe("even");
    expect(difficulty(10, 6)).toBe("easy");
    expect(difficulty(10, 2)).toBe("trivial");
  });

  it("shows name, level and HP, hides without a target and only rewrites on change", () => {
    let cleared = 0;
    const f = new TargetFrame(() => cleared++);
    f.set({ id: "m1", kind: "monster", name: "Grey Wolf", level: 9, hp: 115, maxHp: 230 }, 5);
    expect(f.el.hidden).toBe(false);
    expect(f.el.dataset.band).toBe("hard");
    expect(f.el.querySelector(".gui-target-name")!.textContent).toBe("Grey Wolf");
    expect(f.el.querySelector(".gui-bar-value")!.textContent).toBe("115 / 230 (50%)");
    const name = f.el.querySelector(".gui-target-name")!;
    f.set({ id: "m1", kind: "monster", name: "Grey Wolf", level: 9, hp: 115, maxHp: 230 }, 5);
    expect(f.el.querySelector(".gui-target-name")).toBe(name);
    f.el.querySelector<HTMLButtonElement>(".gui-target-x")!.click();
    expect(cleared).toBe(1);
    f.set(null, 5);
    expect(f.el.hidden).toBe(true);
  });
});

describe("buff bar", () => {
  it("knows debuffs, refreshes a recast and counts down", () => {
    expect(buffIsDebuff("slow")).toBe(true);
    expect(buffIsDebuff("damageTaken", -0.3)).toBe(false);
    expect(buffIsDebuff("damageTaken", 0.2)).toBe(true);
    expect(buffIsDebuff("atk", 0.15)).toBe(false);
    const a = addBuff([], { stat: "atk", until: 1000, durationMs: 1000, down: false }, 0);
    const b = addBuff(a, { stat: "atk", until: 5000, durationMs: 5000, down: false }, 100);
    expect(b).toHaveLength(1);
    expect(b[0]!.until).toBe(5000);
    expect(buffTimeText(9_100)).toBe("10");
    expect(buffTimeText(65_000)).toBe("1:05");
  });

  it("renders a tile per effect and drops finished ones", () => {
    const bar = new BuffBar();
    bar.add("def", 3000, undefined, 0);
    bar.add("slow", 1000, undefined, 0);
    expect(bar.el.querySelectorAll(".gui-buff")).toHaveLength(2);
    expect(bar.el.querySelector(".gui-buff.down")).not.toBeNull();
    bar.render(2000);
    expect(bar.el.querySelectorAll(".gui-buff")).toHaveLength(1);
    bar.dispose();
  });
});

describe("quest navigation", () => {
  it("puts ! on the giver of a new quest and ? on a talk target or a hand-in", () => {
    expect(npcQuestMarkers(quests({ available: ["tut_01"] }), null).get("drill_instructor")).toBe(
      "available",
    );
    const talk = quests({ active: [{ questId: "tut_01", progress: [0], complete: false }] });
    expect(npcQuestMarkers(talk, null).get("drill_instructor")).toBe("talk");
    const done = quests({
      active: [{ questId: "tut_02", progress: [3], complete: true }],
      available: ["tut_01"],
    });
    expect(npcQuestMarkers(done, null).get("drill_instructor")).toBe("turnIn");
    expect(npcQuestMarkers(null, null).size).toBe(0);
  });

  it("resolves the school master giver from the character's school", () => {
    const def = questDef("tier2_trial")!;
    expect(questGiver(def, null)).toBeNull();
    expect(questGiver(def, "taoist")).toBe("master_taoist");
  });

  it("finds the next step: hand-in, objective, window, or the giver of a new quest", () => {
    const q = quests({
      active: [
        { questId: "tut_02", progress: [1], complete: false },
        { questId: "tut_03", progress: [0, 0], complete: false },
        { questId: "tut_04", progress: [0], complete: false },
        { questId: "tut_09", progress: [2], complete: false },
      ],
      available: ["tut_05"],
    });
    expect(questGoal("tut_02", q, null)).toEqual({ kind: "monster", monsterId: "wild_boar" });
    expect(questGoal("tut_03", q, null)).toEqual({ kind: "window", window: "inventory" });
    expect(questGoal("tut_04", q, null)).toEqual({ kind: "window", window: "skills" });
    expect(questGoal("tut_09", q, null)).toEqual({ kind: "npcRole", role: "school_master" });
    expect(questGoal("tut_05", q, null)).toEqual({ kind: "npc", npcId: "drill_instructor" });
    expect(
      questGoal("tut_02", quests({ active: [{ questId: "tut_02", progress: [3], complete: true }] }), null),
    ).toEqual({ kind: "npc", npcId: "drill_instructor" });
    expect(questGoal("tut_07", q, null)).toBeNull();
  });

  it("turns a goal into a spot in this zone (nearest NPC / spawn, skipping masters already greeted)", () => {
    const npcs = [
      { npcId: "drill_instructor", x: 1, z: 2 },
      { npcId: "master_taoist", x: 10, z: 0 },
      { npcId: "master_mohist", x: 3, z: 0 },
    ];
    const from = { x: 0, z: 0 };
    expect(goalPoint({ kind: "npc", npcId: "drill_instructor" }, "changan_outskirts", npcs, from)).toEqual({
      x: 1,
      z: 2,
      npcId: "drill_instructor",
    });
    const role: QuestGoal = { kind: "npcRole", role: "school_master" };
    expect(goalPoint(role, "changan_outskirts", npcs, from)?.npcId).toBe("master_mohist");
    expect(goalPoint(role, "changan_outskirts", npcs, from, new Set(["master_mohist"]))?.npcId).toBe(
      "master_taoist",
    );
    expect(goalPoint({ kind: "monster", monsterId: "wild_boar" }, "changan_outskirts", npcs, from)).toEqual({
      x: -32,
      z: 18,
    });
    expect(
      goalPoint({ kind: "monster", monsterId: "wild_boar" }, "qinling_foothills", npcs, from),
    ).toBeNull();
    expect(goalPoint({ kind: "npc", npcId: "camp_merchant" }, "changan_outskirts", npcs, from)).toBeNull();
  });
});

describe("dock red dots", () => {
  it("lights up for stat points, an affordable skill level, quests and the daily stipend", () => {
    expect(statPointsToSpend({ progress: progress({ unspentStatPoints: 2 }) })).toBe(true);
    expect(statPointsToSpend({ progress: null })).toBe(false);
    const skills = {
      known: [{ skillId: "recruit_basic_slash", level: 1, enlightened: false, usable: true }],
      hotbar: [],
      cooldowns: {},
      trialSkill: null,
    } as SkillsMsg;
    expect(canUpgradeSkill({ skills, me: me({ qi: 79 }) })).toBe(false);
    expect(canUpgradeSkill({ skills, me: me({ qi: 80 }) })).toBe(true);
    expect(questNeedsAttention({ quests: quests({ available: ["tut_01"] }) })).toBe(true);
    expect(questNeedsAttention({ quests: quests() })).toBe(false);
    const monthly = { startDay: "", endDay: "", boundJadePerDay: 100, claimedToday: false, daysLeft: 3 };
    expect(stipendToClaim({ mall: { monthly } as never })).toBe(true);
    expect(stipendToClaim({ mall: { monthly: { ...monthly, claimedToday: true } } as never })).toBe(false);
  });
});

describe("tips", () => {
  it("shows one tip at a time in order and skips done ones", () => {
    const store = {
      me: me(),
      quests: quests({ available: ["tut_01"] }),
      skills: null,
      progress: null,
      inventory: null,
    };
    expect(currentHint(store, new Set())?.id).toBe("move");
    expect(currentHint(store, new Set(["move"]))?.id).toBe("quest");
    const fighting = {
      ...store,
      quests: quests({ active: [{ questId: "tut_02", progress: [0], complete: false }] }),
    };
    expect(currentHint(fighting, new Set(["move", "quest", "goTo"]))?.id).toBe("attack");
    expect(currentHint({ ...store, me: null }, new Set())).toBeNull();
    expect(new Set(HINTS.map((x) => x.id)).size).toBe(HINTS.length);
  });

  it("finishes tips when the player does the thing, and can be turned off", () => {
    const { room, emit } = fakeRoom();
    const root = document.createElement("div");
    document.body.append(root);
    const ui = mountGameUiOn(root, room);
    emit("me", me());
    const tip = root.querySelector<HTMLElement>(".gui-hints")!;
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toContain("W A S D");
    ui.notify("moved");
    expect(tip.hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem("mk7.hints.done")!)).toEqual(["move"]);
    window.dispatchEvent(new CustomEvent("mk7:resetTips"));
    expect(tip.hidden).toBe(false);
    updateSettings({ tips: false });
    expect(tip.hidden).toBe(true);
    ui.dispose();
  });
});

describe("game UI wiring", () => {
  it("shows own buffs from fx, the target frame, and walks the tracker's Go button", () => {
    const { room, emit } = fakeRoom();
    const root = document.createElement("div");
    document.body.append(root);
    const goals: QuestGoal[] = [];
    const ui = mountGameUiOn(root, room, { goTo: (g) => (goals.push(g), g.kind !== "monster") });
    emit("me", me());
    emit("fx", [
      { t: "buff", id: "p1", stat: "def", durationMs: 3000, x: 0, z: 0 },
      { t: "buff", id: "other", stat: "atk", durationMs: 3000, x: 0, z: 0 },
    ]);
    expect(root.querySelectorAll(".gui-buff")).toHaveLength(1);

    ui.setTarget({ id: "m", kind: "monster", name: "Wild Boar", level: 2, hp: 5, maxHp: 60 });
    expect(root.querySelector<HTMLElement>(".gui-target")!.hidden).toBe(false);
    ui.setTarget(null);
    expect(root.querySelector<HTMLElement>(".gui-target")!.hidden).toBe(true);

    emit(
      "quests",
      quests({
        active: [
          { questId: "tut_01", progress: [0], complete: false },
          { questId: "tut_02", progress: [0], complete: false },
          { questId: "tut_04", progress: [0], complete: false },
        ],
      }),
    );
    const go = (id: string) => root.querySelector<HTMLButtonElement>(`.gui-tracker-go[data-quest='${id}']`)!;
    go("tut_01").click();
    expect(goals).toEqual([{ kind: "npc", npcId: "drill_instructor" }]);
    go("tut_02").click();
    expect(root.querySelector(".gui-toast")?.textContent).toContain("not on this map");
    go("tut_04").click();
    expect(root.querySelector<HTMLElement>(".gui-skills")?.hidden).toBe(false);
    ui.dispose();
  });
});

describe("settings", () => {
  it("parses stored settings defensively and keeps the old camera key", () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("{bad")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings(JSON.stringify({ uiScale: 1.2, tips: false, showFps: "yes" }))).toEqual({
      ...DEFAULT_SETTINGS,
      uiScale: 1.2,
      tips: false,
    });
    expect(parseSettings(JSON.stringify({ uiScale: 7 })).uiScale).toBe(1);
    localStorage.setItem("mk7.rotateCamera", "false");
    expect(parseSettings(null).rotateCamera).toBe(false);
  });

  it("has every new text in both languages", () => {
    const keys = [
      ...CONTROL_KEYS.flatMap(([k, v]) => (k.includes(".") ? [k, v] : [v])),
      ...HINTS.map((x) => x.key),
      "target.band.deadly",
      "dock.system",
      "quest.goNotHere",
      "npcMark.available",
      "npcRole.blacksmith",
      "settings.uiScale",
      "system.resume",
    ];
    for (const k of keys) {
      expect(th, k).toHaveProperty([k]);
      expect(en, k).toHaveProperty([k]);
    }
  });
});
