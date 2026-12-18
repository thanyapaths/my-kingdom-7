import { beforeEach, describe, expect, it } from "vitest";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { applyCraftExp, enhanceSilver, gameData, seededRng, type Rng } from "@mk7/shared";
import { GameStore, parseItemOptions } from "../src/store.ts";
import { EquipmentStore } from "../src/equipment.ts";

const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const jian = data.itemById.get("iron_jian")!;

/** An RNG that returns the given values first, then a seeded stream. */
function scripted(values: number[], seed = 1): Rng {
  const rest = seededRng(seed);
  let i = 0;
  return () => (i < values.length ? values[i++]! : rest());
}

let characterId: string;
beforeEach(async () => {
  await resetDb(prisma);
  const account = await prisma.account.create({
    data: { email: "smith@example.com", passwordHash: "x", termsAcceptedAt: new Date() },
  });
  const c = await prisma.character.create({
    data: {
      accountId: account.id,
      serverId: "s1",
      name: "Smith",
      stats: data.config.character.startingStats,
      level: 20,
      zoneId: "test_plain",
      x: 0,
      z: 0,
    },
  });
  characterId = c.id;
});

async function give(items: Record<string, number>, silver = 0) {
  await store.tx(characterId, async (tx) => {
    if (silver) await store.addSilver(tx, characterId, silver, "test_setup");
    for (const [id, qty] of Object.entries(items))
      await store.addItem(tx, characterId, id, qty, "test_setup");
  });
}
const bagQty = async (itemDefId: string) =>
  (await prisma.itemInstance.findMany({ where: { ownerId: characterId, itemDefId } })).reduce(
    (s, i) => s + i.qty,
    0,
  );
const silver = async () => Number((await prisma.wallet.findUnique({ where: { characterId } }))?.silver ?? 0n);
const item = (id: string) => prisma.itemInstance.findUniqueOrThrow({ where: { id } });
async function newJian(enhance = 0) {
  await give({ iron_jian: 1 });
  const it = await prisma.itemInstance.findFirstOrThrow({
    where: { ownerId: characterId, itemDefId: "iron_jian" },
  });
  if (enhance) await prisma.itemInstance.update({ where: { id: it.id }, data: { enhance } });
  return it.id;
}

describe("enhancement transactions (GAME_SPEC 6.1)", () => {
  it("spends stones and silver, rolls on the server and writes item ledger + audit rows", async () => {
    const eq = new EquipmentStore(store, data, () => 0); // always succeeds
    const id = await newJian();
    await give({ enhance_stone_low: 5 }, 10_000);
    const r = await eq.enhance(characterId, id, { protect: false, fortune: false, rate: 1 });
    expect(r.ok && r.value.result).toMatchObject({ success: true, from: 0, to: 1, failStack: 0 });
    expect((await item(id)).enhance).toBe(1);
    expect(await bagQty("enhance_stone_low")).toBe(4);
    expect(await silver()).toBe(10_000 - enhanceSilver(data.enhance, jian, 0));
    const ledger = await prisma.itemLedger.findMany({ where: { characterId, itemInstanceId: id } });
    expect(ledger.map((l) => l.reason)).toContain("enhance_success");
    const audit = await prisma.auditLog.findMany({ where: { action: "enhance" } });
    expect(audit).toHaveLength(1);
    expect(await prisma.currencyLedger.count({ where: { characterId, reason: "enhance" } })).toBe(1);
  });

  it("failures add to the fail stack; from +5 a failure loses a level unless a protection talisman is used", async () => {
    const eq = new EquipmentStore(store, data, () => 0.9999);
    const id = await newJian(6);
    await give({ enhance_stone_low: 20, talisman_protection: 1, talisman_fortune: 1 }, 100_000);
    let r = await eq.enhance(characterId, id, { protect: true, fortune: true, rate: 1 });
    expect(r.ok && r.value.result).toMatchObject({
      success: false,
      from: 6,
      to: 6,
      saved: true,
      failStack: 1,
    });
    expect(r.ok && r.value.result.chance).toBeCloseTo(0.45 + 0.1);
    expect(await bagQty("talisman_protection")).toBe(0);
    expect(await bagQty("talisman_fortune")).toBe(0);
    r = await eq.enhance(characterId, id, { protect: false, fortune: false, rate: 1 });
    expect(r.ok && r.value.result).toMatchObject({ from: 6, to: 5, failStack: 2 });
    expect(r.ok && r.value.result.chance).toBeCloseTo(0.45 + 0.03);
    const it = await item(id);
    expect([it.enhance, it.enhanceFailStack]).toEqual([5, 2]);
    // Asking for a talisman you do not have is refused and rolls everything back.
    const before = { stones: await bagQty("enhance_stone_low"), silver: await silver() };
    expect(await eq.enhance(characterId, id, { protect: true, fortune: false, rate: 1 })).toEqual({
      ok: false,
      reason: "no_talisman",
    });
    expect(await bagQty("enhance_stone_low")).toBe(before.stones);
    expect(await silver()).toBe(before.silver);
  });

  it("refuses without stones or silver (nothing spent), at +10, and for items that are not yours", async () => {
    const eq = new EquipmentStore(store, data, () => 0);
    const id = await newJian();
    expect(await eq.enhance(characterId, id, { protect: false, fortune: false, rate: 1 })).toEqual({
      ok: false,
      reason: "no_enhance_stone",
    });
    await give({ enhance_stone_low: 1 });
    expect(await eq.enhance(characterId, id, { protect: false, fortune: false, rate: 1 })).toEqual({
      ok: false,
      reason: "not_enough_silver",
    });
    expect(await bagQty("enhance_stone_low")).toBe(1);
    const maxed = await newJian(10);
    expect((await eq.enhance(characterId, maxed, { protect: false, fortune: false, rate: 1 })).ok).toBe(
      false,
    );
    expect(
      (await eq.enhance(characterId, crypto.randomUUID(), { protect: false, fortune: false, rate: 1 })).ok,
    ).toBe(false);
  });

  it("items are not duplicated when enhancement is spammed (concurrent requests, two server processes)", async () => {
    const id = await newJian();
    const attempts = 12;
    await give({ enhance_stone_low: attempts }, 1_000_000);
    const silverBefore = await silver();
    const itemsBefore = await prisma.itemInstance.count({ where: { ownerId: characterId } });
    // Two GameStores = two processes: their in-memory queues are separate, only the row lock serialises them.
    const other = new GameStore(prisma, data);
    const a = new EquipmentStore(store, data, seededRng(1));
    const b = new EquipmentStore(other, data, seededRng(2));
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        (i % 2 ? a : b).enhance(characterId, id, { protect: false, fortune: false, rate: 1 }),
      ),
    );
    const done = results.filter((r) => r.ok);
    // Stones are spent per attempt (more on higher steps): attempts stop when the next step cannot be paid.
    const used = done.reduce((n, r) => n + (r.ok ? data.enhance.steps[r.value.result.from]!.stones : 0), 0);
    const left = await bagQty("enhance_stone_low");
    expect(used + left).toBe(attempts);
    const final = await item(id);
    expect(left).toBeLessThan(data.enhance.steps[final.enhance]!.stones);
    expect(done.length).toBeGreaterThan(3);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "no_enhance_stone")).toBe(true);
    // Exactly one copy of the item, never more; every attempt chained on the previous one.
    expect(await prisma.itemInstance.count({ where: { ownerId: characterId, itemDefId: "iron_jian" } })).toBe(
      1,
    );
    expect(await prisma.itemInstance.count({ where: { ownerId: characterId } })).toBe(
      itemsBefore - (left ? 0 : 1),
    );
    const ledgerRows = await prisma.itemLedger.findMany({
      where: { characterId, itemInstanceId: id, reason: { in: ["enhance_success", "enhance_fail"] } },
      orderBy: { createdAt: "asc" },
    });
    expect(ledgerRows).toHaveLength(done.length);
    expect(ledgerRows.at(-1)!.refId!.endsWith(`>+${final.enhance}`)).toBe(true);
    // Each attempt started where the previous one ended (no attempt read a stale level).
    const chain = ledgerRows.map(
      (l) => l.refId!.split(">").map((x) => Number(x.slice(1))) as [number, number],
    );
    for (let i = 1; i < chain.length; i++) expect(chain[i]![0]).toBe(chain[i - 1]![1]);
    // Silver spent = the sum of each attempt's cost; ledger balances chain exactly.
    const spent = done.reduce(
      (s, r) => s + (r.ok ? enhanceSilver(data.enhance, jian, r.value.result.from) : 0),
      0,
    );
    expect(await silver()).toBe(silverBefore - spent);
    const silverRows = await prisma.currencyLedger.findMany({
      where: { characterId, currency: "silver" },
      orderBy: { createdAt: "asc" },
    });
    for (let i = 1; i < silverRows.length; i++)
      expect(silverRows[i]!.balanceAfter).toBe(silverRows[i - 1]!.balanceAfter + silverRows[i]!.delta);
    // Item ledger per definition adds up to what is held.
    const sums = await prisma.itemLedger.groupBy({
      by: ["itemDefId"],
      where: { characterId },
      _sum: { delta: true },
    });
    for (const s of sums) expect(s._sum.delta, s.itemDefId).toBe(await bagQty(s.itemDefId));
  });
});

describe("professions, recipes and crafting (GAME_SPEC 6.3)", () => {
  it("two professions at most; NPC recipes cost silver, scroll recipes consume the scroll", async () => {
    const eq = new EquipmentStore(store, data, seededRng(4));
    expect((await eq.learnRecipe(characterId, "iron_jian")).ok).toBe(false); // no profession yet
    expect((await eq.learnProfession(characterId, "weaponsmith")).ok).toBe(true);
    expect(await eq.learnProfession(characterId, "weaponsmith")).toEqual({
      ok: false,
      reason: "profession_known",
    });
    expect((await eq.learnProfession(characterId, "jeweler")).ok).toBe(true);
    expect(await eq.learnProfession(characterId, "tailor")).toEqual({
      ok: false,
      reason: "profession_limit",
    });
    expect(await eq.learnRecipe(characterId, "iron_jian")).toEqual({
      ok: false,
      reason: "not_enough_silver",
    });
    await give({}, 1000);
    const r = await eq.learnRecipe(characterId, "iron_jian");
    expect(r.ok && r.value.recipes).toEqual(["iron_jian"]);
    expect(await silver()).toBe(1000 - data.recipeById.get("iron_jian")!.price!);
    expect(await eq.learnRecipe(characterId, "iron_jian")).toEqual({ ok: false, reason: "recipe_known" });
    expect(await eq.learnRecipe(characterId, "crescent_glaive")).toEqual({
      ok: false,
      reason: "no_recipe_scroll",
    });
    await give({ recipe_crescent_glaive: 1 });
    expect((await eq.learnRecipe(characterId, "crescent_glaive")).ok).toBe(true);
    expect(await bagQty("recipe_crescent_glaive")).toBe(0);
    const state = await eq.crafting(characterId);
    expect(state.professions.map((p) => p.craftType)).toEqual(["weaponsmith", "jeweler"]);
    expect(state.recipes).toEqual(["iron_jian", "crescent_glaive"]);
  });

  it("crafting consumes materials and silver, rolls grade + options, signs superior work and gains EXP", async () => {
    // First draw 0.95 → superior grade; the rest is seeded.
    const eq = new EquipmentStore(store, data, scripted([0.95]));
    await eq.learnProfession(characterId, "weaponsmith");
    await give({ iron_ore: 12, hardwood: 4, catalyst_crit: 1 }, 5000);
    await eq.learnRecipe(characterId, "iron_jian");
    const recipe = data.recipeById.get("iron_jian")!;
    const r = await eq.craft(characterId, "iron_jian", { rate: 1, catalystItemId: "catalyst_crit" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({ craftGrade: "superior", grade: "purple", signed: true });
    expect(r.value.options).toHaveLength(3);
    expect(r.value.options[0]!.id).toBe("crit");
    for (const l of r.value.options) expect(l.roll).toBeGreaterThanOrEqual(0.8);
    expect(r.value.profession.exp).toBe(recipe.exp);
    const it = await item(r.value.itemId);
    expect(it).toMatchObject({ craftedBy: "Smith", grade: "purple", location: "bag" });
    expect(parseItemOptions(it.options)).toMatchObject({ source: "craft", craftGrade: "superior" });
    expect(await bagQty("iron_ore")).toBe(6);
    expect(await bagQty("hardwood")).toBe(2);
    expect(await bagQty("catalyst_crit")).toBe(0);
    expect(await silver()).toBe(5000 - recipe.price! - recipe.silver);
    expect(await prisma.auditLog.count({ where: { action: "craft" } })).toBe(1);
    // Common grade: unsigned. Then materials run out and nothing is spent.
    const eq2 = new EquipmentStore(store, data, scripted([0.1]));
    const c2 = await eq2.craft(characterId, "iron_jian", { rate: 1 });
    expect(c2.ok && [c2.value.craftGrade, c2.value.signed, c2.value.options.length]).toEqual([
      "common",
      false,
      2,
    ]);
    const s = await silver();
    expect(await eq2.craft(characterId, "iron_jian", { rate: 1 })).toEqual({
      ok: false,
      reason: "not_enough_materials",
    });
    expect(await silver()).toBe(s);
  });

  it("refuses unknown recipes, low craft level, wrong catalysts and siege weapons outside the Mohist school", async () => {
    const eq = new EquipmentStore(store, data, seededRng(8));
    await eq.learnProfession(characterId, "weaponsmith");
    await give(
      {
        recipe_crescent_glaive: 1,
        fine_steel: 10,
        iron_ore: 50,
        hardwood: 50,
        wolf_fang: 10,
        catalyst_vit: 1,
      },
      10_000,
    );
    expect(await eq.craft(characterId, "iron_jian", { rate: 1 })).toEqual({
      ok: false,
      reason: "recipe_not_known",
    });
    await eq.learnRecipe(characterId, "crescent_glaive");
    expect(await eq.craft(characterId, "crescent_glaive", { rate: 1 })).toEqual({
      ok: false,
      reason: "craft_level_too_low",
    });
    await eq.learnRecipe(characterId, "iron_jian");
    expect(
      await eq.craft(characterId, "iron_jian", { rate: 1, catalystItemId: "catalyst_vit" }),
    ).toMatchObject({
      ok: true,
    });
    expect(await eq.craft(characterId, "iron_jian", { rate: 1, catalystItemId: "iron_ore" })).toEqual({
      ok: false,
      reason: "not_a_catalyst",
    });
    await eq.learnRecipe(characterId, "battering_ram_kit");
    await prisma.craftingSkill.update({
      where: { characterId_craftType: { characterId, craftType: "weaponsmith" } },
      data: { level: 10, exp: 0 },
    });
    expect(await eq.craft(characterId, "battering_ram_kit", { rate: 1 })).toEqual({
      ok: false,
      reason: "siege_school_only",
    });
    await prisma.character.update({ where: { id: characterId }, data: { school: "mohist", schoolTier: 1 } });
    const ram = await eq.craft(characterId, "battering_ram_kit", { rate: 1 });
    expect(ram.ok).toBe(true);
    expect(await bagQty("battering_ram_kit")).toBe(1);
    // Mohists: +10% craft EXP.
    const expected = applyCraftExp(
      data.crafting,
      10,
      0,
      Math.round(data.recipeById.get("battering_ram_kit")!.exp * 1.1),
    );
    expect(ram.ok && [ram.value.profession.level, ram.value.profession.exp]).toEqual([
      expected.level,
      expected.exp,
    ]);
  });
});

describe("refine and dismantle (GAME_SPEC 6.3)", () => {
  async function craftedJian(firstDraw: number) {
    const eq = new EquipmentStore(store, data, scripted([firstDraw]));
    await eq.learnProfession(characterId, "weaponsmith");
    await give({ iron_ore: 6, hardwood: 2 }, 10_000);
    await eq.learnRecipe(characterId, "iron_jian");
    const r = await eq.craft(characterId, "iron_jian", { rate: 1 });
    if (!r.ok) throw new Error(r.reason);
    return r.value.itemId;
  }

  it("refining re-rolls one unlocked line inside the craft range; locks cost option seals", async () => {
    const id = await craftedJian(0.7); // fine: 3 lines
    const before = parseItemOptions((await item(id)).options)!;
    const eq = new EquipmentStore(store, data, seededRng(11));
    expect(await eq.refine(characterId, id, [])).toEqual({ ok: false, reason: "no_refine_stone" });
    await give({ refine_stone: 3, option_lock: 2 });
    expect(await eq.refine(characterId, id, [0, 1, 2])).toEqual({ ok: false, reason: "all_locked" });
    expect(await eq.refine(characterId, id, [0, 0])).toEqual({ ok: false, reason: "bad_locks" });
    const r = await eq.refine(characterId, id, [0, 2]);
    expect(r.ok && r.value.line).toBe(1);
    const after = parseItemOptions((await item(id)).options)!;
    expect(after.lines[0]).toEqual(before.lines[0]);
    expect(after.lines[2]).toEqual(before.lines[2]);
    expect(after.lines[1]!.id).toBe(before.lines[1]!.id);
    expect(after.lines[1]!.roll).toBeGreaterThanOrEqual(0.6);
    expect(await bagQty("refine_stone")).toBe(2);
    expect(await bagQty("option_lock")).toBe(0);
    // No seals left: locking is refused and the stone is kept.
    expect(await eq.refine(characterId, id, [0])).toEqual({ ok: false, reason: "no_option_seal" });
    expect(await bagQty("refine_stone")).toBe(2);
  });

  it("dismantling removes the item and gives materials plus one fragment per option line", async () => {
    const id = await craftedJian(0.1); // common: 2 lines, green
    const eq = new EquipmentStore(store, data, seededRng(12));
    const r = await eq.dismantle(characterId, id);
    expect(r.ok).toBe(true);
    expect(await prisma.itemInstance.findUnique({ where: { id } })).toBeNull();
    expect(await bagQty("option_fragment")).toBe(2);
    expect(await bagQty("iron_ore")).toBeGreaterThanOrEqual(2);
    expect(await eq.dismantle(characterId, id)).toEqual({ ok: false, reason: "not_in_bag" });
    await give({ hp_potion_small: 1 });
    const potion = await prisma.itemInstance.findFirstOrThrow({
      where: { ownerId: characterId, itemDefId: "hp_potion_small" },
    });
    expect(await eq.dismantle(characterId, potion.id)).toEqual({ ok: false, reason: "not_equipment" });
  });
});

describe("equipment drops (GAME_SPEC 6.2)", () => {
  it("dropped equipment rolls option lines from its source; materials do not", async () => {
    const local = new GameStore(prisma, data);
    local.optionRng = scripted([0.99]); // boss: 3 lines
    await local.grantLoot(
      characterId,
      {
        silver: 0,
        items: [
          { itemId: "iron_jian", qty: 1 },
          { itemId: "iron_ore", qty: 2 },
        ],
      },
      "ref",
      "monster_drop",
      undefined,
      "boss",
    );
    const jianRow = await prisma.itemInstance.findFirstOrThrow({
      where: { ownerId: characterId, itemDefId: "iron_jian" },
    });
    const opts = parseItemOptions(jianRow.options)!;
    expect(opts.source).toBe("boss");
    expect(opts.lines).toHaveLength(3);
    for (const l of opts.lines) expect(l.roll).toBeLessThanOrEqual(0.9);
    const ore = await prisma.itemInstance.findFirstOrThrow({
      where: { ownerId: characterId, itemDefId: "iron_ore" },
    });
    expect(ore.options).toBeNull();
    const inv = await local.inventory(characterId);
    expect(inv.items.find((i) => i.id === jianRow.id)?.options?.lines).toHaveLength(3);
  });

  it("equipped gear adds enhanced main stats and option bonuses", async () => {
    const id = await newJian(10);
    await prisma.itemInstance.update({
      where: { id },
      data: { options: { source: "monster", lines: [{ id: "str", value: 5, roll: 0.6 }] } },
    });
    expect((await store.equip(characterId, id, 20)).ok).toBe(true);
    const [eq] = await store.equipped(characterId);
    expect(eq!.gear.stats.atk).toBe(Math.round(22 * 1.65));
    expect(eq!.gear.flat.str).toBe(5);
    expect(eq!.enhance).toBe(10); // +10: the weapon glows (World sets weapon.glow → Entity.weaponGlow)
  });
});
