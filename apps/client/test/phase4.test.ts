import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import {
  BotSettings,
  gameData,
  type BotMsg,
  type CampMsg,
  type ItemDef,
  type SkillDef,
  type SkillsMsg,
} from "@mk7/shared";
import {
  ATTACK_RESEND_MS,
  CAST_PENDING_MS,
  decideAuto,
  newAutoState,
  pickPotion,
  pickSkill,
  pickTarget,
  type AutoLookup,
  type AutoMonster,
  type AutoView,
} from "../src/game/autoplay.ts";
import { setLocale } from "../src/i18n.ts";
import {
  botSecondsLeft,
  buyBlock,
  defaultBotSettings,
  durationParts,
  formatClock,
  moveEntry,
  normalizeBotSettings,
  zoneMonsterChoices,
} from "../src/ui/game/bot.ts";
import { campSummary } from "../src/ui/game/camp.ts";
import { botToasts, mountGameUiOn, type UiRoom } from "../src/ui/game/index.ts";
import { gameErrorKey, PHASE4_ERRORS, type InventoryMsg, type MeMsg } from "../src/ui/game/logic.ts";

// ───────────── fixtures ─────────────

const skill = (p: Partial<SkillDef> & { id: string }): SkillDef => ({
  name: { th: p.id, en: p.id },
  type: "active",
  school: null,
  path: null,
  era: null,
  learn: "recruit",
  target: "enemy",
  range: 0,
  cooldownMs: 3000,
  mpCost: 0,
  buffs: [],
  qiCostByLevel: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ...p,
});
const potion = (id: string, use: ItemDef["use"], levelReq = 1): ItemDef => ({
  id,
  name: { th: id, en: id },
  type: "consumable",
  grade: "white",
  levelReq,
  stackable: true,
  use,
  sellPrice: 1,
});
const SKILLS = new Map<string, SkillDef>([
  ["strike", skill({ id: "strike", mpCost: 10 })],
  ["lunge", skill({ id: "lunge", mpCost: 4, range: 8 })],
  ["spin", skill({ id: "spin", target: "aoe_self", radius: 3 })],
  [
    "heal",
    skill({ id: "heal", target: "self", heal: { hpPercentByLevel: [0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0] } }),
  ],
  ["passive", skill({ id: "passive", type: "passive" })],
]);
const ITEMS = new Map<string, ItemDef>([
  ["hp_s", potion("hp_s", { healHpPercent: 0.3, cooldownMs: 10_000 })],
  ["hp_l", potion("hp_l", { healHpPercent: 0.6, cooldownMs: 10_000 }, 30)],
  ["hp_m", potion("hp_m", { healHpPercent: 0.45, cooldownMs: 10_000 })],
  ["mp_s", potion("mp_s", { healMpPercent: 0.3, cooldownMs: 10_000 })],
]);
const lookup: AutoLookup = { skill: (id) => SKILLS.get(id), item: (id) => ITEMS.get(id) };

const settings = (p: Partial<BotSettings> = {}): BotSettings => ({
  huntRadius: 10,
  targetMonsterIds: [],
  skillOrder: [],
  useHpPotionBelow: 0.4,
  useMpPotionBelow: 0.3,
  keepGrades: ["blue"],
  returnWhenBagFull: true,
  ...p,
});
const mon = (id: string, x: number, z: number, defId = "wild_boar", dead = false): AutoMonster => ({
  id,
  defId,
  x,
  z,
  dead,
});
const view = (p: Partial<AutoView> = {}, self: Partial<AutoView["self"]> = {}): AutoView => ({
  now: 10_000,
  serverNow: 1_000_000,
  self: { x: 0, z: 0, hp: 100, maxHp: 100, mp: 50, maxMp: 50, level: 10, dead: false, targetId: "", ...self },
  monsters: [],
  known: [...SKILLS.keys()].map((skillId) => ({ skillId, usable: true })),
  cooldowns: {},
  bag: { items: [], free: 10 },
  attackRange: 2.5,
  spawn: { x: 50, z: -20 },
  ...p,
});

// ───────────── auto play decisions ─────────────

describe("auto play decisions", () => {
  it("picks the nearest living target monster within huntRadius of the anchor", () => {
    const anchor = { x: 0, z: 0 };
    const self = { x: 6, z: 0 };
    const list = [
      mon("far", 30, 0), // outside the radius
      mon("a", -5, 0), // inside, 11 from self
      mon("b", 8, 4), // inside the radius (8.9 from anchor), 4.5 from self
      mon("dead", 6, 1, "wild_boar", true),
      mon("wolf", 6, 2, "grey_wolf"), // nearest, but filtered out below
    ];
    expect(pickTarget(settings(), anchor, self, list, null)?.id).toBe("wolf");
    const boars = settings({ targetMonsterIds: ["wild_boar"] });
    expect(pickTarget(boars, anchor, self, list, null)?.id).toBe("b");
    // The radius is measured from the anchor, not from where the character has wandered.
    expect(pickTarget(settings({ huntRadius: 5 }), anchor, { x: 29, z: 0 }, list, null)?.id).toBe("a");
    // A still-valid current target is kept even when another one is nearer.
    expect(pickTarget(boars, anchor, self, list, "a")?.id).toBe("a");
    expect(pickTarget(boars, anchor, self, list, "far")?.id).toBe("b");
    expect(pickTarget(settings({ targetMonsterIds: ["bandit_scout"] }), anchor, self, list, null)).toBeNull();
  });

  it("casts skills in skillOrder when off cooldown (server clock), affordable and in reach", () => {
    const target = mon("m", 2, 0);
    const s = settings({ skillOrder: ["passive", "strike", "lunge", "spin"] });
    const st = { castSentAt: {} as Record<string, number> };
    expect(pickSkill(s, st, view(), target, lookup)).toEqual({ skillId: "strike", targetId: "m" });
    // strike on cooldown until after serverNow → next in order.
    const cd = view({ cooldowns: { strike: 1_000_500 } });
    expect(pickSkill(s, st, cd, target, lookup)?.skillId).toBe("lunge");
    // A cooldown that ended (server time) is ready again, whatever the client clock says.
    expect(pickSkill(s, st, view({ cooldowns: { strike: 999_999 } }), target, lookup)?.skillId).toBe(
      "strike",
    );
    // Not enough MP for strike (10) or lunge (4): spin costs nothing.
    expect(pickSkill(s, st, view({}, { mp: 3 }), target, lookup)?.skillId).toBe("spin");
    // Out of weapon reach (2.5) but inside lunge's 8 m range.
    const far = mon("m", 6, 0);
    expect(pickSkill(s, st, view(), far, lookup)).toEqual({ skillId: "lunge", targetId: "m" });
    // Just sent: wait for the server's cooldown before trying again.
    expect(pickSkill(s, { castSentAt: { strike: 9_000 } }, view(), target, lookup)?.skillId).toBe("lunge");
    expect(
      pickSkill(s, { castSentAt: { strike: 10_000 - CAST_PENDING_MS } }, view(), target, lookup)?.skillId,
    ).toBe("strike");
    // Unknown / unusable skills are skipped.
    const known = view({ known: [{ skillId: "strike", usable: false }] });
    expect(pickSkill(s, st, known, target, lookup)).toBeNull();
    // A self heal waits until HP has dropped.
    const heal = settings({ skillOrder: ["heal"] });
    expect(pickSkill(heal, st, view(), target, lookup)).toBeNull();
    expect(pickSkill(heal, st, view({}, { hp: 50 }), target, lookup)).toEqual({ skillId: "heal" });
  });

  it("drinks the strongest allowed HP/MP potion below the thresholds", () => {
    const bag = {
      free: 5,
      items: [
        { id: "u1", itemDefId: "hp_s", qty: 3, location: "bag" },
        { id: "u2", itemDefId: "hp_m", qty: 1, location: "bag" },
        { id: "u3", itemDefId: "hp_l", qty: 1, location: "bag" }, // level 30: not allowed at 10
        { id: "u4", itemDefId: "mp_s", qty: 1, location: "bag" },
        { id: "u5", itemDefId: "hp_m", qty: 1, location: "equip" },
      ],
    };
    const v = view({ bag });
    expect(pickPotion("hp", 0.4, 0.5, v, {}, lookup)).toBeNull(); // above the threshold
    expect(pickPotion("hp", 0.4, 0.39, v, {}, lookup)?.id).toBe("u2");
    expect(pickPotion("hp", 0, 0.01, v, {}, lookup)).toBeNull(); // 0 = off
    expect(pickPotion("mp", 0.3, 0.1, v, {}, lookup)?.id).toBe("u4");
    // Drunk 2 s ago (10 s cooldown): fall back to the next potion type that is ready.
    expect(pickPotion("hp", 0.4, 0.2, v, { hp_m: 8_000 }, lookup)?.id).toBe("u1");
    expect(pickPotion("hp", 0.4, 0.2, v, { hp_m: 8_000, hp_s: 8_000 }, lookup)).toBeNull();
    expect(pickPotion("hp", 0.4, 0.2, view({ bag: null }), {}, lookup)).toBeNull();

    const st = newAutoState({ x: 0, z: 0 });
    const acts = decideAuto(settings(), st, view({ bag }, { hp: 20, mp: 5 }), lookup);
    expect(acts).toEqual([
      { type: "useItem", itemId: "u2" },
      { type: "useItem", itemId: "u4" },
    ]);
    expect(st.potionUsedAt).toEqual({ hp_m: 10_000, mp_s: 10_000 });
  });

  it("walks back to the zone spawn and stops when the bag is full", () => {
    const monsters = [mon("m", 2, 0)];
    const full = view({ monsters, bag: { items: [], free: 0 } });
    const st = newAutoState({ x: 0, z: 0 });
    expect(decideAuto(settings(), st, full, lookup)).toEqual([
      { type: "moveTo", x: 50, z: -20 },
      { type: "botStop", reason: "bag_full" },
    ]);
    expect(st.done).toBe(true);
    expect(decideAuto(settings(), st, full, lookup)).toEqual([]); // nothing more until a new start
    // Without returnWhenBagFull the guard keeps hunting (drops go to the overflow box).
    const keep = newAutoState({ x: 0, z: 0 });
    expect(decideAuto(settings({ returnWhenBagFull: false }), keep, full, lookup)).toEqual([
      { type: "attack", targetId: "m" },
    ]);
  });

  it("attacks once per target, re-sends rarely, and returns to the anchor when idle", () => {
    const st = newAutoState({ x: 0, z: 0 });
    const s = settings({ skillOrder: ["strike"] });
    const v1 = view({ monsters: [mon("m", 2, 0)] });
    expect(decideAuto(s, st, v1, lookup)).toEqual([
      { type: "useSkill", skillId: "strike", targetId: "m" },
      { type: "attack", targetId: "m" },
    ]);
    // Server has not confirmed the target yet; no duplicate attack within the resend window.
    expect(decideAuto(s, st, { ...v1, now: 10_200 }, lookup)).toEqual([]);
    expect(decideAuto(s, st, { ...v1, now: 10_000 + ATTACK_RESEND_MS }, lookup)).toContainEqual({
      type: "attack",
      targetId: "m",
    });
    // Once the server reports the target, no more attack intents.
    const engaged = view(
      { now: 20_000, monsters: [mon("m", 2, 0)], cooldowns: { strike: 2e6 } },
      { targetId: "m" },
    );
    expect(decideAuto(s, st, engaged, lookup)).toEqual([]);
    // Nothing left: walk back to the anchor (throttled), and nothing at all while dead.
    const idle = view({ now: 30_000, monsters: [mon("m", 2, 0, "wild_boar", true)] }, { x: 9, z: 0 });
    expect(decideAuto(s, st, idle, lookup)).toEqual([{ type: "moveTo", x: 0, z: 0 }]);
    expect(decideAuto(s, st, { ...idle, now: 30_500 }, lookup)).toEqual([]);
    expect(
      decideAuto(
        s,
        newAutoState({ x: 0, z: 0 }),
        view({ monsters: [mon("m", 2, 0)] }, { dead: true }),
        lookup,
      ),
    ).toEqual([]);
  });
});

// ───────────── pure UI helpers ─────────────

const botMsg = (p: Partial<BotMsg> = {}): BotMsg => ({
  settings: null,
  active: false,
  storedSeconds: 14_400,
  asOf: 5_000_000,
  maxStoredSeconds: 43_200,
  purchasesToday: 0,
  maxPurchasesPerDay: 2,
  purchaseSeconds: 3600,
  purchasePriceSilver: 500,
  gainMultiplier: 0.8,
  ...p,
});

describe("bot ui helpers", () => {
  it("counts edict time down from the server's storedSeconds/asOf only while active", () => {
    const b = botMsg({ storedSeconds: 3600, asOf: 1_000_000 });
    expect(botSecondsLeft(b, 1_000_000 + 10_000)).toBe(3600); // inactive: no drain
    const on = { ...b, active: true };
    expect(botSecondsLeft(on, 1_000_000)).toBe(3600);
    expect(botSecondsLeft(on, 1_000_400)).toBe(3600); // partial second still shows the full one
    expect(botSecondsLeft(on, 1_010_000)).toBe(3590);
    expect(botSecondsLeft(on, 999_000)).toBe(3600); // server time before asOf never adds time
    expect(botSecondsLeft(on, 1_000_000 + 7_200_000)).toBe(0);
    expect([0, 59, 3600, 3661, 43_200].map(formatClock)).toEqual([
      "0:00:00",
      "0:00:59",
      "1:00:00",
      "1:01:01",
      "12:00:00",
    ]);
    expect(durationParts(43_200)).toEqual({ key: "time.hm", vars: { h: 12, m: 0 } });
    expect(durationParts(150)).toEqual({ key: "time.m", vars: { m: 2 } });
  });

  it("blocks buying at the daily limit, the cap or without silver", () => {
    expect(buyBlock(botMsg(), 3600, 1000)).toBeNull();
    expect(buyBlock(botMsg({ purchasesToday: 2 }), 3600, 1000)).toBe("limit");
    expect(buyBlock(botMsg(), 43_200, 1000)).toBe("full");
    expect(buyBlock(botMsg(), 43_200 - 1000, 1000)).toBe("full"); // a block would pass the cap
    expect(buyBlock(botMsg(), 3600, 100)).toBe("silver");
    expect(buyBlock(botMsg(), 3600, null)).toBeNull(); // silver unknown: the server decides
  });

  it("produces settings that pass the BotSettings schema", () => {
    const skills: SkillsMsg = {
      known: [
        { skillId: "recruit_basic_slash", level: 1, enlightened: false, usable: true },
        { skillId: "recruit_guard", level: 1, enlightened: false, usable: true },
      ],
      hotbar: ["recruit_guard", null],
      cooldowns: {},
      trialSkill: null,
    };
    const d = defaultBotSettings(skills);
    expect(d.skillOrder).toEqual(["recruit_guard", "recruit_basic_slash"]);
    expect(BotSettings.safeParse(d).success).toBe(true);
    const messy = normalizeBotSettings({
      huntRadius: 99.7,
      targetMonsterIds: ["wild_boar", "wild_boar", ""],
      skillOrder: Array.from({ length: 12 }, (_, i) => `s${i}`),
      useHpPotionBelow: 1.5,
      useMpPotionBelow: -1,
      keepGrades: ["gold", "blue", "gold"],
      returnWhenBagFull: true,
    });
    expect(messy).toMatchObject({
      huntRadius: gameData().bot.huntRadius.max,
      targetMonsterIds: ["wild_boar"],
      useHpPotionBelow: 0.9,
      useMpPotionBelow: 0,
      keepGrades: ["blue", "gold"],
    });
    expect(messy.skillOrder).toHaveLength(gameData().bot.maxSkills);
    expect(BotSettings.safeParse(messy).success).toBe(true);
    expect(moveEntry(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moveEntry(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(zoneMonsterChoices("changan_outskirts").map((m) => m.id)).toContain("wild_boar");
    expect(zoneMonsterChoices("nowhere")).toEqual([]);
  });

  it("toasts why the server stopped the bot", () => {
    expect(botToasts(null, botMsg({ active: true }))).toEqual([]);
    expect(botToasts(botMsg(), botMsg({ active: true }))[0]?.key).toBe("bot.started");
    expect(botToasts(botMsg({ active: true }), botMsg({ stoppedReason: "tokens" }))[0]?.key).toBe(
      "bot.stopped.tokens",
    );
    expect(botToasts(botMsg({ active: true }), botMsg())[0]?.key).toBe("bot.stoppedPlain");
    for (const r of ["tokens", "zone", "dead"]) {
      expect(th).toHaveProperty(`bot.stopped.${r}`);
      expect(en).toHaveProperty(`bot.stopped.${r}`);
    }
    for (const code of PHASE4_ERRORS) {
      expect(gameErrorKey(code)).toBe(`gerr.${code}`);
      expect(th).toHaveProperty(`gerr.${code}`);
      expect(en).toHaveProperty(`gerr.${code}`);
    }
  });

  it("summarises a camp reward from the server's numbers", () => {
    const msg: CampMsg = {
      pending: {
        logoutAt: 1,
        computedAt: 2,
        elapsedSeconds: 43_200,
        capped: true,
        capHours: 12,
        exp: 12_345.6,
        qi: 800,
        silver: 96,
        items: [{ itemId: "promotion_token_wood", qty: 2 }],
      },
      campTier: 1,
      nextUpgradeCost: 8000,
    };
    const s = campSummary(msg, "en")!;
    expect(s).toMatchObject({
      elapsed: { key: "time.hm", vars: { h: 12, m: 0 } },
      capped: true,
      exp: "12,345",
      qi: "800",
      silver: "96",
      tier: 2,
      maxTier: gameData().camp.tierMultipliers.length,
      multiplier: "1.2",
      nextUpgradeCost: "8,000",
    });
    expect(s.items[0]).toMatchObject({
      name: gameData().itemById.get("promotion_token_wood")!.name.en,
      qty: 2,
    });
    expect(campSummary({ ...msg, pending: null }, "en")).toBeNull();
  });
});

// ───────────── windows (jsdom) ─────────────

describe("phase 4 windows (jsdom)", () => {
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
    return { room, sent, emit };
  }
  const me = (): MeMsg => ({
    id: "p1",
    level: 10,
    exp: 0,
    expToNext: 100,
    qi: 0,
    hp: 100,
    maxHp: 100,
    mp: 50,
    maxMp: 50,
    stats: {},
    dead: false,
    respawnAt: 0,
  });
  const inv = (silver: number): InventoryMsg => ({
    silver,
    bagSize: 40,
    items: [],
    dropFilter: { convertGrades: [] },
  });
  const key = (k: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  const q = <T extends Element = HTMLButtonElement>(root: ParentNode, sel: string) => {
    const el = root.querySelector<T & Element>(sel);
    if (!el) throw new Error(`missing ${sel}`);
    return el as T;
  };
  const button = (root: ParentNode, text: string) => {
    const b = [...root.querySelectorAll("button")].find((x) => x.textContent?.includes(text));
    if (!b) throw new Error(`missing button ${text}`);
    return b;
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

  it("settings form sends setBotSettings that passes BotSettings, then starts and stops", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room, { zoneId: "changan_outskirts" });
    emit("me", me());
    emit("inventory", inv(2000));
    emit("skills", {
      known: [
        { skillId: "recruit_basic_slash", level: 1, enlightened: false, usable: true },
        { skillId: "recruit_guard", level: 1, enlightened: false, usable: true },
      ],
      hotbar: ["recruit_basic_slash"],
      cooldowns: {},
      trialSkill: null,
    });
    emit("bot", botMsg());
    key("b");
    const win = q<HTMLElement>(root, ".gui-bot");
    expect(win.hidden).toBe(false);
    expect(win.textContent).toContain("4:00:00");
    expect(win.textContent).toContain("Bought today: 0/2");

    const radius = q<HTMLInputElement>(win, '[data-key="bot:radius"]');
    radius.value = "22";
    radius.dispatchEvent(new Event("input"));
    q<HTMLInputElement>(win, '[data-key="bot:mon:wild_boar"]').click();
    q<HTMLInputElement>(win, '[data-key="bot:keep:white"]').click();
    q(win, '[data-key="bot:down:recruit_basic_slash"]').click();
    const hp = q<HTMLInputElement>(win, '[data-key="bot:useHpPotionBelow"]');
    hp.value = "250"; // clamped to 90 %
    hp.dispatchEvent(new Event("change"));
    expect(win.textContent).toContain("Not saved yet");
    q(win, '[data-key="bot:save"]').click();

    const saved = sent.find(([type]) => type === "setBotSettings")?.[1] as { settings: unknown };
    const parsed = BotSettings.safeParse(saved.settings);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({
      huntRadius: 22,
      targetMonsterIds: ["wild_boar"],
      skillOrder: ["recruit_guard", "recruit_basic_slash"],
      useHpPotionBelow: 0.9,
      keepGrades: ["white", "blue", "purple", "gold"],
      returnWhenBagFull: true,
    });

    emit("bot", botMsg({ settings: parsed.data! }));
    q(win, '[data-key="bot:start"]').click();
    expect(sent.at(-1)).toEqual(["botStart", {}]);
    q(win, '[data-key="bot:buy"]').click();
    expect(sent.at(-1)).toEqual(["buyBotTime", {}]);
    emit("bot", botMsg({ settings: parsed.data!, active: true }));
    q(win, '[data-key="bot:stop"]').click();
    expect(sent.at(-1)).toEqual(["botStop", {}]);
    ui.dispose();
  });

  it("HUD indicator counts down from server values regardless of the client clock", () => {
    vi.useFakeTimers();
    // The client clock is a day ahead of the server: the countdown must not care.
    vi.setSystemTime(5_000_000 + 86_400_000);
    const { room, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("bot", botMsg({ storedSeconds: 3600, asOf: 5_000_000 }));
    const ind = q<HTMLElement>(root, ".gui-bot-ind");
    expect(ind.hidden).toBe(true);
    emit("bot", botMsg({ storedSeconds: 3600, asOf: 5_000_000, active: true }));
    expect(ind.hidden).toBe(false);
    expect(ind.textContent).toContain("1:00:00");
    expect(ind.textContent).toContain("EXP/qi 80%");
    vi.advanceTimersByTime(5000);
    expect(ind.textContent).toContain("0:59:55");
    // The server stops it (tokens ran out): indicator hides and a toast says why.
    emit("bot", botMsg({ storedSeconds: 0, asOf: 5_005_000, stoppedReason: "tokens" }));
    expect(ind.hidden).toBe(true);
    expect(q<HTMLElement>(root, ".gui-toasts").textContent).toContain(en["bot.stopped.tokens"]);
    ui.dispose();
  });

  it("camp modal shows the pending reward, claims, upgrades and closes on pending null", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    const pending: CampMsg = {
      pending: {
        logoutAt: 1,
        computedAt: 2,
        elapsedSeconds: 43_200,
        capped: true,
        capHours: 12,
        exp: 5000,
        qi: 240,
        silver: 48,
        items: [{ itemId: "promotion_token_wood", qty: 1 }],
      },
      campTier: 0,
      nextUpgradeCost: 2000,
    };
    emit("camp", pending);
    const modal = q<HTMLElement>(root, ".gui-camp");
    expect(modal.hidden).toBe(false);
    const text = modal.textContent ?? "";
    expect(text).toContain("Training in Camp");
    expect(text).toContain("12h 0m");
    expect(text).toContain("(capped at 12 h)");
    expect(text).toContain("5,000");
    expect(text).toContain(gameData().itemById.get("promotion_token_wood")!.name.en);
    expect(text).toContain("Camp tier 1/5");

    const upgrade = button(modal, "Upgrade camp · 2,000 silver");
    upgrade.click();
    expect(sent.some(([type]) => type === "upgradeCamp")).toBe(false); // needs a second click
    upgrade.click();
    expect(sent.at(-1)).toEqual(["upgradeCamp", {}]);

    const claim = q(modal, ".gui-camp-claim");
    claim.click();
    expect(sent.at(-1)).toEqual(["claimCamp", {}]);
    expect(q(modal, ".gui-camp-claim").disabled).toBe(true);
    // A server error lets the player try again.
    emit("error", { code: "nothing_to_claim" });
    expect(q(modal, ".gui-camp-claim").disabled).toBe(false);

    emit("camp", { pending: null, campTier: 1, nextUpgradeCost: 8000 });
    expect(modal.hidden).toBe(true);
    expect(q<HTMLElement>(root, ".gui-toasts").textContent).toContain(en["camp.claimed"]);
    ui.dispose();
  });

  it("camp modal can be put off and reopened from the guard window", () => {
    const { room, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("bot", botMsg());
    emit("camp", {
      pending: {
        logoutAt: 1,
        computedAt: 2,
        elapsedSeconds: 600,
        capped: false,
        capHours: 12,
        exp: 10,
        qi: 1,
        silver: 0,
        items: [],
      },
      campTier: 4,
      nextUpgradeCost: null,
    } satisfies CampMsg);
    const modal = q<HTMLElement>(root, ".gui-camp");
    expect(modal.textContent).toContain("10m");
    expect(modal.textContent).not.toContain("capped");
    expect(modal.textContent).toContain("Camp at the highest tier");
    button(modal, "Later").click();
    expect(modal.hidden).toBe(true);
    key("b");
    button(q<HTMLElement>(root, ".gui-bot"), "View pending camp reward").click();
    expect(modal.hidden).toBe(false);
    ui.dispose();
  });
});
