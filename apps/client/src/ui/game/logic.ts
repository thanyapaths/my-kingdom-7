import {
  EQUIP_SLOTS,
  GRADES,
  type DropFilter,
  type EquipSlot,
  type ItemOptionsData,
  type Grade,
  type ItemDef,
  type Locale,
  type RateEvent,
  type RateKey,
} from "@mk7/shared";
import { PHASE5_FOLLOWER_ERRORS } from "./followerErrors.ts"; // phase 5: followers
import { PHASE6_COURT_ERRORS } from "./courtErrors.ts"; // phase 6: court
import { PHASE7_MALL_ERRORS } from "./mallErrors.ts"; // phase 7: Item Mall

// ───────────── server → client payloads (mirrors apps/game-server WorldRoom / store) ─────────────

export interface MeMsg {
  id: string;
  level: number;
  exp: number;
  expToNext: number;
  qi: number;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  stats: Record<string, number>;
  /** Movement speed in m/s (prediction uses it). */
  speed?: number;
  /** Movement speed relative to the base walk speed (1.4 = +40% from AGI, stance, buffs and the mount). */
  speedMul?: number;
  /** Item def id of the ridden mount; null on foot. */
  mount?: string | null;
  dead: boolean;
  /** Epoch ms when respawn becomes possible; 0 while alive. */
  respawnAt: number;
}

export interface InvItem {
  id: string;
  itemDefId: string;
  qty: number;
  grade: string;
  enhance: number;
  location: "bag" | "equip" | "overflow" | "bank" | "market" | "buyback";
  slot: number | null;
  equipSlot: string | null;
  expiresAt: string | null;
  // phase 5: equipment (InventoryEquipmentFields in @mk7/shared; optional so older fixtures still type-check)
  enhanceFailStack?: number;
  options?: ItemOptionsData | null;
  craftedBy?: string | null;
}

export interface InventoryMsg {
  silver: number;
  bagSize: number;
  items: InvItem[];
  dropFilter: DropFilter;
}

export interface LootMsg {
  silver: number;
  items: { itemDefId: string; qty: number; to: "bag" | "overflow" | "converted" }[];
}

export interface GainMsg {
  exp: number;
  qi: number;
  levelsGained: number;
  level: number;
}

export interface ErrorMsg {
  code: string;
}

// ───────────── pure helpers ─────────────

const DAY_MS = 86_400_000;

export function toGrade(g: string | undefined): Grade {
  return (GRADES as readonly string[]).includes(g ?? "") ? (g as Grade) : "white";
}

/** Blue and above get the "rare drop" treatment (GAME_SPEC 3.8: pop-up for rare items). */
export function isRare(grade: string): boolean {
  return GRADES.indexOf(toGrade(grade)) >= GRADES.indexOf("blue");
}

/** "+40%" style text for a movement speed multiplier (1.4 → "+40%", 1 → "+0%"). */
export function speedBonusText(mul: number): string {
  const pct = Math.round((mul - 1) * 100);
  return `${pct >= 0 ? "+" : "−"}${Math.abs(pct)}%`;
}

export function itemName(def: ItemDef | undefined, itemDefId: string, locale: Locale): string {
  return def ? def.name[locale] : itemDefId;
}

/** What double-click / Enter does to a bag item. */
export function bagAction(def: ItemDef | undefined): "equip" | "use" | null {
  if (!def) return null;
  if ((def.type === "weapon" || def.type === "armor") && def.slot) return "equip";
  if (def.use || def.mount) return "use";
  return null;
}

/**
 * Lay bag items out on a grid of `bagSize` cells by their slot number. Items with a missing, out-of-range
 * or duplicate slot fall into the first free cell so nothing is ever hidden; truly excess items are
 * returned separately.
 */
export function bagLayout<T extends Pick<InvItem, "location" | "slot">>(
  items: readonly T[],
  bagSize: number,
): { cells: (T | null)[]; extra: T[] } {
  const size = Math.max(0, Math.floor(bagSize));
  const cells: (T | null)[] = Array.from({ length: size }, () => null);
  const loose: T[] = [];
  for (const it of items) {
    if (it.location !== "bag") continue;
    const s = it.slot;
    if (s !== null && Number.isInteger(s) && s >= 0 && s < size && cells[s] === null) cells[s] = it;
    else loose.push(it);
  }
  const extra: T[] = [];
  for (const it of loose) {
    const free = cells.indexOf(null);
    if (free === -1) extra.push(it);
    else cells[free] = it;
  }
  return { cells, extra };
}

export function freeBagCells(items: readonly Pick<InvItem, "location" | "slot">[], bagSize: number): number {
  const { cells, extra } = bagLayout(items, bagSize);
  return extra.length ? 0 : cells.filter((c) => c === null).length;
}

export function equipLayout<T extends Pick<InvItem, "location" | "equipSlot">>(
  items: readonly T[],
): Record<EquipSlot, T | null> {
  const out = Object.fromEntries(EQUIP_SLOTS.map((s) => [s, null])) as Record<EquipSlot, T | null>;
  for (const it of items) {
    if (it.location !== "equip" || !it.equipSlot) continue;
    if ((EQUIP_SLOTS as readonly string[]).includes(it.equipSlot)) out[it.equipSlot as EquipSlot] = it;
  }
  return out;
}

/** Whole days left before an overflow item expires; partial days round up, expired → 0. */
export function overflowDaysLeft(expiresAt: string | null, now: number): number | null {
  if (!expiresAt) return null;
  const end = Date.parse(expiresAt);
  if (Number.isNaN(end)) return null;
  return Math.max(0, Math.ceil((end - now) / DAY_MS));
}

/** Label key for an overflow countdown (singular/plural and "expires today"). */
export function daysLeftKey(days: number): "inv.expiresToday" | "inv.dayLeft" | "inv.daysLeft" {
  return days <= 0 ? "inv.expiresToday" : days === 1 ? "inv.dayLeft" : "inv.daysLeft";
}

/** Overflow entries, soonest-to-expire first. */
export function overflowItems<T extends Pick<InvItem, "location" | "expiresAt">>(items: readonly T[]): T[] {
  return items
    .filter((i) => i.location === "overflow")
    .sort(
      (a, b) => (Date.parse(a.expiresAt ?? "") || Infinity) - (Date.parse(b.expiresAt ?? "") || Infinity),
    );
}

/** Seconds (rounded up) until `at`; never negative. */
export function secondsUntil(at: number, now: number): number {
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/** Fill fraction for a bar, 0–1 (a zero/invalid max reads as empty). */
export function barFraction(cur: number, max: number): number {
  if (!(max > 0) || !Number.isFinite(cur)) return 0;
  return Math.min(1, Math.max(0, cur / max));
}

/** Phase 3 server error codes with their own text (anything else falls back to the generic message). */
export const PHASE3_ERRORS = [
  "stance_cooldown",
  "not_sellable",
  "not_your_instance",
  "not_in_buyback", // NPC shop buy-back
  "nothing_to_sell",
  "already_in_instance",
  "already_in_school",
  "already_known",
  "dead",
  "in_combat",
  "main_path_first",
  "max_level",
  "max_tier",
  "meridian_full",
  "needs_scripture_set",
  "no_reset_scroll",
  "no_resignation_letter",
  "no_school",
  "no_trial_skill",
  "not_a_shop",
  "not_enough_mp",
  "not_enough_points",
  "not_enough_qi",
  "not_enough_silver",
  "not_graduated",
  "not_in_instance",
  "not_in_trial_ground",
  "not_recruit",
  "not_scripture",
  "not_sold_here",
  "nothing_to_allocate",
  "nothing_to_reset",
  "out_of_range",
  "passive_skill",
  "path_already_chosen",
  "quest_incomplete",
  "quest_not_active",
  "quest_taken",
  "quest_unavailable",
  "same_path",
  "shop_locked",
  "skill_cooldown",
  "skill_locked",
  "stunned",
  "too_far",
  "trial_area_only",
  "trial_incomplete",
  "unknown_meridian",
  "unknown_npc",
  "unknown_path",
  "unknown_school",
  "unknown_skill",
  "unknown_zone",
  "wrong_path",
  "insufficient_funds",
  "no_target",
  "meridian_level",
  "path_level",
] as const;

/** Phase 5: equipment server error codes (enhance, craft, refine, dismantle, professions). */
export const PHASE5_EQUIPMENT_ERRORS = [
  "no_forge",
  "max_enhance",
  "no_enhance_stone",
  "no_talisman",
  "unknown_profession",
  "profession_known",
  "profession_limit",
  "unknown_recipe",
  "recipe_known",
  "recipe_not_known",
  "no_profession",
  "no_recipe_scroll",
  "craft_level_too_low",
  "siege_school_only",
  "not_a_catalyst",
  "catalyst_wrong_slot",
  "not_enough_materials",
  "no_catalyst",
  "no_options",
  "bad_locks",
  "all_locked",
  "no_refine_stone",
  "no_option_seal",
] as const;

/** Phase 4 (loyal-guard bot, offline camp) server error codes. */
export const PHASE4_ERRORS = [
  "bad_hunt_radius",
  "unknown_monster",
  "too_many_skills",
  "bot_no_settings",
  "bot_not_here",
  "bot_no_time",
  "bot_purchase_limit",
  "bot_time_full",
  "nothing_to_claim",
] as const;

const KNOWN_ERRORS = new Set<string>([
  "not_in_bag",
  "not_equipment",
  "level_too_low",
  "empty_slot",
  "bag_full",
  "not_enough",
  "not_usable",
  "cooldown",
  "no_path",
  "bad_target",
  "cannot_respawn",
  "server_error",
  ...PHASE3_ERRORS,
  ...PHASE4_ERRORS,
  ...PHASE5_EQUIPMENT_ERRORS,
  ...PHASE5_FOLLOWER_ERRORS, // phase 5: followers
  ...PHASE6_COURT_ERRORS, // phase 6: court
  ...PHASE7_MALL_ERRORS, // phase 7: Item Mall
]);

/** Translation key for a game-server error code; unknown codes map to a generic message. */
export function gameErrorKey(code: string): string {
  return KNOWN_ERRORS.has(code) ? `gerr.${code}` : "gerr.unknown";
}

export function formatNumber(n: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === "th" ? "th-TH" : "en-US", { maximumFractionDigits: 0 }).format(n);
}

/** Multiplier for display: 2 → "2", 1.5 → "1.5". */
export function formatMultiplier(m: number): string {
  return String(Math.round(m * 100) / 100);
}

/** Remaining time split into the largest two units, for "2d 3h" / "3h 5m" / "4m" style labels. */
export function remainingParts(ms: number): {
  key: "time.dh" | "time.hm" | "time.m";
  vars: Record<string, number>;
} {
  const totalMin = Math.max(0, Math.ceil(ms / 60_000));
  const d = Math.floor(totalMin / 1440);
  const hh = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return { key: "time.dh", vars: { d, h: hh } };
  if (hh > 0) return { key: "time.hm", vars: { h: hh, m } };
  return { key: "time.m", vars: { m: Math.max(1, m) } };
}

/** Events still running at `now`, the one ending soonest first. */
export function activeRateEvents(events: readonly RateEvent[], now: number): RateEvent[] {
  return events
    .filter((e) => Date.parse(e.end) > now && Date.parse(e.start) <= now)
    .sort((a, b) => Date.parse(a.end) - Date.parse(b.end));
}

/** Multipliers worth showing (≠ 1), in a stable order. */
export function eventMultipliers(e: Pick<RateEvent, "multipliers">): [RateKey, number][] {
  return (Object.entries(e.multipliers) as [RateKey, number | undefined][])
    .filter((kv): kv is [RateKey, number] => typeof kv[1] === "number" && kv[1] !== 1)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export type ToastKind = "silver" | "item" | "gain" | "level" | "error" | "info";
export interface ToastSpec {
  kind: ToastKind;
  key: string;
  vars: Record<string, string | number>;
  grade?: Grade;
  rare?: boolean;
  /** Item the toast is about: shown with its icon. */
  itemId?: string;
}

/** Turn a loot result into toast descriptors (text is resolved later with t()). */
export function lootToasts(
  loot: LootMsg,
  lookup: (id: string) => ItemDef | undefined,
  locale: Locale,
): ToastSpec[] {
  const out: ToastSpec[] = [];
  if (loot.silver > 0)
    out.push({ kind: "silver", key: "loot.silver", vars: { n: formatNumber(loot.silver, locale) } });
  for (const it of loot.items) {
    const def = lookup(it.itemDefId);
    const grade = toGrade(def?.grade);
    const key =
      it.to === "overflow" ? "loot.toOverflow" : it.to === "converted" ? "loot.converted" : "loot.item";
    out.push({
      kind: "item",
      key,
      vars: { name: itemName(def, it.itemDefId, locale), qty: it.qty },
      itemId: it.itemDefId,
      grade,
      rare: isRare(grade),
    });
  }
  return out;
}

export function gainToasts(g: GainMsg, locale: Locale): ToastSpec[] {
  const out: ToastSpec[] = [];
  if (g.exp > 0 && g.qi > 0)
    out.push({
      kind: "gain",
      key: "gain.expQi",
      vars: { exp: formatNumber(g.exp, locale), qi: formatNumber(g.qi, locale) },
    });
  else if (g.exp > 0) out.push({ kind: "gain", key: "gain.exp", vars: { exp: formatNumber(g.exp, locale) } });
  else if (g.qi > 0) out.push({ kind: "gain", key: "gain.qi", vars: { qi: formatNumber(g.qi, locale) } });
  if (g.levelsGained > 0)
    out.push({ kind: "level", key: "gain.levelUp", vars: { level: g.level }, rare: true });
  return out;
}

/** Item stats in display order; zero/absent stats are skipped. */
export function itemStatLines(def: ItemDef): [string, number][] {
  const s = def.baseStats ?? {};
  return (["atk", "matk", "def", "mdef"] as const).flatMap((k) =>
    s[k] ? [[k, s[k]] as [string, number]] : [],
  );
}
