import { beforeEach, describe, expect, it } from "vitest";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData, rollEnlightenment, seededRng, SCRIPTURE_PREFIX, type QuestDef } from "@mk7/shared";
import { GameStore } from "../src/store.ts";
import { BUYBACK_KEEP, ProgressStore, skillStates, type QiWallet } from "../src/progress.ts";
import { AfkStore } from "../src/afk.ts";
import {
  applyQuestEvent,
  canAccept,
  newQuestState,
  type QuestEvent,
  type QuestState,
} from "../src/quests.ts";

const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const progress = new ProgressStore(prisma, store, data);
const afk = new AfkStore(store, data);
let characterId: string;

/** In-memory qi as the World keeps it. */
function wallet(qi: number): QiWallet & { qi: number } {
  const w = {
    qi,
    reserve: (n: number) => (w.qi >= n ? (w.qi -= n) : null),
    refund: (n: number) => {
      w.qi += n;
    },
  };
  return w;
}

async function makeCharacter(name = "Prog") {
  const account = await prisma.account.create({
    data: { email: `${name}@example.com`, passwordHash: "x", termsAcceptedAt: new Date() },
  });
  const c = await prisma.character.create({
    data: {
      accountId: account.id,
      serverId: "s1",
      name,
      stats: data.config.character.startingStats,
      zoneId: "changan_outskirts",
      x: 0,
      z: 46,
    },
  });
  return c.id;
}

const quest = (id: string) => data.quests.find((q) => q.id === id)!;

async function completeQuest(id: string, cid = characterId) {
  await prisma.questProgress.upsert({
    where: { characterId_questId: { characterId: cid, questId: id } },
    create: { characterId: cid, questId: id, status: "completed", progress: {} },
    update: { status: "completed" },
  });
}

async function bagItem(itemDefId: string) {
  return prisma.itemInstance.findFirst({ where: { ownerId: characterId, itemDefId, location: "bag" } });
}

async function silver() {
  return Number((await prisma.wallet.findUnique({ where: { characterId } }))?.silver ?? 0n);
}

beforeEach(async () => {
  await resetDb(prisma);
  characterId = await makeCharacter();
});

describe("studying scriptures (GAME_SPEC 4.4)", () => {
  it("consumes the scripture, pays qi atomically, learns level 1 and rolls enlightenment", async () => {
    await store.grant(
      characterId,
      { items: [{ itemId: `${SCRIPTURE_PREFIX}recruit_whirlwind`, qty: 2 }] },
      "test",
    );
    const item = (await bagItem(`${SCRIPTURE_PREFIX}recruit_whirlwind`))!;
    const cost = data.skillById.get("recruit_whirlwind")!.qiCostByLevel[0]!;
    const w = wallet(cost + 7);
    // rng 0.01 < 5% + SPI bonus → enlightened.
    const r = await progress.study(characterId, item.id, { level: 4, spi: 5, qi: w, rng: () => 0.01 });
    expect(r).toEqual({ ok: true, value: { skillId: "recruit_whirlwind", enlightened: true } });
    expect(w.qi).toBe(7);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
    expect(c.qi).toBe(7n);
    expect((await bagItem(item.itemDefId))!.qty).toBe(1);
    expect(await prisma.itemLedger.count({ where: { characterId, reason: "study" } })).toBe(1);
    const skill = await prisma.skill.findUniqueOrThrow({
      where: { characterId_skillDefId: { characterId, skillDefId: "recruit_whirlwind" } },
    });
    expect(skill).toMatchObject({ level: 1, enlightened: true });
    // Already known: refused, nothing spent.
    w.qi = 1000;
    expect(await progress.study(characterId, item.id, { level: 4, spi: 5, qi: w, rng: () => 0.01 })).toEqual({
      ok: false,
      reason: "already_known",
    });
    expect(w.qi).toBe(1000);
    expect((await bagItem(item.itemDefId))!.qty).toBe(1);
  });

  it("enlightenment follows the seeded roll; not enough qi leaves the scripture in the bag", async () => {
    const other = await makeCharacter("Other");
    for (const cid of [characterId, other])
      await store.grant(cid, { items: [{ itemId: `${SCRIPTURE_PREFIX}recruit_whirlwind`, qty: 1 }] }, "test");
    const cfg = data.config.progress;
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const expected = seeds.map((seed) => rollEnlightenment(80, cfg, seededRng(seed)));
    const results: boolean[] = [];
    for (const seed of seeds) {
      await prisma.skill.deleteMany({ where: { characterId: other } });
      await store.grant(
        other,
        { items: [{ itemId: `${SCRIPTURE_PREFIX}recruit_whirlwind`, qty: 1 }] },
        "test",
      );
      const it = await prisma.itemInstance.findFirstOrThrow({ where: { ownerId: other, location: "bag" } });
      const r = await progress.study(other, it.id, {
        level: 4,
        spi: 80,
        qi: wallet(1000),
        rng: seededRng(seed),
      });
      if (!r.ok) throw new Error(r.reason);
      results.push(r.value.enlightened);
    }
    expect(results).toEqual(expected);

    const item = (await bagItem(`${SCRIPTURE_PREFIX}recruit_whirlwind`))!;
    const poor = wallet(10);
    expect(
      await progress.study(characterId, item.id, { level: 4, spi: 5, qi: poor, rng: Math.random }),
    ).toEqual({
      ok: false,
      reason: "not_enough_qi",
    });
    expect(poor.qi).toBe(10);
    expect((await bagItem(item.itemDefId))!.qty).toBe(1);
  });

  it("path scriptures need the level and that path as main or sub", async () => {
    await store.grant(
      characterId,
      { items: [{ itemId: `${SCRIPTURE_PREFIX}naga_wave_palm`, qty: 1 }] },
      "test",
    );
    const item = (await bagItem(`${SCRIPTURE_PREFIX}naga_wave_palm`))!;
    const ctx = (level: number) => ({ level, spi: 5, qi: wallet(10_000), rng: () => 0.99 });
    expect(await progress.study(characterId, item.id, ctx(19))).toMatchObject({ reason: "level_too_low" });
    expect(await progress.study(characterId, item.id, ctx(20))).toMatchObject({ reason: "wrong_path" });
    expect((await progress.choosePath(characterId, "main", "naga", 20)).ok).toBe(true);
    expect(await progress.study(characterId, item.id, ctx(20))).toMatchObject({ ok: true });
  });

  it("a save queued before a spend cannot bring the spent qi back", async () => {
    await store.grant(
      characterId,
      { items: [{ itemId: `${SCRIPTURE_PREFIX}recruit_whirlwind`, qty: 1 }] },
      "test",
    );
    const item = (await bagItem(`${SCRIPTURE_PREFIX}recruit_whirlwind`))!;
    const w = wallet(1000);
    const save = { x: 0, z: 46, facing: 0, zoneId: "changan_outskirts", level: 4, exp: 0, hp: 100, mp: 50 };
    // The periodic save captured qi = 1000 just before the spend; the spend runs after it on the same queue.
    await Promise.all([
      store.saveCharacter(characterId, { ...save, qi: w.qi }),
      progress.study(characterId, item.id, { level: 4, spi: 5, qi: w, rng: () => 0.99 }),
    ]);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
    expect(c.qi).toBe(950n);
    expect(w.qi).toBe(950);
  });
});

describe("skill levels and meridians", () => {
  it("upgrades cost qiCostByLevel[level]; level 10 also needs a complete scripture set", async () => {
    await progress.loadProgress(characterId); // grants the recruit skills
    const def = data.skillById.get("recruit_basic_slash")!;
    const w = wallet(def.qiCostByLevel[1]!);
    expect(await progress.upgradeSkill(characterId, def.id, { school: null, qi: w })).toEqual({
      ok: true,
      value: { skillId: def.id, level: 2 },
    });
    expect(w.qi).toBe(0);
    expect(await progress.upgradeSkill(characterId, def.id, { school: null, qi: w })).toMatchObject({
      reason: "not_enough_qi",
    });
    await prisma.skill.update({
      where: { characterId_skillDefId: { characterId, skillDefId: def.id } },
      data: { level: 9 },
    });
    w.qi = 10_000;
    expect(await progress.upgradeSkill(characterId, def.id, { school: null, qi: w })).toMatchObject({
      reason: "needs_scripture_set",
    });
    expect(w.qi).toBe(10_000);
    await store.grant(characterId, { items: [{ itemId: "complete_scripture_set", qty: 1 }] }, "test");
    expect(await progress.upgradeSkill(characterId, def.id, { school: null, qi: w })).toMatchObject({
      value: { level: 10 },
    });
    expect(w.qi).toBe(10_000 - def.qiCostByLevel[9]!);
    expect(await bagItem("complete_scripture_set")).toBeNull();
    expect(await progress.upgradeSkill(characterId, def.id, { school: null, qi: w })).toMatchObject({
      reason: "max_level",
    });
    expect(
      await progress.upgradeSkill(characterId, "assassin_shadow_stab", { school: null, qi: w }),
    ).toMatchObject({
      reason: "unknown_skill",
    });
  });

  it("opens meridian points with qi, gated by level, five per meridian", async () => {
    const w = wallet(100_000);
    expect(await progress.openMeridian(characterId, "large_intestine", { level: 4, qi: w })).toMatchObject({
      reason: "level_too_low",
    });
    for (let i = 1; i <= 5; i++)
      expect(await progress.openMeridian(characterId, "lung", { level: 1, qi: w })).toMatchObject({
        value: { points: i },
      });
    expect(w.qi).toBe(100_000 - (100 + 250 + 500 + 900 + 1500));
    expect(await progress.openMeridian(characterId, "lung", { level: 1, qi: w })).toMatchObject({
      reason: "meridian_full",
    });
    expect(await progress.openMeridian(characterId, "nope", { level: 99, qi: w })).toMatchObject({
      reason: "unknown_meridian",
    });
    const snap = await progress.loadProgress(characterId);
    expect(snap.meridians).toEqual({ lung: 5 });
  });
});

describe("stat points (GAME_SPEC 4.2)", () => {
  it("allocates up to (level − 1) × 5 and resets with the free reset first, then a scroll", async () => {
    const add = (str: number, vit = 0) => ({ str, agi: 0, int: 0, vit, spi: 0 });
    expect(await progress.allocateStats(characterId, add(6, 4), 3)).toEqual({
      ok: true,
      value: { str: 11, agi: 5, int: 5, vit: 9, spi: 5 },
    });
    expect(await progress.allocateStats(characterId, add(1), 3)).toMatchObject({
      reason: "not_enough_points",
    });
    expect(await progress.allocateStats(characterId, add(0), 3)).toMatchObject({
      reason: "nothing_to_allocate",
    });
    expect(await progress.resetStats(characterId)).toMatchObject({ reason: "no_reset_scroll" });
    await prisma.character.update({ where: { id: characterId }, data: { freeStatResets: 1 } });
    await store.grant(characterId, { items: [{ itemId: "stat_reset_scroll", qty: 1 }] }, "test");
    expect(await progress.resetStats(characterId)).toMatchObject({ value: { usedScroll: false } });
    expect(await progress.resetStats(characterId)).toMatchObject({ reason: "nothing_to_reset" });
    await progress.allocateStats(characterId, add(10), 3);
    expect(await progress.resetStats(characterId)).toMatchObject({
      value: { usedScroll: true, stats: data.config.character.startingStats },
    });
    expect(await bagItem("stat_reset_scroll")).toBeNull();
    expect(await prisma.itemLedger.count({ where: { characterId, reason: "stat_reset" } })).toBe(1);
  });
});

describe("tutorial chain tut_01 → tut_10 (GAME_SPEC 4.3.1)", () => {
  it("each lesson unlocks the next, rewards are granted once and ledgered", async () => {
    const quests = new Map<string, QuestState>();
    let me = { level: 1, exp: 0 };
    const ctx = () => ({ level: me.level, school: null, schoolTier: 0, quests });
    let silverExpected = 0;

    async function run(id: string, events: QuestEvent[], extra?: () => Promise<void>) {
      const def: QuestDef = quest(id);
      if (me.level < def.levelReq) me = { level: def.levelReq, exp: 0 };
      expect(canAccept(data, def, ctx())).toBe(true);
      const state = newQuestState(def);
      expect((await progress.acceptQuest(characterId, def, state)).ok).toBe(true);
      quests.set(id, state);
      expect(await progress.turnInQuest(characterId, def, me)).toMatchObject({ reason: "quest_incomplete" });
      for (const ev of events)
        for (const q of applyQuestEvent(data, quests, ev)) await progress.saveQuestProgress(characterId, q);
      await extra?.();
      const r = await progress.turnInQuest(characterId, def, me);
      if (!r.ok) throw new Error(`${id}: ${r.reason}`);
      state.status = "completed";
      silverExpected += def.rewards.silver ?? 0;
      const c = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
      me = { level: c.level, exp: Number(c.exp) };
      expect(await progress.turnInQuest(characterId, def, me)).toMatchObject({ reason: "quest_not_active" });
    }

    // The next lesson is not available before the previous one is done.
    expect(canAccept(data, quest("tut_02"), ctx())).toBe(false);
    await run("tut_01", [{ type: "talk", npcId: "drill_instructor" }]);
    expect(await bagItem("wooden_sword")).not.toBeNull();
    await run(
      "tut_02",
      [1, 2, 3].map(() => ({ type: "kill", monsterId: "wild_boar" }) as const),
    );
    expect(await progress.buy(characterId, "camp_merchant", "hp_potion_small", 1)).toMatchObject({
      reason: "shop_locked",
    });
    await run("tut_03", [
      { type: "equip", slot: "weapon" },
      { type: "use_item", itemId: "hp_potion_small" },
    ]);
    // Lesson 3 opens the camp shop.
    expect((await progress.buy(characterId, "camp_merchant", "hp_potion_small", 1)).ok).toBe(true);
    silverExpected -= 10;
    // Lesson 4 hands out the scripture on accept.
    await run("tut_04", [{ type: "study" }], async () => {
      expect(await bagItem(`${SCRIPTURE_PREFIX}recruit_whirlwind`)).not.toBeNull();
    });
    // Lesson 5: saving bot settings completes the bot_setup objective (the room also applies it in memory).
    await run("tut_05", [], async () => {
      const settings = {
        huntRadius: 10,
        targetMonsterIds: ["wild_boar"],
        skillOrder: [],
        useHpPotionBelow: 0.3,
        useMpPotionBelow: 0.2,
        keepGrades: ["blue" as const],
        returnWhenBagFull: true,
      };
      for (const id of await afk.saveBotSettings(characterId, settings)) {
        const st = quests.get(id)!;
        st.counts = st.counts.map((_, i) => quest(id).objectives[i]!.count);
      }
    });
    expect((await prisma.character.findUniqueOrThrow({ where: { id: characterId } })).botTokensSeconds).toBe(
      7200,
    );
    await run(
      "tut_06",
      Array.from({ length: 5 }, () => ({ type: "kill", monsterId: "bandit_scout" }) as const),
    );
    await run(
      "tut_07",
      Array.from({ length: 3 }, () => ({ type: "kill", monsterId: "grey_wolf" }) as const),
    );
    // Phase 6: lesson 8 is the first daily imperial edict (reported to the court envoy).
    await run("tut_08", [{ type: "edict" }]);
    // Lesson 9: every master must be visited; talking to the same master twice counts once.
    const masters = data.schools.map((s) => s.masterNpcId);
    await run("tut_09", [
      ...masters.map((npcId) => ({ type: "talk", npcId }) as const),
      { type: "talk", npcId: masters[0]! },
    ]);
    expect(await progress.joinSchool(characterId, "taoist")).toMatchObject({ reason: "not_graduated" });
    await run("tut_10", [{ type: "kill", monsterId: "bandit_chief" }]);

    expect(await silver()).toBe(silverExpected);
    const rewards = data.quests
      .filter((q) => q.chain === "recruit")
      .reduce((n, q) => n + (q.rewards.silver ?? 0), 0);
    expect(silverExpected).toBe(rewards - 10);
    expect(
      await prisma.currencyLedger.count({
        where: { characterId, currency: "silver", reason: "quest_reward" },
      }),
    ).toBe(data.quests.filter((q) => q.chain === "recruit" && q.rewards.silver).length);
    // Bot time from lesson 5 is ledgered too (GAME_SPEC 3.2).
    expect(
      await prisma.currencyLedger.count({
        where: { characterId, currency: "bot_seconds", reason: "quest_reward" },
      }),
    ).toBe(data.quests.filter((q) => q.chain === "recruit" && q.rewards.botSeconds).length);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
    expect(c.level).toBeGreaterThanOrEqual(10);
    expect(await prisma.questProgress.count({ where: { characterId, status: "completed" } })).toBe(10);
    expect((await progress.joinSchool(characterId, "taoist")).ok).toBe(true);
  });

  it("talk_school_masters only counts distinct masters", () => {
    const quests = new Map([["tut_09", newQuestState(quest("tut_09"))]]);
    applyQuestEvent(data, quests, { type: "talk", npcId: "master_taoist" });
    applyQuestEvent(data, quests, { type: "talk", npcId: "master_taoist" });
    applyQuestEvent(data, quests, { type: "talk", npcId: "drill_instructor" });
    expect(quests.get("tut_09")!.counts).toEqual([1]);
  });
});

describe("NPC shop", () => {
  it("buying costs silver and selling pays sellPrice, both ledgered", async () => {
    await completeQuest("tut_03");
    expect(await progress.buy(characterId, "camp_merchant", "hp_potion_small", 3)).toMatchObject({
      reason: "not_enough_silver",
    });
    expect(await bagItem("hp_potion_small")).toBeNull();
    await store.grant(characterId, { silver: 100 }, "test");
    expect(await progress.buy(characterId, "camp_merchant", "hp_potion_small", 3)).toEqual({
      ok: true,
      value: { spent: 30 },
    });
    expect(await progress.buy(characterId, "camp_merchant", "bronze_jian", 1)).toMatchObject({
      reason: "not_sold_here",
    });
    const potions = (await bagItem("hp_potion_small"))!;
    expect(potions.qty).toBe(3);
    expect(await progress.sell(characterId, potions.id, 2)).toEqual({ ok: true, value: { earned: 4 } });
    expect(await silver()).toBe(100 - 30 + 4);
    const ledger = await prisma.currencyLedger.findMany({
      where: { characterId },
      orderBy: { createdAt: "asc" },
    });
    expect(ledger.map((l) => [l.reason, Number(l.delta), Number(l.balanceAfter)])).toEqual([
      ["test", 100, 100],
      ["shop_buy", -30, 70],
      ["shop_sell", 4, 74],
    ]);
    expect(
      (await prisma.itemLedger.findMany({ where: { characterId, itemDefId: "hp_potion_small" } })).map(
        (l) => [l.reason, l.delta],
      ),
    ).toEqual([
      ["shop_buy", 3],
      ["shop_sell", -2],
    ]);
    await store.grant(characterId, { items: [{ itemId: "school_resignation_letter", qty: 1 }] }, "test");
    const letter = (await bagItem("school_resignation_letter"))!;
    expect(await progress.sell(characterId, letter.id, 1)).toMatchObject({ reason: "not_sellable" });
  });

  it("sold items wait in the buy-back list and come back for what they sold for", async () => {
    await store.grant(characterId, { items: [{ itemId: "hp_potion_small", qty: 5 }] }, "test");
    const potions = (await bagItem("hp_potion_small"))!;
    expect(await progress.sell(characterId, potions.id, 2)).toEqual({ ok: true, value: { earned: 4 } });
    const back = (await prisma.itemInstance.findFirstOrThrow({
      where: { ownerId: characterId, location: "buyback" },
    }))!;
    expect(back).toMatchObject({ itemDefId: "hp_potion_small", qty: 2, slot: null });
    expect((await bagItem("hp_potion_small"))!.qty).toBe(3);
    // Spent the silver meanwhile: refused, nothing moves.
    await store.grant(characterId, { silver: -4 }, "test");
    expect(await progress.buyback(characterId, back.id)).toEqual({ ok: false, reason: "not_enough_silver" });
    await store.grant(characterId, { silver: 10 }, "test");
    expect(await progress.buyback(characterId, back.id)).toEqual({ ok: true, value: { spent: 4 } });
    expect(await silver()).toBe(6);
    // Plain stacks merge back into the bag stack.
    expect((await bagItem("hp_potion_small"))!.qty).toBe(5);
    expect(await prisma.itemInstance.count({ where: { ownerId: characterId, location: "buyback" } })).toBe(0);
    expect(await progress.buyback(characterId, back.id)).toEqual({ ok: false, reason: "not_in_buyback" });
    const ledger = await prisma.currencyLedger.findMany({
      where: { characterId },
      orderBy: { createdAt: "asc" },
    });
    expect(ledger.map((l) => l.reason)).toContain("shop_buyback");
  });

  it("equipment comes back with its grade, +N and options; another character cannot buy it", async () => {
    await store.grant(characterId, { items: [{ itemId: "bronze_jian", qty: 1 }] }, "test");
    const sword = (await bagItem("bronze_jian"))!;
    const options = { lines: [{ id: "atk_flat", value: 3 }] };
    await prisma.itemInstance.update({
      where: { id: sword.id },
      data: { enhance: 4, grade: "blue", options },
    });
    expect(await progress.sell(characterId, sword.id, 1)).toEqual({ ok: true, value: { earned: 40 } });
    expect(await bagItem("bronze_jian")).toBeNull();
    const other = await makeCharacter("Other");
    await store.grant(other, { silver: 1000 }, "test");
    expect(await progress.buyback(other, sword.id)).toEqual({ ok: false, reason: "not_in_buyback" });
    expect(await progress.buyback(characterId, sword.id)).toEqual({ ok: true, value: { spent: 40 } });
    const again = (await bagItem("bronze_jian"))!;
    expect(again).toMatchObject({ id: sword.id, enhance: 4, grade: "blue", options });
    expect(again.slot).not.toBeNull();
  });

  it("sells several stacks at once, all or nothing, and keeps only the newest 10 for buy-back", async () => {
    await store.grant(
      characterId,
      {
        items: [
          { itemId: "hp_potion_small", qty: 3 },
          { itemId: "wooden_sword", qty: 12 },
          { itemId: "school_resignation_letter", qty: 1 },
        ],
      },
      "test",
    );
    const potions = (await bagItem("hp_potion_small"))!;
    const letter = (await bagItem("school_resignation_letter"))!;
    // One unsellable entry refuses the whole sale.
    expect(
      await progress.sellMany(characterId, [
        { itemId: potions.id, qty: 3 },
        { itemId: letter.id, qty: 1 },
      ]),
    ).toEqual({ ok: false, reason: "not_sellable" });
    expect((await bagItem("hp_potion_small"))!.qty).toBe(3);
    expect(await silver()).toBe(0);
    expect(
      await progress.sellMany(characterId, [
        { itemId: potions.id, qty: 1 },
        { itemId: potions.id, qty: 1 },
      ]),
    ).toEqual({ ok: false, reason: "bad_request" });
    const swords = await prisma.itemInstance.findMany({
      where: { ownerId: characterId, itemDefId: "wooden_sword", location: "bag" },
    });
    expect(swords).toHaveLength(12);
    const r = await progress.sellMany(characterId, [
      { itemId: potions.id, qty: 3 },
      ...swords.map((sw) => ({ itemId: sw.id, qty: 1 })),
    ]);
    expect(r).toEqual({ ok: true, value: { earned: 3 * 2 + 12 * 5, sold: 13 } });
    expect(await silver()).toBe(66);
    // One silver ledger row for the whole sale.
    expect(await prisma.currencyLedger.count({ where: { characterId, reason: "shop_sell" } })).toBe(1);
    expect(await prisma.itemLedger.count({ where: { characterId, reason: "shop_sell" } })).toBe(13);
    expect(await prisma.itemInstance.count({ where: { ownerId: characterId, location: "buyback" } })).toBe(
      BUYBACK_KEEP,
    );
  });
});

describe("schools (GAME_SPEC 4.3.2)", () => {
  it("joining after graduation: tier 1, rank 9, a free reset, the starter weapon and 3 basic skills", async () => {
    expect(await progress.joinSchool(characterId, "assassin")).toMatchObject({ reason: "not_graduated" });
    await completeQuest("tut_10");
    expect(await progress.joinSchool(characterId, "nope")).toMatchObject({ reason: "unknown_school" });
    expect(await progress.joinSchool(characterId, "assassin")).toEqual({
      ok: true,
      value: { tier: 1, returning: false },
    });
    const c = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
    expect(c).toMatchObject({ school: "assassin", schoolTier: 1, rankMilitary: 9, freeStatResets: 1 });
    expect(await bagItem("wooden_sword")).not.toBeNull();
    const snap = await progress.loadProgress(characterId);
    const school = data.schools.find((s) => s.id === "assassin")!;
    for (const id of [...school.basicSkills, "recruit_basic_slash", "recruit_bandage"])
      expect(snap.skills.map((s) => s.skillId)).toContain(id);
    expect(await progress.joinSchool(characterId, "taoist")).toMatchObject({ reason: "already_in_school" });
  });

  it("advancing a tier needs the level, the trial quest and the fee", async () => {
    await completeQuest("tut_10");
    await progress.joinSchool(characterId, "taoist");
    expect(await progress.advanceTier(characterId, 39)).toMatchObject({ reason: "level_too_low" });
    expect(await progress.advanceTier(characterId, 40)).toMatchObject({ reason: "trial_incomplete" });
    await completeQuest("tier2_trial");
    expect(await progress.advanceTier(characterId, 40)).toMatchObject({ reason: "not_enough_silver" });
    await store.grant(characterId, { silver: 6000 }, "test");
    expect(await progress.advanceTier(characterId, 40)).toEqual({ ok: true, value: { tier: 2, fee: 5000 } });
    expect(await silver()).toBe(1000);
    expect(await prisma.currencyLedger.count({ where: { characterId, reason: "school_tier" } })).toBe(1);
    expect(await progress.advanceTier(characterId, 80)).toMatchObject({ reason: "trial_incomplete" });
  });

  it("trial quests are offered only to disciples of the right tier", () => {
    const def = quest("tier2_trial");
    const base = { level: 40, quests: new Map<string, QuestState>() };
    expect(canAccept(data, def, { ...base, school: null, schoolTier: 0 })).toBe(false);
    expect(canAccept(data, def, { ...base, school: "taoist", schoolTier: 1 })).toBe(true);
    expect(canAccept(data, def, { ...base, school: "taoist", schoolTier: 2 })).toBe(false);
    expect(canAccept(data, def, { ...base, level: 39, school: "taoist", schoolTier: 1 })).toBe(false);
  });

  it("resigning needs a letter and locks the old school's skills until the character returns", async () => {
    await completeQuest("tut_10");
    await progress.joinSchool(characterId, "assassin");
    await prisma.character.update({ where: { id: characterId }, data: { schoolTier: 2 } });
    expect(await progress.resignSchool(characterId)).toMatchObject({ reason: "no_resignation_letter" });
    await store.grant(characterId, { items: [{ itemId: "school_resignation_letter", qty: 1 }] }, "test");
    expect(await progress.resignSchool(characterId)).toEqual({ ok: true, value: { schoolId: "assassin" } });
    let snap = await progress.loadProgress(characterId);
    expect(snap).toMatchObject({
      school: null,
      schoolTier: 0,
      formerSchools: [{ schoolId: "assassin", tier: 2 }],
    });
    let states = skillStates(data, snap);
    expect(states.get("assassin_shadow_stab")).toMatchObject({ usable: false });
    expect(states.get("recruit_basic_slash")).toMatchObject({ usable: true });
    expect(
      await progress.upgradeSkill(characterId, "assassin_shadow_stab", { school: null, qi: wallet(1e6) }),
    ).toMatchObject({ reason: "skill_locked" });
    expect(await bagItem("school_resignation_letter")).toBeNull();

    // Joining another school: tier 1, its weapon and skills, no second free reset.
    expect(await progress.joinSchool(characterId, "taoist")).toMatchObject({
      value: { tier: 1, returning: false },
    });
    expect(await bagItem("paper_fan")).not.toBeNull();
    let c = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
    expect(c.freeStatResets).toBe(1);
    // …and back to the first one: its tier and skills come back.
    await store.grant(characterId, { items: [{ itemId: "school_resignation_letter", qty: 1 }] }, "test");
    await progress.resignSchool(characterId);
    expect(await progress.joinSchool(characterId, "assassin")).toMatchObject({
      value: { tier: 2, returning: true },
    });
    snap = await progress.loadProgress(characterId);
    states = skillStates(data, snap);
    expect(states.get("assassin_shadow_stab")!.usable).toBe(true);
    expect(states.get("taoist_thunder_talisman")!.usable).toBe(false);
    expect(snap.formerSchools).toEqual([{ schoolId: "taoist", tier: 1 }]);
    c = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
    expect(c.rankMilitary).toBe(9);
  });
});

describe("eight paths (GAME_SPEC 4.5)", () => {
  it("main at Lv 20, sub at Lv 60, permanent, sub ≠ main", async () => {
    expect(await progress.choosePath(characterId, "sub", "naga", 60)).toMatchObject({
      reason: "main_path_first",
    });
    expect(await progress.choosePath(characterId, "main", "naga", 19)).toMatchObject({
      reason: "level_too_low",
    });
    expect(await progress.choosePath(characterId, "main", "dragon", 20)).toMatchObject({
      reason: "unknown_path",
    });
    expect(await progress.choosePath(characterId, "main", "naga", 20)).toEqual({
      ok: true,
      value: { synergySkill: null },
    });
    expect(await progress.choosePath(characterId, "main", "garuda", 20)).toMatchObject({
      reason: "path_already_chosen",
    });
    expect(await progress.choosePath(characterId, "sub", "garuda", 59)).toMatchObject({
      reason: "level_too_low",
    });
    expect(await progress.choosePath(characterId, "sub", "naga", 60)).toMatchObject({ reason: "same_path" });
    expect((await progress.choosePath(characterId, "sub", "garuda", 60)).ok).toBe(true);
    expect(await progress.choosePath(characterId, "sub", "deva", 60)).toMatchObject({
      reason: "path_already_chosen",
    });
    const snap = await progress.loadProgress(characterId);
    expect(snap).toMatchObject({ mainPath: "naga", subPath: "garuda" });
  });

  it("a synergy pair (either order) teaches its secret skill", async () => {
    await progress.choosePath(characterId, "main", "kinnara", 20);
    expect(await progress.choosePath(characterId, "sub", "gandharva", 60)).toEqual({
      ok: true,
      value: { synergySkill: "celestial_pageant" },
    });
    const snap = await progress.loadProgress(characterId);
    expect(snap.skills.map((s) => s.skillId)).toContain("celestial_pageant");
  });
});
