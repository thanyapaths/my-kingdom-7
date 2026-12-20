import { beforeEach, describe, expect, it } from "vitest";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData } from "@mk7/shared";
import { GameStore, InsufficientFunds } from "../src/store.ts";

const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
let characterId: string;

beforeEach(async () => {
  await resetDb(prisma);
  const account = await prisma.account.create({
    data: { email: "s@example.com", passwordHash: "x", termsAcceptedAt: new Date() },
  });
  const c = await prisma.character.create({
    data: {
      accountId: account.id,
      serverId: "s1",
      name: "Store",
      stats: {},
      zoneId: "test_plain",
      x: 0,
      z: 0,
    },
  });
  characterId = c.id;
});

describe("GameStore (GAME_SPEC 3.2 / 3.8)", () => {
  it("stacks stackable items and writes an item ledger row per change", async () => {
    await store.grant(characterId, { items: [{ itemId: "hp_potion_small", qty: 5 }] }, "test");
    await store.grant(characterId, { items: [{ itemId: "hp_potion_small", qty: 3 }] }, "test");
    const inv = await store.inventory(characterId);
    expect(inv.items).toHaveLength(1);
    expect(inv.items[0]).toMatchObject({ itemDefId: "hp_potion_small", qty: 8, location: "bag", slot: 0 });
    expect(await prisma.itemLedger.count({ where: { characterId } })).toBe(2);
  });

  it("discard throws away a whole bag stack, ledgered, once", async () => {
    await store.grant(characterId, { items: [{ itemId: "hp_potion_small", qty: 4 }] }, "test");
    const [stack] = (await store.inventory(characterId)).items;
    const r = await store.discard(characterId, stack!.id);
    expect(r.ok).toBe(true);
    expect((await store.inventory(characterId)).items).toHaveLength(0);
    const ledger = await prisma.itemLedger.findMany({ where: { characterId, reason: "discard" } });
    expect(ledger.map((l) => l.delta)).toEqual([-4]);
    expect(await store.discard(characterId, stack!.id)).toEqual({ ok: false, reason: "not_in_bag" });
  });

  it("silver changes are ledgered and can never go negative", async () => {
    await prisma.$transaction((tx) => store.addSilver(tx, characterId, 100, "test"));
    await expect(
      prisma.$transaction((tx) => store.addSilver(tx, characterId, -150, "test")),
    ).rejects.toBeInstanceOf(InsufficientFunds);
    const w = await prisma.wallet.findUniqueOrThrow({ where: { characterId } });
    expect(w.silver).toBe(100n);
    const ledger = await prisma.currencyLedger.findMany({ where: { characterId } });
    expect(ledger.map((l) => [l.delta, l.balanceAfter])).toEqual([[100n, 100n]]);
  });

  it("a full bag sends drops to the overflow box (7 days), and they can be claimed later", async () => {
    const bag = data.config.inventory.bagSize;
    await store.grant(characterId, { items: [{ itemId: "padded_vest", qty: bag }] }, "test");
    const r = await store.grantLoot(
      characterId,
      { silver: 0, items: [{ itemId: "straw_sandals", qty: 1 }] },
      "kill-1",
    );
    expect(r.items).toEqual([{ itemDefId: "straw_sandals", qty: 1, to: "overflow" }]);
    const inv = await store.inventory(characterId);
    const over = inv.items.find((i) => i.location === "overflow")!;
    expect(over.itemDefId).toBe("straw_sandals");
    const days = (Date.parse(over.expiresAt!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    // Free a slot, then claim.
    const first = inv.items.find((i) => i.location === "bag")!;
    await store.consume(characterId, first.id, 1, "test");
    expect((await store.claimOverflow(characterId)).ok).toBe(true);
    const after = await store.inventory(characterId);
    expect(after.items.filter((i) => i.location === "overflow")).toHaveLength(0);
    expect(after.items.find((i) => i.itemDefId === "straw_sandals")!.location).toBe("bag");
  });

  it("past 100 overflow entries the lowest grade item becomes silver", async () => {
    const bag = data.config.inventory.bagSize;
    const max = data.config.inventory.overflowMax;
    await store.grant(characterId, { items: [{ itemId: "padded_vest", qty: bag + max }] }, "test");
    expect(await prisma.itemInstance.count({ where: { ownerId: characterId, location: "overflow" } })).toBe(
      max,
    );
    const r = await store.grantLoot(
      characterId,
      { silver: 0, items: [{ itemId: "padded_vest", qty: 1 }] },
      "kill-2",
    );
    expect(r.items[0]!.to).toBe("converted");
    const w = await prisma.wallet.findUniqueOrThrow({ where: { characterId } });
    expect(Number(w.silver)).toBe(data.itemById.get("padded_vest")!.sellPrice);
    // A better item pushes the lowest one out instead.
    await store.grantLoot(
      characterId,
      { silver: 0, items: [{ itemId: "boar_leather_cap", qty: 1 }] },
      "kill-3",
    );
    expect(await prisma.itemInstance.count({ where: { ownerId: characterId, location: "overflow" } })).toBe(
      max,
    );
    expect(
      await prisma.itemInstance.count({ where: { ownerId: characterId, itemDefId: "boar_leather_cap" } }),
    ).toBe(1);
  }, 30_000);

  it("expired overflow items are purged", async () => {
    await prisma.itemInstance.create({
      data: {
        ownerId: characterId,
        itemDefId: "boar_hide",
        qty: 1,
        grade: "white",
        location: "overflow",
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    const inv = await store.inventory(characterId);
    expect(inv.items).toHaveLength(0);
    expect(await prisma.itemLedger.count({ where: { characterId, reason: "overflow_expired" } })).toBe(1);
  });

  it("the drop filter converts white/green equipment to silver but never potions or materials", async () => {
    await store.setDropFilter(characterId, { convertGrades: ["white"] });
    const r = await store.grantLoot(
      characterId,
      {
        silver: 5,
        items: [
          { itemId: "padded_vest", qty: 1 },
          { itemId: "boar_hide", qty: 2 },
          { itemId: "bronze_jian", qty: 1 },
        ],
      },
      "kill-4",
    );
    expect(r.items.map((i) => [i.itemDefId, i.to])).toEqual([
      ["padded_vest", "converted"],
      ["boar_hide", "bag"],
      ["bronze_jian", "bag"],
    ]);
    expect(r.silver).toBe(5 + data.itemById.get("padded_vest")!.sellPrice);
  });

  it("equip enforces ownership and level, and swaps with the equipped item", async () => {
    await store.grant(
      characterId,
      {
        items: [
          { itemId: "wooden_sword", qty: 1 },
          { itemId: "bronze_jian", qty: 1 },
        ],
      },
      "test",
    );
    const [wood, bronze] = await prisma.itemInstance.findMany({
      where: { ownerId: characterId },
      orderBy: { slot: "asc" },
    });
    expect(await store.equip(characterId, bronze!.id, 1)).toEqual({ ok: false, reason: "level_too_low" });
    expect((await store.equip(characterId, wood!.id, 1)).ok).toBe(true);
    expect((await store.equip(characterId, bronze!.id, 10)).ok).toBe(true);
    const eq = await store.equipped(characterId);
    expect(eq.map((e) => e.def.id)).toEqual(["bronze_jian"]);
    const back = await prisma.itemInstance.findUniqueOrThrow({ where: { id: wood!.id } });
    expect(back).toMatchObject({ location: "bag", slot: bronze!.slot });
  });

  it("concurrent grants for one character do not lose items (row lock + queue)", async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.grant(characterId, { silver: 1, items: [{ itemId: "boar_hide", qty: 1 }] }, "race", String(i)),
      ),
    );
    const inv = await store.inventory(characterId);
    expect(inv.silver).toBe(20);
    expect(inv.items.reduce((s, i) => s + i.qty, 0)).toBe(20);
  });
});
