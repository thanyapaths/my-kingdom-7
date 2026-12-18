import shopJson from "./data/shop.json" with { type: "json" };
import topupJson from "./data/topup.json" with { type: "json" };
import mallItemsJson from "./data/mall_items.json" with { type: "json" };
import { ItemsFile, type ItemDef } from "./schemas/game.ts";
import { ShopFile, TopupFile, type MallProduct, type TopupPackage } from "./schemas/mall.ts";

// ───────────────────────────── phase 7: Item Mall and top-up data (GAME_SPEC 3.5, 3.6, 11) ─────────────────────────────

/** Items sold only in the Item Mall (EXP elixir, outfits, mounts) are appended to items.json by loadGameData. */
export function mallItems(): ItemDef[] {
  return ItemsFile.parse(mallItemsJson);
}

/** shop.json (Item Mall catalog) and topup.json (real-money packages), parsed and indexed. */
export function loadMallData() {
  const shop = ShopFile.parse(shopJson);
  const topup = TopupFile.parse(topupJson);
  return {
    shop,
    productById: new Map<string, MallProduct>(shop.products.map((p) => [p.id, p])),
    topup,
    packageById: new Map<string, TopupPackage>(topup.packages.map((p) => [p.id, p])),
  };
}
export type MallData = ReturnType<typeof loadMallData>;

/** Cross-file checks, run by loadGameData so a typo fails at server start. */
export function validateMallData(m: MallData, ctx: { itemIds: ReadonlySet<string> }): string[] {
  const errors: string[] = [];
  const categories = new Set(m.shop.categories.map((c) => c.id));
  if (m.productById.size !== m.shop.products.length) errors.push("shop: duplicate product ids");
  if (m.packageById.size !== m.topup.packages.length) errors.push("topup: duplicate package ids");
  for (const p of m.shop.products) {
    if (!categories.has(p.category)) errors.push(`shop ${p.id}: unknown category ${p.category}`);
    if (p.effect.kind === "item" && !ctx.itemIds.has(p.effect.itemId))
      errors.push(`shop ${p.id}: unknown item ${p.effect.itemId}`);
    if (p.effect.kind !== "item" && !p.name) errors.push(`shop ${p.id}: non-item products need a name`);
    if (p.availableFrom && p.availableUntil && Date.parse(p.availableFrom) >= Date.parse(p.availableUntil))
      errors.push(`shop ${p.id}: empty sale window`);
  }
  for (const k of m.topup.packages) {
    if (k.kind === "monthly" && !k.monthly) errors.push(`topup ${k.id}: monthly package needs "monthly"`);
    if (k.kind === "jade" && k.jade <= 0) errors.push(`topup ${k.id}: jade package grants no jade`);
  }
  return errors;
}
