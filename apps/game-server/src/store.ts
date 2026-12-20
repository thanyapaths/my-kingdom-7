import type { Prisma, PrismaClient } from "@mk7/db";
import {
  DropFilter,
  GRADES,
  StatBlock,
  type DropRoll,
  type EquipSlot,
  type GameData,
  type ItemDef,
  // phase 5: equipment
  gearContribution,
  isEquipment,
  ItemOptionsData,
  rollDropOptions,
  type GearContribution,
  type Rng,
} from "@mk7/shared";
import { cryptoRng } from "./cryptoRng.ts"; // phase 5: equipment

export type Tx = Prisma.TransactionClient;

export interface InventoryItem {
  id: string;
  itemDefId: string;
  qty: number;
  grade: string;
  enhance: number;
  location: "bag" | "equip" | "overflow" | "bank" | "market" | "buyback";
  slot: number | null;
  equipSlot: string | null;
  expiresAt: string | null;
  // phase 5: equipment
  enhanceFailStack: number;
  options: ItemOptionsData | null;
  craftedBy: string | null;
}

/** Phase 5: equipment — set on a newly created instance (rolled options, crafted colour, maker signature). */
export interface NewItemExtra {
  options?: ItemOptionsData | null;
  grade?: string;
  craftedBy?: string | null;
}

/** Stored options JSON → ItemOptionsData (null when absent or malformed). */
export function parseItemOptions(raw: unknown): ItemOptionsData | null {
  if (raw === null || raw === undefined) return null;
  const r = ItemOptionsData.safeParse(raw);
  return r.success ? r.data : null;
}

export interface InventorySnapshot {
  silver: number;
  bagSize: number;
  items: InventoryItem[];
  dropFilter: DropFilter;
}

export interface LoadedCharacter {
  id: string;
  level: number;
  exp: number;
  qi: number;
  hp: number | null;
  mp: number | null;
  stats: StatBlock;
  dropFilter: DropFilter;
}

export interface CharacterSave {
  x: number;
  z: number;
  facing: number;
  zoneId: string;
  level: number;
  exp: number;
  qi: number;
  hp: number;
  mp: number;
  /**
   * Offline-camp start (GAME_SPEC 3.4): the server time of a logout, or null while the character is online (periodic
   * saves clear a stale value left by an older session). Omitted = unchanged.
   */
  lastLogoutAt?: Date | null;
}

export interface LootResult {
  silver: number;
  items: { itemDefId: string; qty: number; to: "bag" | "overflow" | "converted" }[];
}

export type StoreResult<T = void> = { ok: true; value: T } | { ok: false; reason: string };

const DAY = 86_400_000;
const gradeRank = (g: string) => GRADES.indexOf(g as (typeof GRADES)[number]);

/**
 * Everything the game server persists about items and money (GAME_SPEC 0, 3.2, 3.7, 3.8).
 * Every change runs in one DB transaction that first locks the character row (`SELECT … FOR UPDATE`), and every
 * silver/item change writes a ledger row. Calls for the same character are also queued in-process so they never
 * contend for the lock.
 */
/** Interactive transaction limits for GameStore.tx (Prisma defaults: 5 s / 2 s). */
export const TX_TIMEOUT_MS = 15_000;
export const TX_MAX_WAIT_MS = 5_000;

export class GameStore {
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Phase 5: equipment — RNG for option rolls on equipment drops (crypto-backed; tests may replace it). */
  optionRng: Rng = cryptoRng;

  constructor(
    readonly prisma: PrismaClient,
    private readonly data: GameData,
  ) {}

  /** Serialise work per character inside this process. */
  run<T>(characterId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(characterId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    this.queues.set(characterId, settled);
    void settled.then(() => {
      if (this.queues.get(characterId) === settled) this.queues.delete(characterId);
    });
    return next;
  }

  /**
   * One transaction with the character row locked, queued behind any other work for that character. Prisma's
   * default 5 s limit is raised: a slow database (Docker on Windows, a remote host) pays for every round trip, and a
   * request that does the right amount of work must not fail for it. Requests should still batch their writes.
   */
  tx<T>(characterId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run(characterId, () =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Character" WHERE id = ${characterId}::uuid FOR UPDATE`;
          return fn(tx);
        },
        { timeout: TX_TIMEOUT_MS, maxWait: TX_MAX_WAIT_MS },
      ),
    );
  }

  private def(id: string): ItemDef {
    const d = this.data.itemById.get(id);
    if (!d) throw new Error(`unknown item ${id}`);
    return d;
  }

  async loadCharacter(id: string): Promise<LoadedCharacter | null> {
    const c = await this.prisma.character.findUnique({ where: { id } });
    if (!c) return null;
    const stats = StatBlock.safeParse(c.stats);
    const filter = DropFilter.safeParse(c.dropFilter);
    return {
      id: c.id,
      level: c.level,
      exp: Number(c.exp),
      qi: Number(c.qi),
      hp: c.hp,
      mp: c.mp,
      stats: stats.success ? stats.data : this.data.config.character.startingStats,
      dropFilter: filter.success ? filter.data : { convertGrades: [] },
    };
  }

  saveCharacter(id: string, s: CharacterSave): Promise<void> {
    return this.run(id, async () => {
      await this.prisma.character.update({
        where: { id },
        data: {
          x: s.x,
          z: s.z,
          facing: s.facing,
          zoneId: s.zoneId,
          level: s.level,
          exp: BigInt(Math.floor(s.exp)),
          qi: BigInt(Math.floor(s.qi)),
          hp: Math.round(s.hp),
          mp: Math.round(s.mp),
          ...(s.lastLogoutAt !== undefined ? { lastLogoutAt: s.lastLogoutAt } : {}),
        },
      });
    });
  }

  /** Inventory snapshot for the client; purges expired overflow items first. */
  inventory(characterId: string): Promise<InventorySnapshot> {
    return this.tx(characterId, async (tx) => {
      await this.purgeOverflow(tx, characterId);
      return this.snapshot(tx, characterId);
    });
  }

  private async snapshot(tx: Tx, characterId: string): Promise<InventorySnapshot> {
    // Sequential on purpose: one transaction = one connection, which cannot run queries in parallel.
    const wallet = await tx.wallet.findUnique({ where: { characterId } });
    const items = await tx.itemInstance.findMany({
      where: { ownerId: characterId },
      orderBy: [{ location: "asc" }, { slot: "asc" }, { createdAt: "asc" }],
    });
    const c = await tx.character.findUniqueOrThrow({
      where: { id: characterId },
      select: { dropFilter: true },
    });
    const filter = DropFilter.safeParse(c.dropFilter);
    return {
      silver: Number(wallet?.silver ?? 0n),
      bagSize: await this.bagSize(tx, characterId), // phase 7: + Item Mall bag slots
      dropFilter: filter.success ? filter.data : { convertGrades: [] },
      items: items.map((i) => ({
        id: i.id,
        itemDefId: i.itemDefId,
        qty: i.qty,
        grade: i.grade,
        enhance: i.enhance,
        location: i.location,
        slot: i.slot,
        equipSlot: i.equipSlot,
        expiresAt: i.expiresAt?.toISOString() ?? null,
        // phase 5: equipment
        enhanceFailStack: i.enhanceFailStack,
        options: parseItemOptions(i.options),
        craftedBy: i.craftedBy,
      })),
    };
  }

  async equipped(
    characterId: string,
  ): Promise<{ slot: string; def: ItemDef; gear: GearContribution; enhance: number }[]> {
    const rows = await this.prisma.itemInstance.findMany({
      where: { ownerId: characterId, location: "equip" },
    });
    return rows.flatMap((r) => {
      const def = this.data.itemById.get(r.itemDefId);
      if (!def || !r.equipSlot) return [];
      // phase 5: equipment — enhanced main stats and option lines.
      const gear = gearContribution(
        def,
        r.enhance,
        parseItemOptions(r.options),
        this.data.enhance,
        this.data.optionById,
      );
      return [{ slot: r.equipSlot, def, gear, enhance: r.enhance }];
    });
  }

  /**
   * Mount item definitions in the character's bag (GAME_SPEC 9.4), fastest first. With `itemInstanceId`, only that
   * bag item, and only if it is a mount.
   */
  async bagMounts(characterId: string, itemInstanceId?: string): Promise<ItemDef[]> {
    const rows = await this.prisma.itemInstance.findMany({
      where: { ownerId: characterId, location: "bag", ...(itemInstanceId ? { id: itemInstanceId } : {}) },
      select: { itemDefId: true },
    });
    const defs = rows.flatMap((r) => {
      const def = this.data.itemById.get(r.itemDefId);
      return def?.mount ? [def] : [];
    });
    return defs.sort((a, b) => b.mount!.speedPercent - a.mount!.speedPercent);
  }

  // ───────────────────────────── currency ─────────────────────────────

  /** Change silver inside a transaction. Refuses (throws) if the balance would go negative. */
  async addSilver(
    tx: Tx,
    characterId: string,
    delta: number,
    reason: string,
    refId?: string,
  ): Promise<bigint> {
    const d = BigInt(Math.trunc(delta));
    const w = await tx.wallet.upsert({
      where: { characterId },
      create: { characterId, silver: d },
      update: { silver: { increment: d } },
    });
    if (w.silver < 0n) throw new InsufficientFunds();
    if (d !== 0n) {
      await tx.currencyLedger.create({
        data: {
          characterId,
          currency: "silver",
          delta: d,
          balanceAfter: w.silver,
          reason,
          refId: refId ?? null,
        },
      });
    }
    return w.silver;
  }

  /**
   * Change ป้ายราชโองการ bot seconds inside a transaction, with a bot_seconds ledger row (GAME_SPEC 3.2).
   * Grants stop at `cap` (never taking away time already above it); spends never go below zero.
   * Returns the amount actually applied and the balance after.
   */
  async addBotSeconds(
    tx: Tx,
    characterId: string,
    delta: number,
    reason: string,
    refId?: string,
    cap = this.data.bot.maxStoredSeconds,
  ): Promise<{ applied: number; after: number }> {
    const c = await tx.character.findUniqueOrThrow({
      where: { id: characterId },
      select: { botTokensSeconds: true },
    });
    const before = c.botTokensSeconds;
    const d = Math.trunc(delta);
    const after = d >= 0 ? Math.max(before, Math.min(cap, before + d)) : Math.max(0, before + d);
    const applied = after - before;
    if (applied !== 0) {
      await tx.character.update({ where: { id: characterId }, data: { botTokensSeconds: after } });
      await tx.currencyLedger.create({
        data: {
          characterId,
          currency: "bot_seconds",
          delta: BigInt(applied),
          balanceAfter: BigInt(after),
          reason,
          refId: refId ?? null,
        },
      });
    }
    return { applied, after };
  }

  // ───────────────────────────── items ─────────────────────────────

  /** Phase 7: bag size = game_config inventory.bagSize + slots bought in the Item Mall. */
  async bagSize(tx: Tx, characterId: string): Promise<number> {
    const perks = await tx.characterPerks.findUnique({
      where: { characterId },
      select: { bagSlotsBonus: true },
    });
    return this.data.config.inventory.bagSize + (perks?.bagSlotsBonus ?? 0);
  }

  /** First free bag slot, or null when the bag is full (public for phase 5 crafting). */
  async freeBagSlot(tx: Tx, characterId: string): Promise<number | null> {
    const used = await tx.itemInstance.findMany({
      where: { ownerId: characterId, location: "bag" },
      select: { slot: true },
    });
    const taken = new Set(used.map((u) => u.slot));
    const size = await this.bagSize(tx, characterId); // phase 7
    for (let i = 0; i < size; i++) if (!taken.has(i)) return i;
    return null;
  }

  /**
   * Put items into the bag (stacking where possible); if the bag is full they go to the overflow box
   * (7 days, 100 entries). Past 100 entries the lowest-grade item is converted to silver (GAME_SPEC 3.8).
   */
  async addItem(
    tx: Tx,
    characterId: string,
    itemDefId: string,
    qty: number,
    reason: string,
    refId?: string,
    extra?: NewItemExtra,
  ): Promise<"bag" | "overflow" | "converted"> {
    const def = this.def(itemDefId);
    let remaining = qty;
    let to: "bag" | "overflow" | "converted" = "bag";
    if (def.stackable) {
      const max = def.maxStack ?? 99;
      const stacks = await tx.itemInstance.findMany({
        where: { ownerId: characterId, location: "bag", itemDefId, qty: { lt: max } },
        orderBy: { slot: "asc" },
      });
      for (const s of stacks) {
        if (remaining <= 0) break;
        const add = Math.min(remaining, max - s.qty);
        await tx.itemInstance.update({ where: { id: s.id }, data: { qty: { increment: add } } });
        await tx.itemLedger.create({
          data: { characterId, itemDefId, itemInstanceId: s.id, delta: add, reason, refId: refId ?? null },
        });
        remaining -= add;
      }
    }
    while (remaining > 0) {
      const chunk = def.stackable ? Math.min(remaining, def.maxStack ?? 99) : 1;
      const slot = await this.freeBagSlot(tx, characterId);
      if (slot !== null) {
        const it = await tx.itemInstance.create({
          data: {
            ownerId: characterId,
            itemDefId,
            qty: chunk,
            location: "bag",
            slot,
            ...this.extraData(def, extra),
          },
        });
        await tx.itemLedger.create({
          data: { characterId, itemDefId, itemInstanceId: it.id, delta: chunk, reason, refId: refId ?? null },
        });
      } else {
        to = await this.toOverflow(tx, characterId, def, chunk, reason, refId, extra);
      }
      remaining -= chunk;
    }
    return to;
  }

  private async toOverflow(
    tx: Tx,
    characterId: string,
    def: ItemDef,
    qty: number,
    reason: string,
    refId?: string,
    extra?: NewItemExtra,
  ): Promise<"overflow" | "converted"> {
    const inv = this.data.config.inventory;
    const existing = await tx.itemInstance.findMany({
      where: { ownerId: characterId, location: "overflow" },
    });
    if (existing.length >= inv.overflowMax) {
      // Box full: the lowest-grade entry (the new item included) becomes silver.
      const lowest = existing.reduce((a, b) => (gradeRank(b.grade) < gradeRank(a.grade) ? b : a));
      if (gradeRank(def.grade) <= gradeRank(lowest.grade)) {
        await this.addSilver(tx, characterId, def.sellPrice * qty, "overflow_convert", refId);
        await tx.itemLedger.create({
          data: {
            characterId,
            itemDefId: def.id,
            delta: 0,
            reason: "overflow_convert",
            refId: refId ?? null,
          },
        });
        return "converted";
      }
      const lowDef = this.def(lowest.itemDefId);
      await tx.itemInstance.delete({ where: { id: lowest.id } });
      await tx.itemLedger.create({
        data: {
          characterId,
          itemDefId: lowest.itemDefId,
          itemInstanceId: lowest.id,
          delta: -lowest.qty,
          reason: "overflow_convert",
        },
      });
      await this.addSilver(tx, characterId, lowDef.sellPrice * lowest.qty, "overflow_convert", lowest.id);
    }
    const it = await tx.itemInstance.create({
      data: {
        ownerId: characterId,
        itemDefId: def.id,
        qty,
        location: "overflow",
        ...this.extraData(def, extra),
        expiresAt: new Date(Date.now() + inv.overflowDays * DAY),
      },
    });
    await tx.itemLedger.create({
      data: {
        characterId,
        itemDefId: def.id,
        itemInstanceId: it.id,
        delta: qty,
        reason: `${reason}:overflow`,
        refId: refId ?? null,
      },
    });
    return "overflow";
  }

  /** Phase 5: equipment — grade, options and maker of a new instance. */
  private extraData(def: ItemDef, extra?: NewItemExtra) {
    return {
      grade: extra?.grade ?? def.grade,
      ...(extra?.options ? { options: extra.options } : {}),
      ...(extra?.craftedBy ? { craftedBy: extra.craftedBy } : {}),
    };
  }

  private async purgeOverflow(tx: Tx, characterId: string) {
    const expired = await tx.itemInstance.findMany({
      where: { ownerId: characterId, location: "overflow", expiresAt: { lt: new Date() } },
    });
    for (const e of expired) {
      await tx.itemInstance.delete({ where: { id: e.id } });
      await tx.itemLedger.create({
        data: {
          characterId,
          itemDefId: e.itemDefId,
          itemInstanceId: e.id,
          delta: -e.qty,
          reason: "overflow_expired",
        },
      });
    }
  }

  /**
   * Personal loot from one kill (rolled by the server), applying the player's drop filter. While the bot is active
   * (`botKeepGrades` given) equipment of any grade not kept by the bot settings is converted too (GAME_SPEC 3.3).
   */
  grantLoot(
    characterId: string,
    roll: DropRoll,
    refId: string,
    multiplierReason = "monster_drop",
    botKeepGrades?: readonly string[],
    /** Phase 5: equipment — equipment drops roll option lines from this source (GAME_SPEC 6.2). */
    optionSource?: "monster" | "boss",
  ): Promise<LootResult> {
    return this.tx(characterId, async (tx) => {
      const c = await tx.character.findUniqueOrThrow({
        where: { id: characterId },
        select: { dropFilter: true },
      });
      const filter = DropFilter.safeParse(c.dropFilter);
      const convert = new Set<string>(filter.success ? filter.data.convertGrades : []);
      if (botKeepGrades) for (const g of GRADES) if (!botKeepGrades.includes(g)) convert.add(g);
      const out: LootResult = { silver: roll.silver, items: [] };
      if (roll.silver > 0) await this.addSilver(tx, characterId, roll.silver, multiplierReason, refId);
      for (const it of roll.items) {
        const def = this.def(it.itemId);
        // The filter only converts equipment: potions and materials are never sold behind the player's back.
        if ((def.type === "weapon" || def.type === "armor") && convert.has(def.grade)) {
          await this.addSilver(tx, characterId, def.sellPrice * it.qty, "drop_filter", refId);
          await tx.itemLedger.create({
            data: { characterId, itemDefId: def.id, delta: 0, reason: "drop_filter_convert", refId },
          });
          out.silver += def.sellPrice * it.qty;
          out.items.push({ itemDefId: def.id, qty: it.qty, to: "converted" });
          continue;
        }
        // phase 5: equipment — every dropped piece rolls its own options.
        if (optionSource && isEquipment(def)) {
          let to: "bag" | "overflow" | "converted" = "bag";
          for (let n = 0; n < it.qty; n++) {
            const options = rollDropOptions(this.data.itemOptions, def, optionSource, this.optionRng);
            to = await this.addItem(tx, characterId, def.id, 1, multiplierReason, refId, { options });
          }
          out.items.push({ itemDefId: def.id, qty: it.qty, to });
          continue;
        }
        const to = await this.addItem(tx, characterId, def.id, it.qty, multiplierReason, refId);
        out.items.push({ itemDefId: def.id, qty: it.qty, to });
      }
      return out;
    });
  }

  /** Grant a fixed list (quest rewards, camp rewards …) in one transaction. */
  grant(
    characterId: string,
    g: { silver?: number; items?: { itemId: string; qty: number }[] },
    reason: string,
    refId?: string,
  ): Promise<void> {
    return this.tx(characterId, async (tx) => {
      if (g.silver) await this.addSilver(tx, characterId, g.silver, reason, refId);
      for (const it of g.items ?? []) await this.addItem(tx, characterId, it.itemId, it.qty, reason, refId);
    });
  }

  private equipSlotFor(def: ItemDef, occupied: Set<string>): EquipSlot | null {
    if (!def.slot) return null;
    if (def.slot !== "accessory") return def.slot;
    return occupied.has("accessory1") && !occupied.has("accessory2") ? "accessory2" : "accessory1";
  }

  /** Equip from the bag; the item already in that slot swaps into the freed bag slot. */
  equip(characterId: string, itemInstanceId: string, level: number): Promise<StoreResult> {
    return this.tx(characterId, async (tx) => {
      const it = await tx.itemInstance.findUnique({ where: { id: itemInstanceId } });
      if (!it || it.ownerId !== characterId || it.location !== "bag")
        return { ok: false, reason: "not_in_bag" };
      const def = this.def(it.itemDefId);
      if (def.type !== "weapon" && def.type !== "armor") return { ok: false, reason: "not_equipment" };
      if (level < def.levelReq) return { ok: false, reason: "level_too_low" };
      // TODO(GAME_SPEC 13): per-school weapon restrictions (no data defines them yet; recruits may use every type).
      const equippedRows = await tx.itemInstance.findMany({
        where: { ownerId: characterId, location: "equip" },
      });
      const slot = this.equipSlotFor(def, new Set(equippedRows.map((r) => r.equipSlot ?? "")));
      if (!slot) return { ok: false, reason: "not_equipment" };
      const current = equippedRows.find((r) => r.equipSlot === slot);
      if (current) {
        await tx.itemInstance.update({
          where: { id: current.id },
          data: { location: "bag", slot: it.slot, equipSlot: null },
        });
      }
      await tx.itemInstance.update({
        where: { id: it.id },
        data: { location: "equip", slot: null, equipSlot: slot },
      });
      return { ok: true, value: undefined };
    });
  }

  unequip(characterId: string, slot: string): Promise<StoreResult> {
    return this.tx(characterId, async (tx) => {
      const it = await tx.itemInstance.findFirst({
        where: { ownerId: characterId, location: "equip", equipSlot: slot },
      });
      if (!it) return { ok: false, reason: "empty_slot" };
      const free = await this.freeBagSlot(tx, characterId);
      if (free === null) return { ok: false, reason: "bag_full" };
      await tx.itemInstance.update({
        where: { id: it.id },
        data: { location: "bag", slot: free, equipSlot: null },
      });
      return { ok: true, value: undefined };
    });
  }

  /** Remove `qty` of a bag item (using a potion, studying a scripture …). Returns the item definition used. */
  consume(
    characterId: string,
    itemInstanceId: string,
    qty: number,
    reason: string,
    check?: (def: ItemDef) => string | null,
  ): Promise<StoreResult<ItemDef>> {
    return this.tx(characterId, async (tx) =>
      this.consumeIn(tx, characterId, itemInstanceId, qty, reason, check),
    );
  }

  /** Throw away a whole bag stack (ledgered as "discard"). */
  discard(characterId: string, itemInstanceId: string): Promise<StoreResult<ItemDef>> {
    return this.tx(characterId, async (tx) => {
      const it = await tx.itemInstance.findUnique({ where: { id: itemInstanceId } });
      if (!it || it.ownerId !== characterId || it.location !== "bag")
        return { ok: false, reason: "not_in_bag" };
      return this.consumeIn(tx, characterId, it.id, it.qty, "discard");
    });
  }

  async consumeIn(
    tx: Tx,
    characterId: string,
    itemInstanceId: string,
    qty: number,
    reason: string,
    check?: (def: ItemDef) => string | null,
  ): Promise<StoreResult<ItemDef>> {
    const it = await tx.itemInstance.findUnique({ where: { id: itemInstanceId } });
    if (!it || it.ownerId !== characterId || it.location !== "bag")
      return { ok: false, reason: "not_in_bag" };
    if (it.qty < qty) return { ok: false, reason: "not_enough" };
    const refused = check?.(this.def(it.itemDefId));
    if (refused) return { ok: false, reason: refused };
    if (it.qty === qty) await tx.itemInstance.delete({ where: { id: it.id } });
    else await tx.itemInstance.update({ where: { id: it.id }, data: { qty: { decrement: qty } } });
    await tx.itemLedger.create({
      data: { characterId, itemDefId: it.itemDefId, itemInstanceId: it.id, delta: -qty, reason },
    });
    return { ok: true, value: this.def(it.itemDefId) };
  }

  /** Remove `qty` of an item type from the bag (resignation letters, reset scrolls …), oldest stacks first. */
  async consumeByDef(
    tx: Tx,
    characterId: string,
    itemDefId: string,
    qty: number,
    reason: string,
    refId?: string,
  ) {
    const stacks = await tx.itemInstance.findMany({
      where: { ownerId: characterId, location: "bag", itemDefId },
      orderBy: [{ createdAt: "asc" }, { slot: "asc" }],
    });
    if (stacks.reduce((n, s) => n + s.qty, 0) < qty) return false;
    let left = qty;
    for (const st of stacks) {
      if (left <= 0) break;
      const take = Math.min(left, st.qty);
      if (take === st.qty) await tx.itemInstance.delete({ where: { id: st.id } });
      else await tx.itemInstance.update({ where: { id: st.id }, data: { qty: { decrement: take } } });
      await tx.itemLedger.create({
        data: { characterId, itemDefId, itemInstanceId: st.id, delta: -take, reason, refId: refId ?? null },
      });
      left -= take;
    }
    return true;
  }

  /** Move overflow items into free bag slots, oldest first. */
  claimOverflow(characterId: string): Promise<StoreResult<number>> {
    return this.tx(characterId, async (tx) => {
      await this.purgeOverflow(tx, characterId);
      const items = await tx.itemInstance.findMany({
        where: { ownerId: characterId, location: "overflow" },
        orderBy: { createdAt: "asc" },
      });
      let moved = 0;
      for (const it of items) {
        const slot = await this.freeBagSlot(tx, characterId);
        if (slot === null) break;
        await tx.itemInstance.update({
          where: { id: it.id },
          data: { location: "bag", slot, expiresAt: null },
        });
        moved++;
      }
      return { ok: true, value: moved };
    });
  }

  setDropFilter(characterId: string, filter: DropFilter): Promise<void> {
    return this.run(characterId, async () => {
      await this.prisma.character.update({ where: { id: characterId }, data: { dropFilter: filter } });
    });
  }
}

export class InsufficientFunds extends Error {
  constructor() {
    super("insufficient_funds");
  }
}
