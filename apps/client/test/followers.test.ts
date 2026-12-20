import { afterEach, beforeEach, describe, expect, it } from "vitest";
import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import { gameData, type FollowersMsg, type GeneralView, type MercenaryView } from "@mk7/shared";
import { setLocale } from "../src/i18n.ts";
import { displayName, followerLook, lookFor } from "../src/game/entities.ts";
import {
  bannerRates,
  followerToasts,
  lineChangeOptions,
  mercName,
  mergeCandidates,
  PHASE5_FOLLOWER_ERRORS,
  promotionOptions,
  soulsForNextStar,
} from "../src/ui/game/followers.ts";
import { mountGameUiOn, type UiRoom } from "../src/ui/game/index.ts";
import { gameErrorKey, type InventoryMsg } from "../src/ui/game/logic.ts";

const f = gameData().followers;

const merc = (over: Partial<MercenaryView> = {}): MercenaryView => ({
  id: "m1",
  seed: 21,
  classId: "recruit",
  tier: 1,
  level: 10,
  exp: 0,
  expToNext: 0,
  quality: 2,
  traits: ["brave"],
  originRegionId: "yongzhou",
  morale: 80,
  unpaidDays: 0,
  dailyWage: 50,
  primary: { str: 5, agi: 5, int: 5, vit: 5, spi: 5, hp: 10 },
  combat: { maxHp: 300, atk: 40, def: 10 },
  tonic: false,
  injuredUntil: null,
  deployed: false,
  ...over,
});
const general = (over: Partial<GeneralView> = {}): GeneralView => ({
  id: "g1",
  generalDefId: "guan_yu",
  level: 1,
  exp: 0,
  expToNext: 80,
  stars: 1,
  loyalty: 70,
  rankMet: true,
  combat: { maxHp: 900, atk: 90, def: 30 },
  injuredUntil: null,
  deployed: false,
  ...over,
});
const roster = (over: Partial<FollowersMsg> = {}): FollowersMsg => ({
  mercenaries: [merc()],
  generals: [general(), general({ id: "g2", level: 5 })],
  barracks: { used: 1, capacity: 10, max: 40, nextExpandCost: 5000 },
  generalRoster: { used: 2, capacity: 10, max: 60 },
  autoMerge: true,
  slots: { openWorld: 2, dungeon: 1, maxGenerals: 1, inInstance: false },
  summonPoints: 12,
  jade: 300,
  boundJade: 0,
  pity: { standard: { sinceSR: 3, sinceSSR: 10, sinceUR: 10 } },
  mode: "defend",
  bonds: [],
  asOf: 1_000_000,
  ...over,
});

describe("follower helpers", () => {
  it("every follower error code has a translation in both languages", () => {
    for (const code of PHASE5_FOLLOWER_ERRORS) {
      expect(gameErrorKey(code)).toBe(`gerr.${code}`);
      expect(th).toHaveProperty(`gerr.${code}`);
      expect(en).toHaveProperty(`gerr.${code}`);
    }
  });

  it("names mercenaries from their seed in the current language", () => {
    expect(mercName(21, "en")).toBe("Li Shan");
    expect(mercName(21, "th")).toBe("หลี่ซาน");
  });

  it("lists promotion choices with what blocks them", () => {
    const bag = new Map<string, number>();
    const opts = promotionOptions(merc(), (id) => bag.get(id) ?? 0, 10_000);
    expect(opts.map((o) => o.classId).sort()).toEqual(
      f.merc.classes
        .filter((c) => c.tier === 2)
        .map((c) => c.id)
        .sort(),
    );
    expect(opts.every((o) => o.blocked === "token")).toBe(true);
    bag.set("promotion_token_wood", 1);
    expect(promotionOptions(merc(), (id) => bag.get(id) ?? 0, 10_000)[0]!.blocked).toBeNull();
    expect(promotionOptions(merc({ level: 9 }), (id) => bag.get(id) ?? 0, 10_000)[0]!.blocked).toBe("level");
    expect(promotionOptions(merc(), (id) => bag.get(id) ?? 0, 0)[0]!.blocked).toBe("silver");
    const t3 = promotionOptions(merc({ classId: "shield_swordsman", tier: 3, level: 45 }), () => 99, 1e9);
    expect(t3).toMatchObject([
      { classId: "iron_shield_guard", materialItemId: "material_sword_steel", materialQty: 5 },
    ]);
    expect(
      promotionOptions(merc({ classId: "stone_shield_host", tier: 5, level: 100 }), () => 99, 1e9),
    ).toEqual([]);
    expect(lineChangeOptions(merc())).toEqual([]);
    expect(lineChangeOptions(merc({ classId: "swordsman", tier: 2 }))).toContain("archer");
  });

  it("offers only same-general, same-star, idle copies for merging, and the souls for the next star", () => {
    const list = [
      general(),
      general({ id: "g2" }),
      general({ id: "g3", stars: 2 }),
      general({ id: "g4", generalDefId: "zhang_fei" }),
      general({ id: "g5", deployed: true }),
    ];
    expect(mergeCandidates(list, list[0]!).map((g) => g.id)).toEqual(["g2"]);
    expect(soulsForNextStar(general({ stars: 3 }))).toEqual({ itemId: "soul_ssr", qty: 4 });
    expect(soulsForNextStar(general({ stars: 6 }))).toBeNull();
  });

  it("publishes base and with-guarantee rates that add up to 100%", () => {
    const r = bannerRates(f.gacha.banners[0]!);
    const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
    expect(sum(r.base)).toBeCloseTo(1, 9);
    expect(sum(r.effective)).toBeCloseTo(1, 9);
    expect(r.effective.UR).toBeGreaterThan(r.base.UR);
    expect(r.generals.reduce((s, g) => s + g.rate, 0)).toBeCloseTo(1, 9);
  });

  it("turns follower events into toasts", () => {
    expect(followerToasts({ kind: "deserted", names: [21] }, "en")[0]).toMatchObject({
      key: "fol.toast.deserted",
      vars: { names: "Li Shan" },
    });
    expect(followerToasts({ kind: "wages", paid: 0, unpaid: 2 }, "en")[0]!.key).toBe("fol.toast.unpaid");
  });

  it("renders followers as knights with their tint, weapon and localised names", () => {
    setLocale("en");
    const g = f.generalById.get("guan_yu")!;
    expect(followerLook("gen:guan_yu")).toMatchObject({
      model: "characters/knight.glb",
      tint: g.tint,
      weapon: g.weaponModel,
    });
    expect(lookFor("follower", "merc:archer").weapon).toBe(f.classById.get("archer")!.weaponModel);
    expect(displayName("follower", "gen:guan_yu", "Guan Yu")).toBe(g.name.en);
    expect(displayName("follower", "merc:archer", "21")).toBe("Li Shan");
    expect(displayName("npc", "recruit_officer", "x")).toBe("Recruiting Officer");
    setLocale("th");
  });
});

describe("follower windows (jsdom)", () => {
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
  const inv = (items: { itemDefId: string; qty: number }[] = []): InventoryMsg => ({
    silver: 10_000,
    bagSize: 40,
    items: items.map((i, n) => ({
      id: `i${n}`,
      itemDefId: i.itemDefId,
      qty: i.qty,
      grade: "white",
      enhance: 0,
      location: "bag",
      slot: n,
      equipSlot: null,
      expiresAt: null,
    })),
    dropFilter: { convertGrades: [] },
  });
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

  it("the barracks (F) lists followers, deploys, commands and merges with two confirmations", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("followers", roster());
    key("f");
    const win = root.querySelector<HTMLElement>(".gui-barracks")!;
    expect(win.hidden).toBe(false);
    expect(sent).toContainEqual(["followers", {}]);
    expect(win.textContent).toContain("Li Shan");
    button(win, "Deploy").click();
    expect(sent).toContainEqual(["deployFollower", { kind: "mercenary", id: "m1" }]);
    button(win, "Attack").click();
    expect(sent).toContainEqual(["followerCommand", { mode: "attack" }]);
    button(win, "Generals").click();
    expect(win.textContent).toContain(f.generalById.get("guan_yu")!.name.en);
    button(win, "Merge").click();
    const use = [...win.querySelectorAll<HTMLButtonElement>(".gui-fol-merge button")][0]!;
    use.click(); // arms
    expect(sent.some(([t]) => t === "mergeGenerals")).toBe(false);
    use.click();
    expect(sent).toContainEqual(["mergeGenerals", { targetId: "g1", materialId: "g2", confirm: true }]);
    ui.dispose();
  });

  it("generals have their own roster and an unwanted one is released with two clicks", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("followers", roster({ generals: [general(), general({ id: "g2", deployed: true })] }));
    key("f");
    const win = root.querySelector<HTMLElement>(".gui-barracks")!;
    expect(win.textContent).toContain("Barracks 1/10");
    expect(win.textContent).toContain("General roster 2/10");
    button(win, "Generals").click();
    // Only the general that is not deployed can be released.
    const release = [...win.querySelectorAll<HTMLButtonElement>("button")].filter((b) =>
      b.textContent?.includes("Release"),
    );
    expect(release).toHaveLength(1);
    release[0]!.click(); // arms
    expect(sent.some(([t]) => t === "releaseGeneral")).toBe(false);
    release[0]!.click();
    expect(sent).toContainEqual(["releaseGeneral", { generalId: "g1", confirm: true }]);
    ui.dispose();
  });

  it("a general's portrait opens their profile, and the summon hall lists every general in the codex", () => {
    const { room, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("followers", roster({ generals: [general()] }));
    key("f");
    const win = root.querySelector<HTMLElement>(".gui-barracks")!;
    button(win, "Generals").click();
    win.querySelector<HTMLButtonElement>(".gui-gen-thumb")!.click();
    const profile = root.querySelector<HTMLElement>(".gui-gen-profile")!;
    expect(profile.hidden).toBe(false);
    const lore = f.loreById.get(general().generalDefId)!;
    expect(profile.textContent).not.toMatch(/\p{Script=Han}/u);
    expect(profile.textContent).toContain(lore.history.en[0]);
    expect(profile.querySelector<HTMLAnchorElement>(`a[href="${lore.wiki.en}"]`)).not.toBeNull();

    const summon = root.querySelector<HTMLElement>(".gui-summon")!;
    key("g");
    button(summon, "Codex").click();
    expect(summon.querySelectorAll(".gui-gen-tile")).toHaveLength(f.generals.length);
    // Every general has the game's drawn portrait.
    expect(summon.querySelectorAll(".gui-gen-tile img.gui-gen-portrait.game")).toHaveLength(
      f.generals.length,
    );
    summon.querySelector<HTMLButtonElement>('[data-key="codex:diao_chan"]')!.click();
    expect(profile.textContent).toContain("Literary character");
    expect(profile.querySelector<HTMLImageElement>(".gui-gen-figure.game img")!.getAttribute("src")).toBe(
      `assets/${f.loreById.get("diao_chan")!.art ?? "portraits/game/diao_chan.svg"}`,
    );
    expect(profile.textContent).not.toMatch(/\p{Script=Han}/u);
    ui.dispose();
  });

  it("the recruiter opens the camp and hires; the drill master promotes", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("followers", roster());
    emit("inventory", inv([{ itemDefId: "promotion_token_wood", qty: 1 }]));
    emit("followerNpc", { npcId: "recruit_officer", role: "recruiter" });
    expect(sent).toContainEqual(["recruitOpen", { npcId: "recruit_officer" }]);
    expect(ui.npcOpen).toBe("recruit_officer");
    emit("recruitCamp", {
      npcId: "recruit_officer",
      applicants: [
        {
          slot: 0,
          seed: 21,
          quality: 3,
          traits: ["brave"],
          originRegionId: "jizhou",
          hireCost: 3000,
          dailyWage: 120,
          primary: { str: 6, agi: 4, int: 3, vit: 5, spi: 2, hp: 12 },
        },
        null,
      ],
      refreshesAt: 1_000_000 + 3_600_000,
      refreshCost: 200,
    });
    const camp = root.querySelector<HTMLElement>(".gui-recruit")!;
    expect(camp.textContent).toContain("Li Shan");
    expect(camp.textContent).toContain("Jizhou");
    button(camp, "Hire").click();
    expect(sent).toContainEqual(["hireMercenary", { npcId: "recruit_officer", slot: 0 }]);
    ui.closeNpc();
    expect(camp.hidden).toBe(true);

    emit("followerNpc", { npcId: "merc_drill_master", role: "drill_master" });
    const drill = root.querySelector<HTMLElement>(".gui-drill")!;
    expect(drill.hidden).toBe(false);
    const promote = button(drill, `Promote to ${f.classById.get("swordsman")!.name.en}`);
    promote.click();
    promote.click();
    expect(sent).toContainEqual([
      "promoteMercenary",
      { npcId: "merc_drill_master", mercenaryId: "m1", classId: "swordsman" },
    ]);
    ui.dispose();
  });

  it("the summon hall (G) shows the pity counter and the published rates, and summons on confirm", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    emit("followers", roster());
    key("g");
    const win = root.querySelector<HTMLElement>(".gui-summon")!;
    expect(win.textContent).toContain("SR or better within 7 pulls");
    expect(win.textContent).toContain("SSR or better within 90 pulls");
    expect(win.textContent).toContain("General roster 2/10");
    const ten = button(win, "×10 (1,350)");
    ten.click();
    ten.click();
    expect(sent).toContainEqual(["summonGenerals", { bannerId: "standard", count: 10, pay: "jade" }]);
    // Locked while the request is in flight: no second summon, a visible "summoning" line.
    expect(win.querySelector(".gui-busy")?.textContent).toContain("Summoning…");
    const locked = win.querySelector<HTMLButtonElement>('[data-key="summon:jade:10"]')!;
    expect(locked.disabled).toBe(true);
    // A server error unlocks it.
    emit("error", { code: "server_error" });
    expect(win.querySelector(".gui-busy")).toBeNull();
    expect(win.querySelector<HTMLButtonElement>('[data-key="summon:jade:10"]')!.disabled).toBe(false);
    const again = win.querySelector<HTMLButtonElement>('[data-key="summon:jade:1"]')!;
    again.click();
    again.click();
    expect(win.querySelector(".gui-busy")).not.toBeNull();
    button(win, "Rates").click();
    expect(win.textContent).toContain("80.00%");
    expect(win.textContent).toContain(f.generalById.get("bai_qi")!.name.en);
    emit("summonResult", {
      bannerId: "standard",
      results: [
        { generalId: "bai_qi", rarity: "UR", forced: null, isNew: true },
        { generalId: "guan_yu", rarity: "SR", forced: "sr", isNew: false },
      ],
      pointsGained: 1,
      paidWith: "jade",
      autoMerged: [{ generalId: "guan_yu", stars: 2 }],
    });
    win.querySelector<HTMLButtonElement>('[data-key="tab:summon"]')!.click();
    expect(win.textContent).toContain("Results");
    expect(win.textContent).toContain("UR " + f.generalById.get("bai_qi")!.name.en);
    expect(win.textContent).toContain("SR guarantee");
    expect(win.querySelector(".gui-busy")).toBeNull(); // the result unlocks the window
    expect(win.textContent).toContain(`Auto star-up: ${f.generalById.get("guan_yu")!.name.en} ★★`);
    const auto = win.querySelector<HTMLInputElement>('[data-key="autoMerge"]')!;
    expect(auto.checked).toBe(true);
    auto.click();
    expect(sent).toContainEqual(["setAutoMerge", { enabled: false }]);
    ui.dispose();
  });
});
