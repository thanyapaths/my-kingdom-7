import { afterEach, beforeEach, describe, expect, it } from "vitest";
import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import { gameData, type CourtEventMsg, type CourtMsg, type ExamMsg } from "@mk7/shared";
import { setLocale } from "../src/i18n.ts";
import { displayName } from "../src/game/entities.ts";
import {
  courtToasts,
  examSecondsLeft,
  nextPromotion,
  nextRewardTier,
  PHASE6_COURT_ERRORS,
  rankLabel,
  rankName,
} from "../src/ui/game/court.ts";
import { mountGameUiOn, type UiRoom } from "../src/ui/game/index.ts";
import { gameErrorKey } from "../src/ui/game/logic.ts";

const cfg = gameData().court;

const courtMsg = (over: Partial<CourtMsg> = {}): CourtMsg => ({
  asOf: Date.UTC(2026, 11, 16, 5),
  day: "2026-12-16",
  week: "2026-W51",
  season: { id: "s1", number: 1, emperorId: "han_wudi", start: "", end: "" },
  line: "military",
  rankMilitary: 9,
  rankCivil: 0,
  rank: 9,
  meritMilitary: 0,
  meritCivil: 0,
  favor: 1000,
  favorUnlocked: true,
  status: "loyal",
  exilePath: null,
  redemptionKills: 0,
  bestExamGrade: null,
  titles: [],
  rewardsClaimed: [],
  edict: { id: "edict_boars", count: 3, done: false },
  tributesToday: 0,
  audienceToday: false,
  killMeritToday: 0,
  eunuch: null,
  memorials: { filedThisWeek: false, mine: [], againstMe: [], votable: [] },
  trophies: [],
  buff: {},
  ...over,
});

const examMsg = (over: Partial<ExamMsg> = {}): ExamMsg => ({
  asOf: 0,
  periodId: "2026-W51",
  opensAt: 0,
  closesAt: 0,
  open: true,
  levelReq: 10,
  status: "active",
  total: 10,
  score: 0,
  answered: [],
  question: {
    index: 0,
    total: 10,
    text: { th: "คำถาม", en: "Which dynasty built the Grand Canal's first full route?" },
    choices: [
      { th: "ก", en: "Qin" },
      { th: "ข", en: "Han" },
      { th: "ค", en: "Sui" },
      { th: "ง", en: "Tang" },
    ],
    deadline: 20_000,
  },
  grade: null,
  title: null,
  bestGrade: null,
  ...over,
});

describe("court helpers (GAME_SPEC 7)", () => {
  it("names ranks by line from ranks.json", () => {
    expect(rankName("military", 9, "th")).toBe(cfg.ranks.ranks.find((r) => r.rank === 9)!.names.military.th);
    expect(rankName("civil", 1, "en")).toBe(cfg.ranks.ranks.find((r) => r.rank === 1)!.names.civil.en);
    setLocale("en");
    expect(rankLabel({ rankMilitary: 0, rankCivil: 7 }, "en")).toContain("Civil rank 7");
    expect(rankName(null, 0, "en")).toBe(en["court.noRank"]);
    setLocale("th");
  });

  it("shows what a promotion still needs (the server checks again)", () => {
    expect(nextPromotion(courtMsg(), 30)).toMatchObject({ toRank: 8, blocker: "not_enough_merit" });
    expect(nextPromotion(courtMsg({ meritMilitary: 100 }), 14)?.blocker).toBe("level_too_low");
    expect(nextPromotion(courtMsg({ meritMilitary: 100 }), 30)?.blocker).toBeNull();
    expect(
      nextPromotion(courtMsg({ line: "civil", rankMilitary: 0, rankCivil: 9, meritCivil: 999 }), 30)?.blocker,
    ).toBe("exam_grade_too_low");
    expect(nextPromotion(courtMsg({ rank: 3, rankMilitary: 3 }), 120)?.blocker).toBe("rank_by_ranking");
    expect(nextPromotion(courtMsg({ line: null, rank: 0, rankMilitary: 0 }), 30)).toBeNull();
  });

  it("next favour tier, exam countdown on the server clock", () => {
    expect(nextRewardTier(1000)?.id).toBe("title_favored");
    expect(nextRewardTier(10_000)).toBeNull();
    expect(examSecondsLeft(examMsg(), 5_000)).toBe(15);
    expect(examSecondsLeft(examMsg(), 25_000)).toBe(0);
    expect(examSecondsLeft(examMsg({ question: null }), 0)).toBeNull();
  });

  it("every court error code and toast has th and en text", () => {
    for (const code of PHASE6_COURT_ERRORS) {
      expect(gameErrorKey(code)).toBe(`gerr.${code}`);
      expect(th).toHaveProperty(`gerr.${code}`);
      expect(en).toHaveProperty(`gerr.${code}`);
    }
    const events: CourtEventMsg[] = [
      { kind: "favor", delta: 30, favor: 0, reason: "edict" },
      { kind: "favor", delta: -25, favor: 0, reason: "edict_missed" },
      { kind: "rank", line: "civil", from: 9, to: 8, reason: "promotion" },
      { kind: "unlocked", favor: 1000 },
      { kind: "exiled", favor: 400 },
      { kind: "redeemed", favor: 1000 },
      { kind: "rebel" },
      { kind: "reward", rewardId: "marriage" },
      { kind: "eunuch", text: { th: "ก", en: "a" }, favor: -10 },
      { kind: "examGraded", score: 9, grade: "jinshi" },
      { kind: "examGraded", score: 2, grade: null },
      { kind: "examTitle", title: "zhuangyuan" },
      { kind: "memorialFiled", targetName: "X" },
      { kind: "memorialResolved", id: "m", success: true, role: "accuser" },
      { kind: "memorialResolved", id: "m", success: false, role: "accuser" },
      { kind: "memorialResolved", id: "m", success: true, role: "target" },
      { kind: "memorialResolved", id: "m", success: false, role: "target" },
      { kind: "audience", line: { th: "ก", en: "a" }, favor: 30 },
    ];
    for (const ev of events)
      for (const spec of courtToasts(ev, "en")) {
        expect(th).toHaveProperty(spec.key);
        expect(en).toHaveProperty(spec.key);
      }
    for (const k of ["qobj.edict", "menu.court", "school.lineLabel"]) expect(th).toHaveProperty(k);
  });

  it("the client bundle never includes the exam bank (answers stay on the server)", () => {
    // The source scan lives in packages/shared/test/court.test.ts; here: nothing in the client data has answers.
    expect(JSON.stringify(gameData())).not.toMatch(/"answer"/);
  });

  it("the court envoy has a name and look", () => {
    const npc = cfg.court.npcs[0]!;
    setLocale("en");
    expect(displayName("npc", npc.id, "x")).toBe(npc.name.en);
    setLocale("th");
  });
});

describe("court window (jsdom)", () => {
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
  const key = (k: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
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
    document.body.replaceChildren();
    setLocale("th");
  });

  it("O opens the court; actions need the envoy; the envoy sends intents with its id", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("court", courtMsg({ edict: { id: "edict_boars", count: 10, done: false } }));
    key("o");
    const win = root.querySelector<HTMLElement>(".gui-court")!;
    expect(win.hidden).toBe(false);
    expect(sent).toContainEqual(["court", {}]);
    expect(win.textContent).toContain("Emperor Wu of Han");
    expect(button(win, "Report the edict").disabled).toBe(true); // opened from the menu
    win.querySelector<HTMLButtonElement>(".gui-close")!.click();
    emit("courtNpc", { npcId: "court_envoy" });
    expect(ui.npcOpen).toBe("court_envoy");
    button(win, "Report the edict").click();
    expect(sent).toContainEqual(["edictComplete", { npcId: "court_envoy" }]);
    button(win, "Favour").click();
    button(win, "Offer").click();
    expect(sent).toContainEqual(["tribute", { npcId: "court_envoy", tributeId: "tribute_small" }]);
    ui.dispose();
  });

  it("the exam tab shows the question and sends the chosen index; memorials need two clicks", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("court", courtMsg({ line: "military", rank: 3, rankMilitary: 3 }));
    emit("exam", examMsg());
    emit("courtNpc", { npcId: "court_envoy" });
    const win = root.querySelector<HTMLElement>(".gui-court")!;
    button(win, "Imperial exam").click();
    expect(win.textContent).toContain("Grand Canal");
    button(win, "C. Sui").click();
    expect(sent).toContainEqual(["examAnswer", { index: 0, choice: 2 }]);

    button(win, "Memorials").click();
    const input = win.querySelector<HTMLInputElement>("input[data-key='memorial:target']")!;
    input.value = "Villain";
    input.dispatchEvent(new Event("input"));
    const file = button(win, "File memorial");
    file.click();
    expect(sent.some(([t]) => t === "fileMemorial")).toBe(false);
    file.click();
    expect(sent).toContainEqual(["fileMemorial", { targetName: "Villain", charge: "corruption" }]);
    emit("courtEvent", { kind: "memorialFiled", targetName: "Villain" });
    expect(root.textContent).toContain("Memorial against Villain filed");
    ui.dispose();
  });

  it("the school chooser sends the chosen rank line", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("npc", { npcId: "master_confucian", options: [{ kind: "joinSchool", schoolId: "confucian" }] });
    root.querySelector<HTMLButtonElement>(".gui-npc [data-key='join:confucian']")!.click();
    const chooser = root.querySelector<HTMLElement>(".gui-schools")!;
    button(chooser, "Civil").click();
    const join = [...chooser.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.dataset.key === "join:confucian",
    )!;
    join.click();
    join.click();
    expect(sent).toContainEqual(["joinSchool", { schoolId: "confucian", line: "civil" }]);
    ui.dispose();
  });
});
