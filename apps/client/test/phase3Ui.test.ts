import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import type { NpcMsg, ProgressMsg, QuestsMsg, ShopDoneMsg, SkillsMsg } from "@mk7/shared";
import { gameData } from "@mk7/shared";
import { setLocale, t } from "../src/i18n.ts";
import { mountGameUiOn, type UiRoom } from "../src/ui/game/index.ts";
import {
  gameErrorKey,
  PHASE3_ERRORS,
  type InvItem,
  type InventoryMsg,
  type MeMsg,
} from "../src/ui/game/logic.ts";
import {
  adjustAllocation,
  autoFillHotbar,
  assignHotbar,
  bonusParts,
  canAssign,
  clampQty,
  cooldownState,
  emptyAllocation,
  formatCooldown,
  hotbarKeyIndex,
  meridianCost,
  meridianViews,
  normalizeHotbar,
  npcOptionViews,
  objectiveLines,
  pairOutcome,
  pathRelations,
  pathSlotState,
  progressToasts,
  questDef,
  questToasts,
  rewardParts,
  ServerClock,
  skillToasts,
  slotBlock,
  trackedQuests,
  upgradeCost,
  validateAllocation,
} from "../src/ui/game/progression.ts";

const progress = (p: Partial<ProgressMsg> = {}): ProgressMsg => ({
  baseStats: { str: 5, agi: 5, int: 5, vit: 5, spi: 5 },
  unspentStatPoints: 0,
  freeStatResets: 0,
  school: null,
  schoolTier: 0,
  formerSchools: [],
  mainPath: null,
  subPath: null,
  stance: "balanced",
  stanceReadyAt: 0,
  meridians: {},
  rankMilitary: 0,
  rankCivil: 0, // phase 6
  rankLine: null, // phase 6
  synergySkill: null,
  deviation: false,
  ...p,
});
const known = (skillId: string, level = 1, usable = true, enlightened = false) => ({
  skillId,
  level,
  usable,
  enlightened,
});

describe("phase 3 ui logic", () => {
  it("estimates the server clock offset from our own casts", () => {
    const clock = new ServerClock();
    expect(clock.offset).toBe(0);
    expect(clock.synced).toBe(false);
    // Server is 5 s ahead; the cooldown reached us 40 ms / 120 ms after the cast.
    clock.fromCooldown(1_005_000 + 3000, 3000, 1_000_040);
    clock.fromCooldown(1_010_000 + 6000, 6000, 1_005_120);
    expect(clock.offset).toBe(4960); // the least-delayed sample wins
    expect(clock.now(2_000_000)).toBe(2_004_960);
    clock.fromCooldown(1, 0, 1); // zero-length cooldowns carry no information
    clock.add(Number.NaN);
    expect(clock.offset).toBe(4960);
  });

  it("computes cooldown sweep and labels", () => {
    expect(cooldownState(undefined, 3000, 1000)).toEqual({ remainingMs: 0, fraction: 0 });
    expect(cooldownState(4000, 3000, 2500)).toEqual({ remainingMs: 1500, fraction: 0.5 });
    expect(cooldownState(9000, 3000, 1000).fraction).toBe(1); // skew past the nominal length
    expect(cooldownState(500, 3000, 1000).remainingMs).toBe(0);
    expect(cooldownState(2000, 0, 1000).fraction).toBe(1);
    expect([0, 450, 1000, 4100, 59_000, 125_000].map(formatCooldown)).toEqual([
      "",
      "0.5",
      "1",
      "5",
      "59",
      "3m",
    ]);
  });

  it("assigns hotbar slots by moving and swapping", () => {
    expect(normalizeHotbar(["a", null])).toHaveLength(10);
    expect(normalizeHotbar(undefined).every((x) => x === null)).toBe(true);
    const bar = normalizeHotbar(["a", "b", null]);
    expect(assignHotbar(bar, 2, "c").slice(0, 3)).toEqual(["a", "b", "c"]);
    expect(assignHotbar(bar, 1, "a").slice(0, 3)).toEqual(["b", "a", null]); // swap
    expect(assignHotbar(bar, 5, "a").slice(0, 6)).toEqual([null, "b", null, null, null, "a"]); // move
    expect(assignHotbar(bar, 0, null)[0]).toBeNull();
    expect(assignHotbar(bar, 12, "x")).toEqual(bar);
    expect(["1", "9", "0", "a", "-"].map(hotbarKeyIndex)).toEqual([0, 8, 9, null, null]);
    const k = [known("recruit_basic_slash")];
    expect(canAssign("recruit_basic_slash", k)).toBe(true);
    expect(canAssign("recruit_guard", k)).toBe(false); // not known
    expect(canAssign("nope", [known("nope")])).toBe(false);
  });

  it("fills an empty hotbar and puts newly learned skills in a free slot", () => {
    const msg = (list: SkillsMsg["known"], hotbar: (string | null)[]): SkillsMsg => ({
      known: list,
      hotbar,
      cooldowns: {},
      trialSkill: null,
    });
    const first = msg(
      [known("recruit_basic_slash"), known("recruit_guard"), known("strategist_pincer", 1, false)],
      [],
    );
    expect(autoFillHotbar(null, first)?.slice(0, 3)).toEqual(["recruit_basic_slash", "recruit_guard", null]);
    const bar = ["recruit_guard", null, "recruit_basic_slash"];
    const before = msg([known("recruit_basic_slash"), known("recruit_guard")], bar);
    expect(autoFillHotbar(null, before)).toBeNull(); // a bar the player arranged is left alone
    const after = msg([...before.known, known("recruit_whirlwind")], bar);
    expect(autoFillHotbar(before, after)?.slice(0, 3)).toEqual([
      "recruit_guard",
      "recruit_whirlwind",
      "recruit_basic_slash",
    ]);
    expect(autoFillHotbar(after, after)).toBeNull();
  });

  it("explains why a slot can't be used", () => {
    const k = [known("recruit_basic_slash"), known("strategist_pincer", 1, false)];
    const ctx = { mp: 100, dead: false, remainingMs: 0 };
    expect(slotBlock("recruit_basic_slash", k, ctx)).toBeNull();
    expect(slotBlock("recruit_basic_slash", k, { ...ctx, mp: 1 })).toBe("mp");
    expect(slotBlock("recruit_basic_slash", k, { ...ctx, remainingMs: 10 })).toBe("cooldown");
    expect(slotBlock("recruit_basic_slash", k, { ...ctx, dead: true })).toBe("dead");
    expect(slotBlock("strategist_pincer", k, ctx)).toBe("locked");
    expect(slotBlock("taoist_thunder_talisman", k, ctx)).toBe("unknown");
    expect(
      slotBlock("taoist_thunder_talisman", k, { ...ctx, trialSkill: "taoist_thunder_talisman" }),
    ).toBeNull();
  });

  it("prices skill upgrades with qi and asks for a full set at level 10", () => {
    const def = gameData().skillById.get("recruit_basic_slash")!;
    expect(upgradeCost(def, 1)).toEqual({ qi: def.qiCostByLevel[1], needsSet: false });
    expect(upgradeCost(def, 9)).toEqual({ qi: def.qiCostByLevel[9], needsSet: true });
    expect(upgradeCost(def, 10)).toBeNull();
  });

  it("validates and adjusts stat allocation", () => {
    const a = { ...emptyAllocation(), str: 3, vit: 2 };
    expect(validateAllocation(a, 5)).toBeNull();
    expect(validateAllocation(a, 4)).toBe("too_many");
    expect(validateAllocation(emptyAllocation(), 5)).toBe("empty");
    expect(validateAllocation({ ...a, agi: -1 }, 10)).toBe("negative");
    expect(validateAllocation({ ...a, agi: 0.5 }, 10)).toBe("not_integer");
    expect(adjustAllocation(a, "str", 5, 5).str).toBe(3); // nothing left
    expect(adjustAllocation(a, "agi", 1, 6).agi).toBe(1);
    expect(adjustAllocation(a, "agi", 5, 7).agi).toBe(2); // clamped to what's left
    expect(adjustAllocation(a, "vit", -9, 5).vit).toBe(0);
  });

  it("formats quest objectives, rewards and the tracker order", () => {
    const boar = questDef("tut_02")!;
    const lines = objectiveLines(boar, { questId: "tut_02", progress: [2], complete: false }, "en");
    setLocale("en");
    expect(lines.map((l) => t(l.key, l.vars))).toEqual(["Defeat Wild Boar 2/3"]);
    expect(lines[0]!.done).toBe(false);
    const over = objectiveLines(boar, { questId: "tut_02", progress: [99], complete: false }, "en");
    expect([over[0]!.cur, over[0]!.done]).toEqual([3, true]);
    const gear = objectiveLines(
      questDef("tut_03")!,
      { questId: "tut_03", progress: [1], complete: false },
      "en",
    );
    expect(gear.map((l) => [t(l.key, l.vars), l.done])).toEqual([
      ["Equip gear 1/1", true],
      ["Use Small Wound Salve 0/1", false],
    ]);
    const thLines = objectiveLines(boar, undefined, "th");
    setLocale("th");
    expect(t(thLines[0]!.key, thLines[0]!.vars)).toBe("ปราบหมูป่า 0/3");
    setLocale("en");
    expect(rewardParts(questDef("tut_01")!, "en").map((r) => t(r.key, r.vars))).toEqual([
      "+60 EXP",
      "+10 silver",
      "Wooden Training Sword ×1",
    ]);
    expect(rewardParts(questDef("tut_05")!, "en").map((r) => t(r.key, r.vars))).toContain(
      "2 h of loyal guard time",
    );
    const q: QuestsMsg = {
      active: [
        { questId: "tut_03", progress: [0, 0], complete: false },
        { questId: "ghost", progress: [], complete: false },
        { questId: "tut_02", progress: [3], complete: true },
      ],
      completed: [],
      available: [],
    };
    expect(trackedQuests(q).map((x) => x.def.id)).toEqual(["tut_02", "tut_03"]);
  });

  it("turns npc options into ordered, labelled actions", () => {
    const msg: NpcMsg = {
      npcId: "master_taoist",
      options: [
        { kind: "shop", items: [{ itemId: "hp_potion_small", price: 10 }] },
        { kind: "trySchoolSkill", schoolId: "taoist", skillId: "taoist_thunder_talisman" },
        { kind: "advanceTier", tier: 2, fee: 5000, levelReq: 40 },
        { kind: "turnIn", questId: "tut_02" },
        { kind: "joinSchool", schoolId: "taoist" },
        { kind: "accept", questId: "tut_03" },
      ],
    };
    const quests: QuestsMsg = {
      active: [{ questId: "tut_02", progress: [1], complete: false }],
      completed: [],
      available: [],
    };
    const views = npcOptionViews(msg, { quests, level: 3, silver: 100, school: null }, "en");
    setLocale("en");
    expect(views.map((v) => [v.id, t(v.key, v.vars), v.blocked])).toEqual([
      ["turnIn:tut_02", "Turn in: Lesson 2: Boar Hunt", "npc.blockedIncomplete"],
      ["accept:tut_03", "Accept: Lesson 3: Bag and Gear", null],
      ["tier:2", "Advance to Senior Disciple", "npc.blockedLevel"],
      ["join:taoist", "Join the Taoist School", null],
      ["try:taoist", "Try the signature skill: Ninefold Thunder Talisman", null],
      ["shop", "Shop", null],
    ]);
    const rich = npcOptionViews(msg, { quests: null, level: 45, silver: 10, school: "taoist" }, "en");
    expect(rich.find((v) => v.id === "tier:2")?.blocked).toBe("npc.blockedSilver");
    expect(rich.find((v) => v.id === "join:taoist")?.blocked).toBe("npc.blockedHasSchool");
    expect(rich.find((v) => v.id === "turnIn:tut_02")?.blocked).toBeNull(); // trust the server
    expect([clampQty("7", 5), clampQty("abc", 5), clampQty(0, 5), clampQty(3.7, 99)]).toEqual([5, 1, 1, 3]);
  });

  it("computes meridian costs and states", () => {
    const m = gameData().meridians;
    expect(meridianCost(0, 0)).toBe(m.baseCostByPoint[0]);
    expect(meridianCost(11, 4)).toBe(Math.round(m.baseCostByPoint[4]! * m.costMultiplierByMeridian[11]!));
    expect(meridianCost(12, 0)).toBeNull();
    const views = meridianViews({ lung: 5, [m.meridians[1]!.id]: 2 }, 5, 200);
    expect(views).toHaveLength(12);
    expect(views[0]!.state).toBe("complete");
    expect(views[1]).toMatchObject({ opened: 2, state: "no_qi", nextCost: meridianCost(1, 2) });
    expect(views[2]!.state).toBe("locked_level");
    expect(bonusParts({ hp: 40, crit: 0.5, hpPercent: 0.05, damageTaken: -0.03 })).toEqual([
      { stat: "hp", value: "+40" },
      { stat: "crit", value: "+0.5" },
      { stat: "hp", value: "+5%" },
      { stat: "damageTaken", value: "−3%" },
    ]);
  });

  it("explains path rivalries, synergies and deviations", () => {
    const garuda = pathRelations("garuda");
    expect(garuda).toContainEqual({ kind: "strong", other: "naga", multiplier: 1.25 });
    expect(garuda).toContainEqual({ kind: "strong", other: "mahoraga", multiplier: 1.15 });
    expect(garuda).toContainEqual({ kind: "deviation", other: "naga" });
    expect(pathRelations("naga")).toContainEqual({ kind: "weak", other: "garuda", multiplier: 0.85 });
    expect(pathRelations("kinnara")).toContainEqual({
      kind: "synergy",
      other: "gandharva",
      skillId: "celestial_pageant",
    });
    expect(pathRelations("asura")).toContainEqual({ kind: "lowerHp", other: "deva", bonus: 0.1 });
    expect(pairOutcome("kinnara", "gandharva")).toBe("synergy");
    expect(pairOutcome("deva", "asura")).toBe("deviation");
    expect(pairOutcome("deva", "naga")).toBeNull();
    expect(pathSlotState("main", progress(), 19)).toBe("locked_level");
    expect(pathSlotState("main", progress(), 20)).toBe("open");
    expect(pathSlotState("sub", progress(), 70)).toBe("locked_main");
    expect(pathSlotState("sub", progress({ mainPath: "naga" }), 59)).toBe("locked_level");
    expect(pathSlotState("sub", progress({ mainPath: "naga" }), 60)).toBe("open");
    expect(pathSlotState("main", progress({ mainPath: "naga" }), 60)).toBe("chosen");
  });

  it("turns state changes into toasts", () => {
    setLocale("en");
    const s0: SkillsMsg = {
      known: [known("recruit_basic_slash")],
      hotbar: [],
      cooldowns: {},
      trialSkill: null,
    };
    const s1: SkillsMsg = {
      ...s0,
      known: [known("recruit_basic_slash", 2), known("recruit_whirlwind")],
    };
    expect(skillToasts(s0, s1, "en").map((x) => t(x.key, x.vars))).toEqual([
      "Basic Slash is now Lv 2",
      "New skill: Camp Circle Sweep",
    ]);
    const p1 = progress({ school: "taoist", schoolTier: 1, mainPath: "naga", meridians: { lung: 1 } });
    expect(progressToasts(progress(), p1, "en").map((x) => t(x.key, x.vars))).toEqual([
      "You joined the Taoist School!",
      "Main path: Naga",
      "Lung Meridian: 1 point(s) open",
    ]);
    const q0: QuestsMsg = {
      active: [{ questId: "tut_02", progress: [2], complete: false }],
      completed: [],
      available: [],
    };
    const q1: QuestsMsg = {
      active: [
        { questId: "tut_02", progress: [3], complete: true },
        { questId: "tut_03", progress: [0, 0], complete: false },
      ],
      completed: ["tut_01"],
      available: [],
    };
    expect(questToasts(q0, q1, "en").map((x) => t(x.key, x.vars))).toEqual([
      "Quest ready: Lesson 2: Boar Hunt — go turn it in",
      "Quest accepted: Lesson 3: Bag and Gear",
      "Quest complete: Lesson 1: Report for Duty",
    ]);
  });

  it("has text for every phase 3 error code in both locales", () => {
    for (const code of PHASE3_ERRORS) {
      expect(gameErrorKey(code)).toBe(`gerr.${code}`);
      expect(th).toHaveProperty(`gerr.${code}`);
      expect(en).toHaveProperty(`gerr.${code}`);
    }
  });
});

describe("phase 3 windows (jsdom)", () => {
  type Handler = (payload: never) => void;
  function fakeRoom() {
    const handlers = new Map<string, Handler>();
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
    return { room, handlers, sent, emit };
  }
  const me = (p: Partial<MeMsg> = {}): MeMsg => ({
    id: "p1",
    level: 20,
    exp: 0,
    expToNext: 100,
    qi: 5000,
    hp: 100,
    maxHp: 100,
    mp: 50,
    maxMp: 50,
    stats: { atk: 30, def: 12 },
    speed: 4.2,
    dead: false,
    respawnAt: 0,
    ...p,
  });
  const item = (p: Partial<InvItem>): InvItem => ({
    id: p.id ?? "x",
    itemDefId: "boar_hide",
    qty: 1,
    grade: "white",
    enhance: 0,
    location: "bag",
    slot: null,
    equipSlot: null,
    expiresAt: null,
    ...p,
  });
  const inv = (items: InvItem[], silver = 500): InventoryMsg => ({
    silver,
    bagSize: 40,
    items,
    dropFilter: { convertGrades: [] },
  });
  const key = (k: string, target: EventTarget = window) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  const q = <T extends Element = HTMLButtonElement>(root: ParentNode, sel: string) => {
    const el = root.querySelector<T & Element>(sel);
    if (!el) throw new Error(`missing ${sel}`);
    return el as T;
  };

  let root: HTMLElement;
  beforeEach(() => {
    setLocale("en");
    root = document.createElement("div");
    document.body.append(root);
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    setLocale("th");
  });

  it("hotbar: casts with 1–0, greys out on MP, sweeps cooldowns and assigns by click", () => {
    const { room, sent, emit } = fakeRoom();
    const casts: string[] = [];
    const ui = mountGameUiOn(root, room, {
      castSkill: (id) => {
        casts.push(id);
        room.send("useSkill", { skillId: id });
        return true;
      },
    });
    emit("me", me());
    emit("skills", {
      known: [
        known("recruit_basic_slash"),
        known("recruit_whirlwind", 3, true, true),
        known("strategist_pincer", 1, false),
      ],
      hotbar: ["recruit_basic_slash", "recruit_whirlwind", "strategist_pincer"],
      cooldowns: {},
      trialSkill: null,
    } satisfies SkillsMsg);
    const slots = root.querySelectorAll<HTMLButtonElement>(".gui-hb-slot");
    expect(slots).toHaveLength(10);
    expect(slots[0]!.textContent).toContain("Basic Slash");
    // Each skill shows its icon, tinted by what it hits.
    const icon = slots[0]!.querySelector<HTMLElement>(".gui-skill-icon")!;
    expect(icon.hidden).toBe(false);
    expect(icon.style.getPropertyValue("--icon")).toContain("assets/icons/skills/recruit_basic_slash.svg");
    expect(icon.dataset.tone).toBe("enemy");
    expect(slots[1]!.querySelector<HTMLElement>(".gui-skill-icon")!.dataset.tone).toBe("area");
    expect(slots[3]!.querySelector<HTMLElement>(".gui-skill-icon")!.hidden).toBe(true);
    expect(slots[2]!.classList.contains("locked")).toBe(true);

    key("1");
    expect(casts).toEqual(["recruit_basic_slash"]);
    // The server answers with a cooldown on its own clock (10 s ahead of ours).
    const now = Date.now();
    emit("skills", {
      known: [
        known("recruit_basic_slash"),
        known("recruit_whirlwind", 3, true, true),
        known("strategist_pincer", 1, false),
      ],
      hotbar: ["recruit_basic_slash", "recruit_whirlwind", "strategist_pincer"],
      cooldowns: { recruit_basic_slash: now + 10_000 + 3000 },
      trialSkill: null,
    } satisfies SkillsMsg);
    expect(ui.store.clock.offset).toBeGreaterThan(9_900);
    expect(ui.store.clock.offset).toBeLessThanOrEqual(10_000);
    expect(slots[0]!.dataset.state).toBe("cooldown");
    expect(slots[0]!.querySelector(".gui-hb-cd")?.textContent).toBe("3");
    expect(slots[0]!.querySelector<HTMLElement>(".gui-hb-sweep")!.hidden).toBe(false);
    // Pressing it again during the cooldown gives local feedback instead of a request.
    key("1");
    expect(casts).toHaveLength(1);
    expect(root.querySelector(".gui-toast-error")?.textContent).toBe("Still on cooldown");

    emit("me", me({ mp: 5 }));
    expect(slots[1]!.classList.contains("no-mp")).toBe(true);
    key("2");
    expect(casts).toHaveLength(1);

    // Locked (former school) skill: refused locally.
    key("3");
    expect(casts).toHaveLength(1);

    // Typing in an input never fires the hotbar.
    const input = document.createElement("input");
    root.append(input);
    key("1", input);
    expect(casts).toHaveLength(1);
    input.remove();

    // Click-to-assign from the skills window (K).
    key("k");
    const skillsWin = q<HTMLElement>(root, ".gui-skills");
    expect(skillsWin.hidden).toBe(false);
    expect(skillsWin.textContent).toContain("Enlightened");
    expect(skillsWin.textContent).toContain("Locked");
    q(skillsWin, "[data-key='pick:recruit_whirlwind']").click();
    expect(root.querySelector(".gui-hotbar-hint")?.textContent).toContain("Camp Circle Sweep");
    slots[5]!.click();
    const set = sent.filter(([type]) => type === "setHotbar").at(-1)?.[1] as { slots: (string | null)[] };
    expect(set.slots).toEqual([
      "recruit_basic_slash",
      null,
      "strategist_pincer",
      null,
      null,
      "recruit_whirlwind",
      null,
      null,
      null,
      null,
    ]);
    // Right-click clears a slot.
    slots[0]!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect((sent.at(-1)![1] as { slots: unknown[] }).slots[0]).toBeNull();

    // Upgrade with qi; Esc closes the window without reaching the session.
    q(skillsWin, "[data-key='up:recruit_whirlwind']").click();
    expect(sent).toContainEqual(["upgradeSkill", { skillId: "recruit_whirlwind" }]);
    let leaked = false;
    const leak = () => (leaked = true);
    window.addEventListener("keydown", leak);
    key("Escape");
    window.removeEventListener("keydown", leak);
    expect(leaked).toBe(false);
    expect(skillsWin.hidden).toBe(true);
    ui.dispose();
    expect(root.children).toHaveLength(0);
  });

  it("skills window studies scriptures from the bag", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("me", me({ level: 4, qi: 1000 }));
    emit("skills", { known: [known("recruit_basic_slash")], hotbar: [], cooldowns: {}, trialSkill: null });
    key("k");
    expect(sent).toContainEqual(["inventory", {}]);
    emit(
      "inventory",
      inv([
        item({ id: "11111111-1111-4111-8111-111111111111", itemDefId: "scripture:recruit_whirlwind" }),
        item({ id: "22222222-2222-4222-8222-222222222222", itemDefId: "scripture:naga_wave_palm" }),
      ]),
    );
    const study = q(root, "[data-key='study:11111111-1111-4111-8111-111111111111']");
    expect(study.disabled).toBe(false);
    study.click();
    expect(sent).toContainEqual(["study", { itemId: "11111111-1111-4111-8111-111111111111" }]);
    // Path scripture needs level 20.
    expect(q(root, "[data-key='study:22222222-2222-4222-8222-222222222222']").disabled).toBe(true);
    expect(root.querySelector(".gui-combos")?.textContent).toContain("Camp-Breaker Triple Cut");
    ui.dispose();
  });

  it("character window allocates points, resets, switches stance, resigns and picks a path", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("me", me({ level: 20 }));
    emit("inventory", inv([item({ id: "r1", itemDefId: "school_resignation_letter" })]));
    emit(
      "progress",
      progress({ unspentStatPoints: 3, freeStatResets: 1, school: "taoist", schoolTier: 1, rankMilitary: 9 }),
    );
    key("c");
    const win = q<HTMLElement>(root, ".gui-char");
    expect(win.hidden).toBe(false);
    expect(win.textContent).toContain("Taoist School");
    expect(win.textContent).toContain("Disciple");
    expect(win.textContent).toContain("3 points left");
    q(win, "[data-key='plus:str']").click();
    q(win, "[data-key='plus:str']").click();
    q(win, "[data-key='plus:vit']").click();
    expect(q(win, "[data-key='plus:agi']").disabled).toBe(true); // nothing left
    q(win, "[data-key='minus:str']").click();
    q(win, "[data-key='alloc:confirm']").click();
    expect(sent).toContainEqual(["allocateStats", { str: 1, agi: 0, int: 0, vit: 1, spi: 0 }]);

    // Two-click reset.
    const reset = q(win, "[data-key='reset']");
    reset.click();
    expect(sent.some(([type]) => type === "resetStats")).toBe(false);
    expect(reset.textContent).toBe("Click again to reset");
    reset.click();
    expect(sent).toContainEqual(["resetStats", {}]);

    q(win, "[data-key='stance:offense']").click();
    expect(sent).toContainEqual(["setStance", { stance: "offense" }]);
    emit(
      "progress",
      progress({ school: "taoist", schoolTier: 1, stance: "offense", stanceReadyAt: Date.now() + 9000 }),
    );
    expect(q(win, "[data-key='stance:defense']").disabled).toBe(true);
    expect(win.textContent).toMatch(/Can switch in \d+s/);

    const resign = q(win, "[data-key='resign']");
    resign.click();
    resign.click();
    expect(sent).toContainEqual(["resignSchool", {}]);

    // Main path at Lv 20: preview shows rivalries, choosing is two-click.
    q(win, "[data-key='path:garuda']").click();
    expect(win.querySelector(".gui-path-detail")?.textContent).toContain("Strong against Naga: damage ×1.25");
    const choose = q(win, "[data-key='choose:garuda']");
    choose.click();
    expect(sent.some(([type]) => type === "choosePath")).toBe(false);
    choose.click();
    expect(sent).toContainEqual(["choosePath", { slot: "main", pathId: "garuda" }]);
    ui.dispose();
  });

  it("character window shows a paper doll of what is worn; a click takes it off", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("me", me({ level: 20 }));
    emit("progress", progress());
    key("c");
    // Opened without an inventory: asks for one, and the doll waits for it.
    expect(sent).toContainEqual(["inventory", {}]);
    const win = q<HTMLElement>(root, ".gui-char");
    expect(win.querySelectorAll(".gui-doll-slot.empty")).toHaveLength(7);
    emit(
      "inventory",
      inv([
        item({ id: "w1", itemDefId: "bronze_jian", grade: "green", location: "equip", equipSlot: "weapon" }),
        item({ id: "s1", itemDefId: "officer_seal", location: "equip", equipSlot: "seal" }),
      ]),
    );
    const weapon = q(win, "[data-key='doll:weapon']");
    expect(weapon.textContent).toContain("Right hand");
    expect(weapon.classList.contains("grade-green")).toBe(true);
    expect(weapon.querySelector<HTMLElement>(".gui-item-icon")?.style.getPropertyValue("--icon")).toContain(
      "assets/icons/items/broadsword.svg",
    );
    expect(q(win, "[data-key='doll:seal']").textContent).toContain("Left hand");
    expect(q(win, "[data-key='doll:helmet']").disabled).toBe(true);
    weapon.click();
    expect(sent).toContainEqual(["unequip", { slot: "weapon" }]);
    ui.dispose();
  });

  it("npc shop: sell several at once, confirm valuables, buy back, right-click sell and toasts", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("me", me({ level: 5 }));
    const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    emit(
      "inventory",
      inv(
        [
          item({ id: A, itemDefId: "wooden_sword", slot: 0 }),
          item({ id: B, itemDefId: "boar_hide", qty: 4, slot: 1 }),
          item({ id: C, itemDefId: "bronze_jian", grade: "blue", enhance: 3, slot: 2 }),
          item({ id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", itemDefId: "padded_vest", location: "buyback" }),
        ],
        3,
      ),
    );
    emit("npc", {
      npcId: "camp_merchant",
      options: [{ kind: "shop", items: [{ itemId: "hp_potion_small", price: 10 }] }],
    } satisfies NpcMsg);
    const npc = q<HTMLElement>(root, ".gui-npc");
    q(npc, "[data-key='tab:sell']").click();
    // Nothing ticked yet: the bulk button is off. "Select junk" ticks only plain white/green gear.
    expect(q(npc, "[data-key='sellSelected']").disabled).toBe(true);
    q(npc, "[data-key='pickJunk']").click();
    expect(q<HTMLInputElement>(npc, `[data-key='pick:${A}']`).checked).toBe(true);
    expect(q<HTMLInputElement>(npc, `[data-key='pick:${C}']`).checked).toBe(false);
    const pickB = q<HTMLInputElement>(npc, `[data-key='pick:${B}']`);
    pickB.checked = true;
    pickB.dispatchEvent(new Event("change"));
    const bulk = q(npc, "[data-key='sellSelected']");
    expect(bulk.textContent).toBe(`Sell selected (2 · ${5 + 4 * 3} silver)`);
    bulk.click();
    expect(sent).toContainEqual([
      "sellMany",
      {
        items: [
          { itemId: A, qty: 1 },
          { itemId: B, qty: 4 },
        ],
      },
    ]);
    // Enhanced blue gear asks once more, alone or in a selection.
    const sellC = q(npc, `[data-key='sell:${C}']`);
    sellC.click();
    expect(sent.some(([type, m]) => type === "sell" && (m as { itemId: string }).itemId === C)).toBe(false);
    sellC.click();
    expect(sent).toContainEqual(["sell", { itemId: C, qty: 1 }]);
    q(npc, "[data-key='pickNone']").click();
    const pickC = q<HTMLInputElement>(npc, `[data-key='pick:${C}']`);
    pickC.checked = true;
    pickC.dispatchEvent(new Event("change"));
    const before = sent.length;
    q(npc, "[data-key='sellSelected']").click();
    expect(sent.length).toBe(before);
    q(npc, "[data-key='sellSelected']").click();
    expect(sent.at(-1)).toEqual(["sellMany", { items: [{ itemId: C, qty: 1 }] }]);

    // Buy back: priced at what it sold for, greyed out without the silver.
    q(npc, "[data-key='tab:buyback']").click();
    const bb = q(npc, "[data-key='buyback:dddddddd-dddd-4ddd-8ddd-dddddddddddd']");
    expect(npc.textContent).toContain("Padded Vest");
    expect(bb.disabled).toBe(true); // costs 5, we have 3
    emit(
      "inventory",
      inv(
        [
          item({ id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", itemDefId: "padded_vest", location: "buyback" }),
          item({ id: A, itemDefId: "wooden_sword", slot: 0 }),
        ],
        50,
      ),
    );
    q(npc, "[data-key='buyback:dddddddd-dddd-4ddd-8ddd-dddddddddddd']").click();
    expect(sent.at(-1)).toEqual(["buyback", { itemId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }]);

    // Right-click in the bag offers Sell while the merchant is open.
    key("i");
    const cell = root.querySelector(`.gui-inv button.gui-cell`)!;
    cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const menu = q<HTMLElement>(root, ".gui-ctx");
    const sell = q(menu, "[data-key='ctx:sell']");
    expect(sell.textContent).toBe("Sell (+5 silver)");
    sell.click();
    expect(sent.at(-1)).toEqual(["sell", { itemId: A, qty: 1 }]);
    key("Escape");
    key("Escape");

    // Toasts for finished trades.
    emit("shopDone", { kind: "sell", silver: 13, count: 2 } satisfies ShopDoneMsg);
    emit("shopDone", {
      kind: "buy",
      silver: -20,
      count: 2,
      itemDefId: "hp_potion_small",
    } satisfies ShopDoneMsg);
    const toasts = q<HTMLElement>(root, ".gui-toasts").textContent;
    expect(toasts).toContain("Sold 2 item(s) for +13 silver");
    expect(toasts).toContain("Bought Small Wound Salve ×2 (−20 silver)");
    ui.dispose();
  });

  it("a merchant whose shop is still locked says which lesson opens it", () => {
    const { room, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("npc", { npcId: "camp_merchant", options: [] } satisfies NpcMsg);
    const npc = q<HTMLElement>(root, ".gui-npc");
    expect(npc.querySelector("[data-key='tab:sell']")).toBeNull();
    expect(q<HTMLElement>(npc, "[data-key='shopLocked']").textContent).toContain(
      gameData().quests.find((x) => x.id === "tut_03")!.name.en,
    );
    ui.dispose();
  });

  it("meridians window opens the next point", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("me", me({ level: 5, qi: 300 }));
    emit("progress", progress({ meridians: { lung: 2 } }));
    key("m");
    const lung = q(root, "[data-key='mer:lung']");
    expect(lung.textContent).toBe(`Open · ${meridianCost(0, 2)} qi`);
    expect(lung.disabled).toBe(true); // 500 qi needed
    emit("me", me({ level: 5, qi: 900 }));
    q(root, "[data-key='mer:lung']").click();
    expect(sent).toContainEqual(["openMeridian", { meridianId: "lung" }]);
    ui.dispose();
  });

  it("quest tracker, quest log and the npc dialog", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room, { instance: true });
    emit("me", me({ level: 3 }));
    emit(
      "inventory",
      inv([item({ id: "33333333-3333-4333-8333-333333333333", itemDefId: "boar_hide", qty: 4 })], 25),
    );
    emit("quests", {
      active: [{ questId: "tut_02", progress: [2], complete: false }],
      completed: ["tut_01"],
      available: ["tut_03"],
    } satisfies QuestsMsg);
    const tracker = q<HTMLElement>(root, ".gui-tracker");
    expect(tracker.textContent).toContain("Lesson 2: Boar Hunt");
    expect(tracker.textContent).toContain("Defeat Wild Boar 2/3");
    emit("quests", {
      active: [{ questId: "tut_02", progress: [3], complete: true }],
      completed: ["tut_01"],
      available: [],
    } satisfies QuestsMsg);
    expect(tracker.textContent).toContain("Done — return to turn it in");
    expect(root.querySelector(".gui-toasts")?.textContent).toContain("Quest ready: Lesson 2: Boar Hunt");
    q(tracker, ".gui-tracker-name").click();
    const log = q<HTMLElement>(root, ".gui-quests");
    expect(log.hidden).toBe(false);
    expect(log.textContent).toContain("+120 EXP");

    emit("npc", {
      npcId: "drill_instructor",
      options: [
        { kind: "turnIn", questId: "tut_02" },
        { kind: "accept", questId: "tut_03" },
        { kind: "startGraduation" },
      ],
    } satisfies NpcMsg);
    const npc = q<HTMLElement>(root, ".gui-npc");
    expect(npc.hidden).toBe(false);
    expect(npc.querySelector("h2")?.textContent).toBe("Drill Instructor Zhang");
    expect(ui.npcOpen).toBe("drill_instructor");
    q(npc, "[data-key='turnIn:tut_02']").click();
    expect(sent).toContainEqual(["turnInQuest", { questId: "tut_02" }]);
    const grad = q(npc, "[data-key='graduation']");
    grad.click();
    grad.click();
    expect(sent).toContainEqual(["startGraduation", {}]);
    // Accepting a quest closes the dialog.
    q(npc, "[data-key='accept:tut_03']").click();
    expect(sent).toContainEqual(["acceptQuest", { questId: "tut_03" }]);
    expect(npc.hidden).toBe(true);
    emit("npc", { npcId: "drill_instructor", options: [{ kind: "startGraduation" }] } satisfies NpcMsg);
    expect(npc.hidden).toBe(false);

    // Esc closes the newest window first (npc), then the quest log.
    key("Escape");
    expect(npc.hidden).toBe(true);
    expect(log.hidden).toBe(false);
    key("Escape");
    expect(log.hidden).toBe(true);

    // Shop: buy with a quantity (typing digits does not trigger the hotbar), sell from the bag.
    emit("npc", {
      npcId: "camp_merchant",
      options: [{ kind: "shop", items: [{ itemId: "hp_potion_small", price: 10 }] }],
    } satisfies NpcMsg);
    q(npc, "[data-key='tab:buy']").click();
    const qty = q<HTMLInputElement>(npc, "[data-key='qty:buy:hp_potion_small']");
    qty.value = "3";
    qty.dispatchEvent(new Event("input"));
    key("3", qty);
    expect(npc.querySelector(".gui-total")?.textContent).toBe("Total 30");
    expect(npc.querySelector(".gui-total")?.classList.contains("bad")).toBe(true); // 25 silver
    qty.value = "2";
    qty.dispatchEvent(new Event("input"));
    q(npc, "[data-key='buy:hp_potion_small']").click();
    expect(sent).toContainEqual(["buy", { npcId: "camp_merchant", itemId: "hp_potion_small", qty: 2 }]);
    expect(sent.some(([type]) => type === "useSkill")).toBe(false);
    q(npc, "[data-key='tab:sell']").click();
    q(npc, "[data-key='sell:33333333-3333-4333-8333-333333333333']").click();
    expect(sent).toContainEqual(["sell", { itemId: "33333333-3333-4333-8333-333333333333", qty: 1 }]);

    // School master: compare schools, then join (two-click) on the offered one only.
    emit("npc", {
      npcId: "master_taoist",
      options: [{ kind: "joinSchool", schoolId: "taoist" }],
    } satisfies NpcMsg);
    q(npc, "[data-key='join:taoist']").click();
    const schools = q<HTMLElement>(root, ".gui-schools");
    expect(schools.hidden).toBe(false);
    expect(schools.querySelectorAll(".gui-school-card")).toHaveLength(6);
    expect(schools.querySelectorAll(".gui-school-card button")).toHaveLength(1);
    expect(schools.textContent).toContain("Paper Fan");
    const join = q(schools, "[data-key='join:taoist']");
    join.click();
    join.click();
    expect(sent).toContainEqual(["joinSchool", { schoolId: "taoist", line: "military" }]); // phase 6: default line

    // Instance: the leave button is two-click.
    const leave = q(root, ".gui-instance [data-key='leaveInstance']");
    leave.click();
    leave.click();
    expect(sent).toContainEqual(["leaveInstance", {}]);

    ui.closeNpc();
    expect(ui.npcOpen).toBeNull();

    // Enlightenment and combo fx become toasts.
    emit("fx", [
      { t: "enlightened", skillId: "recruit_whirlwind" },
      { t: "skill", src: "p1", skillId: "recruit_basic_slash", x: 0, z: 0, combo: "recruit_triple_cut" },
      { t: "skill", src: "someone", skillId: "recruit_basic_slash", x: 0, z: 0, combo: "recruit_triple_cut" },
    ]);
    const toastText = root.querySelector(".gui-toasts")?.textContent ?? "";
    expect(toastText).toContain("Enlightenment! Camp Circle Sweep");
    expect(toastText.match(/Combo!/g)).toHaveLength(1);

    emit("error", { code: "not_enough_qi" });
    expect(root.querySelector(".gui-toasts")?.textContent).toContain("Not enough qi");
    // No markup from server data ever reaches innerHTML.
    emit("npc", {
      npcId: "<img src=x onerror=alert(1)>",
      options: [{ kind: "accept", questId: "<b>x</b>" }],
    });
    expect(root.querySelector("img, b")).toBeNull();
    ui.dispose();
  });
});
