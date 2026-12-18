import {
  applyCraftExp,
  CRAFT_TYPES,
  craftedColor,
  craftExpGain,
  craftExpToNext,
  craftGradeChances,
  craftHighGradeMultiplier,
  enhanceCanDrop,
  enhanceSilver,
  enhanceStoneFor,
  GRADES,
  isEquipment,
  materialBonus,
  MAX_ENHANCE,
  optionPool,
  pickRefineLine,
  refineRange,
  rerollLine,
  rollCraft,
  rollDismantle,
  rollEnhance,
  type CraftingMsg,
  type CraftResultMsg,
  type CraftType,
  type DismantleResultMsg,
  type EnhanceResultMsg,
  type GameData,
  type Grade,
  type ItemDef,
  type ProfessionState,
  type RefineResultMsg,
  type Rng,
} from "@mk7/shared";
import { cryptoRng } from "./cryptoRng.ts";
import { InsufficientFunds, parseItemOptions, type GameStore, type StoreResult, type Tx } from "./store.ts";

/** A refusal thrown inside a transaction so everything consumed before it is rolled back. */
class Refusal extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

export interface EnhanceRequest {
  protect: boolean;
  fortune: boolean;
  /** Resolved enhanceSuccess multiplier (rates.json × events). */
  rate: number;
}

export interface EnhanceDone {
  result: EnhanceResultMsg;
  /** The item is worn: the caller refreshes combat stats. */
  equipped: boolean;
  /** Reached announceFromLevel or higher (GAME_SPEC 6.1 announcement). */
  announce: boolean;
}

/**
 * Phase 5: equipment (GAME_SPEC 6). Enhancement, crafting professions and recipes, crafting, refining and
 * dismantling. Every call is one transaction holding the character row lock (GameStore.tx, which also queues calls
 * per character), so spamming a request can never spend the same stones twice or duplicate an item; every item and
 * silver change writes a ledger row, and enhancement and high-grade crafts write an audit log row (GAME_SPEC 3.7).
 * All rolls are made here with a crypto-backed RNG.
 */
export class EquipmentStore {
  constructor(
    private readonly store: GameStore,
    private readonly data: GameData,
    readonly rng: Rng = cryptoRng,
  ) {}

  private def(id: string): ItemDef {
    const d = this.data.itemById.get(id);
    if (!d) throw new Error(`unknown item ${id}`);
    return d;
  }

  /** Run `fn` in the locked transaction; Refusal and InsufficientFunds become a failed result (rolled back). */
  private async guarded<T>(characterId: string, fn: (tx: Tx) => Promise<T>): Promise<StoreResult<T>> {
    try {
      return ok(await this.store.tx(characterId, fn));
    } catch (err) {
      if (err instanceof Refusal) return fail(err.code);
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      throw err;
    }
  }

  private async spend(
    tx: Tx,
    characterId: string,
    itemDefId: string,
    qty: number,
    code: string,
    refId: string,
  ) {
    if (qty <= 0) return;
    if (!(await this.store.consumeByDef(tx, characterId, itemDefId, qty, code, refId)))
      throw new Refusal(code);
  }

  private profession(p: { craftType: string; level: number; exp: number }): ProfessionState {
    const cfg = this.data.crafting;
    return {
      craftType: p.craftType as CraftType,
      level: p.level,
      exp: p.exp,
      expToNext: p.level >= cfg.maxLevel ? 0 : craftExpToNext(cfg, p.level),
    };
  }

  private async craftingIn(tx: Tx, characterId: string): Promise<CraftingMsg> {
    const profs = await tx.craftingSkill.findMany({ where: { characterId }, orderBy: { createdAt: "asc" } });
    const recipes = await tx.knownRecipe.findMany({ where: { characterId }, orderBy: { learnedAt: "asc" } });
    return {
      professions: profs.map((p) => this.profession(p)),
      maxProfessions: this.data.crafting.maxProfessions,
      recipes: recipes.map((r) => r.recipeId),
    };
  }

  /** "crafting" message: professions and known recipes. */
  crafting(characterId: string): Promise<CraftingMsg> {
    return this.store.tx(characterId, (tx) => this.craftingIn(tx, characterId));
  }

  /** Take up a profession (สายช่าง, at most maxProfessions). */
  learnProfession(characterId: string, craftType: CraftType): Promise<StoreResult<CraftingMsg>> {
    return this.guarded(characterId, async (tx) => {
      if (!CRAFT_TYPES.includes(craftType)) throw new Refusal("unknown_profession");
      const have = await tx.craftingSkill.findMany({ where: { characterId } });
      if (have.some((p) => p.craftType === craftType)) throw new Refusal("profession_known");
      if (have.length >= this.data.crafting.maxProfessions) throw new Refusal("profession_limit");
      await tx.craftingSkill.create({ data: { characterId, craftType } });
      return this.craftingIn(tx, characterId);
    });
  }

  /**
   * NPC recipes cost silver; boss and quest recipes are read from their scroll (consumed).
   * TODO(GAME_SPEC 6.3/6.4): the legendary quest chain that hands out recipe_ganjiang / recipe_moye, and the
   * Ganjiang–Moye pair set bonus, come with the quest content (phase 9); the scrolls only drop from nowhere yet.
   */
  learnRecipe(characterId: string, recipeId: string): Promise<StoreResult<CraftingMsg>> {
    return this.guarded(characterId, async (tx) => {
      const recipe = this.data.recipeById.get(recipeId);
      if (!recipe) throw new Refusal("unknown_recipe");
      const known = await tx.knownRecipe.findUnique({
        where: { characterId_recipeId: { characterId, recipeId } },
      });
      if (known) throw new Refusal("recipe_known");
      const prof = await tx.craftingSkill.findUnique({
        where: { characterId_craftType: { characterId, craftType: recipe.craftType } },
      });
      if (!prof) throw new Refusal("no_profession");
      if (recipe.source === "npc")
        await this.store.addSilver(tx, characterId, -(recipe.price ?? 0), "learn_recipe", recipe.id);
      else await this.spend(tx, characterId, recipe.scrollItemId!, 1, "no_recipe_scroll", recipe.id);
      await tx.knownRecipe.create({ data: { characterId, recipeId } });
      return this.craftingIn(tx, characterId);
    });
  }

  /**
   * ตีบวก one level (GAME_SPEC 6.1). Consumes the stones for the item's level, silver and the requested talismans
   * (a protection talisman only on steps that can lose a level), then rolls on the server. Items never break.
   */
  enhance(characterId: string, itemId: string, req: EnhanceRequest): Promise<StoreResult<EnhanceDone>> {
    const cfg = this.data.enhance;
    return this.guarded(characterId, async (tx) => {
      const it = await tx.itemInstance.findUnique({ where: { id: itemId } });
      if (!it || it.ownerId !== characterId || (it.location !== "bag" && it.location !== "equip"))
        throw new Refusal("not_in_bag");
      const def = this.def(it.itemDefId);
      if (!isEquipment(def)) throw new Refusal("not_equipment");
      if (it.enhance >= MAX_ENHANCE) throw new Refusal("max_enhance");
      const step = cfg.steps[it.enhance]!;
      const protect = req.protect && enhanceCanDrop(cfg, it.enhance);
      const ref = it.id;
      await this.spend(tx, characterId, enhanceStoneFor(cfg, def), step.stones, "no_enhance_stone", ref);
      if (protect) await this.spend(tx, characterId, cfg.protectionTalismanId, 1, "no_talisman", ref);
      if (req.fortune) await this.spend(tx, characterId, cfg.fortuneTalismanId, 1, "no_talisman", ref);
      await this.store.addSilver(tx, characterId, -enhanceSilver(cfg, def, it.enhance), "enhance", ref);
      const out = rollEnhance(
        cfg,
        { level: it.enhance, failStack: it.enhanceFailStack },
        { rate: req.rate, fortune: req.fortune, protect },
        this.rng,
      );
      // The row lock makes this the only writer; the guard on `enhance` is a second line of defence.
      const upd = await tx.itemInstance.updateMany({
        where: { id: it.id, enhance: it.enhance, enhanceFailStack: it.enhanceFailStack },
        data: { enhance: out.to, enhanceFailStack: out.failStack },
      });
      if (upd.count !== 1) throw new Error("enhance: item changed during the transaction");
      await tx.itemLedger.create({
        data: {
          characterId,
          itemDefId: def.id,
          itemInstanceId: it.id,
          delta: 0,
          reason: out.success ? "enhance_success" : "enhance_fail",
          refId: `+${out.from}>+${out.to}`,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: characterId,
          action: "enhance",
          payload: {
            characterId,
            itemId: it.id,
            itemDefId: def.id,
            from: out.from,
            to: out.to,
            success: out.success,
            chance: out.chance,
            failStack: it.enhanceFailStack,
            protect,
            fortune: req.fortune,
            rate: req.rate,
          },
        },
      });
      return {
        result: {
          itemId: it.id,
          itemDefId: def.id,
          success: out.success,
          from: out.from,
          to: out.to,
          chance: out.chance,
          failStack: out.failStack,
          saved: out.saved,
        },
        equipped: it.location === "equip",
        announce: out.success && out.to >= cfg.announceFromLevel,
      };
    });
  }

  /**
   * Craft a known recipe (GAME_SPEC 6.3): materials, optional catalyst and silver are consumed, the grade and option
   * lines are rolled on the server, superior and masterwork items carry the maker's name, and the profession gains EXP.
   */
  craft(
    characterId: string,
    recipeId: string,
    req: { catalystItemId?: string; rate: number },
  ): Promise<StoreResult<CraftResultMsg>> {
    const cfg = this.data.crafting;
    return this.guarded(characterId, async (tx) => {
      const recipe = this.data.recipeById.get(recipeId);
      if (!recipe) throw new Refusal("unknown_recipe");
      const known = await tx.knownRecipe.findUnique({
        where: { characterId_recipeId: { characterId, recipeId } },
      });
      if (!known) throw new Refusal("recipe_not_known");
      const prof = await tx.craftingSkill.findUnique({
        where: { characterId_craftType: { characterId, craftType: recipe.craftType } },
      });
      if (!prof) throw new Refusal("no_profession");
      if (prof.level < recipe.level) throw new Refusal("craft_level_too_low");
      const c = await tx.character.findUniqueOrThrow({
        where: { id: characterId },
        select: { name: true, school: true },
      });
      if (recipe.siege && !(c.school && cfg.siegeSchools.includes(c.school)))
        throw new Refusal("siege_school_only");
      const out = this.def(recipe.output);
      const equipment = isEquipment(out);
      let catalystOption: string | undefined;
      if (req.catalystItemId) {
        const cat = cfg.catalysts.find((k) => k.itemId === req.catalystItemId);
        if (!cat || !equipment) throw new Refusal("not_a_catalyst");
        if (!optionPool(this.data.itemOptions, out, false).some((o) => o.id === cat.optionId))
          throw new Refusal("catalyst_wrong_slot");
        catalystOption = cat.optionId;
      }
      const slot = equipment ? await this.store.freeBagSlot(tx, characterId) : null;
      if (equipment && slot === null) throw new Refusal("bag_full");
      for (const m of recipe.materials)
        await this.spend(tx, characterId, m.itemId, m.qty, "not_enough_materials", recipe.id);
      if (req.catalystItemId)
        await this.spend(tx, characterId, req.catalystItemId, 1, "no_catalyst", recipe.id);
      await this.store.addSilver(tx, characterId, -recipe.silver, "craft", recipe.id);

      const multiplier = craftHighGradeMultiplier(cfg, {
        craftLevel: prof.level,
        recipeLevel: recipe.level,
        materialBonus: materialBonus(cfg, recipe.materials, this.data.itemById),
        school: c.school,
        rate: req.rate,
      });
      const roll = rollCraft(
        this.data.itemOptions,
        cfg,
        out,
        craftGradeChances(cfg, multiplier),
        this.rng,
        catalystOption,
      );
      let itemId = "";
      let grade: string = out.grade;
      let signed = false;
      if (equipment) {
        grade = craftedColor(roll.grade, out);
        signed = roll.grade.signature;
        const it = await tx.itemInstance.create({
          data: {
            ownerId: characterId,
            itemDefId: out.id,
            qty: 1,
            grade,
            location: "bag",
            slot,
            options: roll.options,
            craftedBy: signed ? c.name : null,
          },
        });
        itemId = it.id;
        await tx.itemLedger.create({
          data: {
            characterId,
            itemDefId: out.id,
            itemInstanceId: it.id,
            delta: 1,
            reason: "craft",
            refId: recipe.id,
          },
        });
        if (roll.grade.signature)
          await tx.auditLog.create({
            data: {
              actorId: characterId,
              action: "craft",
              payload: { characterId, itemId: it.id, itemDefId: out.id, craftGrade: roll.grade.id, recipeId },
            },
          });
      } else {
        // Non-equipment output (siege kits): no grade or options.
        await this.store.addItem(tx, characterId, out.id, 1, "craft", recipe.id);
      }
      const next = applyCraftExp(cfg, prof.level, prof.exp, craftExpGain(cfg, recipe, c.school));
      await tx.craftingSkill.update({
        where: { characterId_craftType: { characterId, craftType: recipe.craftType } },
        data: { level: next.level, exp: next.exp },
      });
      return {
        itemId,
        itemDefId: out.id,
        craftGrade: equipment ? roll.grade.id : cfg.grades[0]!.id,
        grade,
        options: equipment ? roll.options.lines : [],
        signed,
        profession: this.profession({ craftType: recipe.craftType, ...next }),
        levelUp: next.level > prof.level,
      };
    });
  }

  /**
   * ขัดเกลา (GAME_SPEC 6.3): one honing stone + silver re-rolls the value of one random unlocked line inside the
   * item's own range; each locked line costs one option seal, and at least one line must stay unlocked.
   */
  refine(
    characterId: string,
    itemId: string,
    locks: readonly number[],
  ): Promise<StoreResult<RefineResultMsg & { equipped: boolean }>> {
    const cfg = this.data.crafting;
    return this.guarded(characterId, async (tx) => {
      const it = await tx.itemInstance.findUnique({ where: { id: itemId } });
      if (!it || it.ownerId !== characterId || (it.location !== "bag" && it.location !== "equip"))
        throw new Refusal("not_in_bag");
      const def = this.def(it.itemDefId);
      const options = parseItemOptions(it.options);
      if (!isEquipment(def) || !options || options.lines.length === 0) throw new Refusal("no_options");
      const locked = new Set(locks);
      if (locked.size !== locks.length || locks.some((i) => i >= options.lines.length))
        throw new Refusal("bad_locks");
      if (locked.size >= options.lines.length) throw new Refusal("all_locked");
      await this.spend(tx, characterId, cfg.refine.stoneItemId, 1, "no_refine_stone", it.id);
      await this.spend(tx, characterId, cfg.refine.lockItemId, locked.size, "no_option_seal", it.id);
      await this.store.addSilver(tx, characterId, -cfg.refine.silver, "refine", it.id);
      const line = pickRefineLine(options.lines, locked, this.rng);
      const before = options.lines[line]!;
      const after = rerollLine(
        this.data.itemOptions,
        def,
        before,
        refineRange(this.data.itemOptions, cfg, options),
        this.rng,
      );
      const lines = options.lines.map((l, i) => (i === line ? after : l));
      await tx.itemInstance.update({ where: { id: it.id }, data: { options: { ...options, lines } } });
      await tx.itemLedger.create({
        data: {
          characterId,
          itemDefId: def.id,
          itemInstanceId: it.id,
          delta: 0,
          reason: "refine",
          refId: `line:${line}`,
        },
      });
      return { itemId: it.id, line, before, after, equipped: it.location === "equip" };
    });
  }

  /** ย่อยไอเทม (GAME_SPEC 6.3): a bag equipment item becomes materials + one option fragment per option line. */
  dismantle(characterId: string, itemId: string): Promise<StoreResult<DismantleResultMsg>> {
    return this.guarded(characterId, async (tx) => {
      const it = await tx.itemInstance.findUnique({ where: { id: itemId } });
      if (!it || it.ownerId !== characterId || it.location !== "bag") throw new Refusal("not_in_bag");
      const def = this.def(it.itemDefId);
      if (!isEquipment(def)) throw new Refusal("not_equipment");
      const lines = parseItemOptions(it.options)?.lines.length ?? 0;
      const grade = (GRADES as readonly string[]).includes(it.grade) ? (it.grade as Grade) : def.grade;
      await tx.itemInstance.delete({ where: { id: it.id } });
      await tx.itemLedger.create({
        data: { characterId, itemDefId: def.id, itemInstanceId: it.id, delta: -1, reason: "dismantle" },
      });
      const items = rollDismantle(this.data.crafting, grade, lines, this.rng);
      for (const o of items) await this.store.addItem(tx, characterId, o.itemId, o.qty, "dismantle", it.id);
      return { itemDefId: def.id, items };
    });
  }
}
