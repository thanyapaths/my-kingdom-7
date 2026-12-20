import { gameData } from "@mk7/shared";
import { h } from "../dom.ts";

/**
 * Item → icon from game-icons.net (CC BY 3.0, see public/assets/CREDITS.md). The SVGs live in
 * public/assets/icons/items/<icon>.svg, named after the game-icons icon they were taken from.
 * Items without their own entry fall back by equipment slot, then by item type.
 */
export const ITEM_ICONS: Readonly<Record<string, string>> = {
  wooden_sword: "wood-club",
  training_spear: "spear-hook",
  training_crossbow: "crossbow",
  paper_fan: "handheld-fan",
  bronze_jian: "broadsword",
  padded_vest: "leather-vest",
  straw_sandals: "sandal",
  boar_leather_cap: "billed-cap",
  hp_potion_small: "health-potion",
  mp_potion_small: "round-potion",
  boar_hide: "animal-hide",
  wolf_fang: "fangs",
  bandit_token: "token",
  promotion_token_wood: "token",
  promotion_token_copper: "token",
  promotion_token_silver: "token",
  promotion_token_gold: "token",
  complete_scripture_set: "book-pile",
  school_resignation_letter: "love-letter",
  stat_reset_scroll: "tied-scroll",
  iron_ore: "stone-pile",
  hardwood: "log",
  hemp_cloth: "rolled-cloth",
  crystal_shard: "crystal-growth",
  fine_steel: "crystal-bars",
  option_fragment: "gems",
  enhance_stone_low: "rune-stone",
  enhance_stone_mid: "rune-stone",
  enhance_stone_high: "rune-stone",
  refine_stone: "stone-block",
  talisman_protection: "checked-shield",
  talisman_fortune: "clover",
  option_lock: "padlock",
  catalyst_crit: "fizzing-flask",
  catalyst_str: "bubbling-flask",
  catalyst_vit: "round-bottom-flask",
  catalyst_atk: "fizzing-flask",
  recipe_crescent_glaive: "scroll-quill",
  recipe_ganjiang: "scroll-quill",
  recipe_moye: "scroll-quill",
  iron_jian: "broadsword",
  iron_spear: "barbed-spear",
  crescent_glaive: "glaive",
  qin_crossbow: "crossbow",
  crane_feather_fan: "feather",
  ganjiang_sword: "ancient-sword",
  moye_sword: "ancient-sword",
  lamellar_armor: "chest-armor",
  iron_helmet: "brutal-helm",
  traveler_boots: "leather-boot",
  bronze_ring: "diamond-ring",
  officer_seal: "stamper",
  battering_ram_kit: "trojan-horse",
  material_sword_steel: "crystal-bars",
  material_bow_feather: "two-feathers",
  material_war_horn: "hunting-horn",
  material_spear_shaft: "log",
  material_bridle: "horseshoe",
  material_medicine_manual: "open-book",
  line_change_manual: "open-book",
  wound_salve: "health-potion",
  growth_tonic: "standing-potion",
  recruit_notice: "scroll-unfurled",
  summon_ticket: "ticket",
  heaven_summon_ticket: "ticket",
  general_exp_manual: "book-cover",
  soul_r: "soul",
  soul_sr: "soul",
  soul_ssr: "soul",
  soul_ur: "soul",
  soul_usr: "soul",
  imperial_bestowed_jian: "sparkling-sabre",
  exp_elixir: "magic-potion",
  outfit_crimson_hanfu: "kimono",
  skin_cloud_pattern_blade: "cloud-ring",
  mount_ferghana_horse: "horse-head",
  mount_camp_horse: "horse-head",
  exp_boost_x2: "magic-potion",
  exp_boost_x5: "magic-potion",
  exp_boost_x10: "magic-potion",
};

const BY_SLOT: Readonly<Record<string, string>> = {
  helmet: "brutal-helm",
  boots: "leather-boot",
  accessory: "diamond-ring",
  seal: "stamper",
  armor: "chest-armor",
  weapon: "broadsword",
};

const BY_TYPE: Readonly<Record<string, string>> = {
  weapon: "broadsword",
  armor: "chest-armor",
  consumable: "health-potion",
  material: "stone-pile",
  special: "tied-scroll",
  scripture: "scroll-unfurled",
};

/** game-icons name for an item id (scripture items are "scripture:<skillId>"). */
export function itemIconName(itemDefId: string): string {
  if (itemDefId in ITEM_ICONS) return ITEM_ICONS[itemDefId]!;
  if (itemDefId.startsWith("scripture:")) return BY_TYPE.scripture!;
  const def = gameData().itemById.get(itemDefId);
  if (def?.mount) return "horse-head";
  if (def?.use?.expBoost) return "magic-potion";
  if (def?.slot && def.slot in BY_SLOT) return BY_SLOT[def.slot]!;
  return BY_TYPE[def?.type ?? ""] ?? BY_TYPE.special!;
}

export function itemIconUrl(itemDefId: string): string {
  return `assets/icons/items/${itemIconName(itemDefId)}.svg`;
}

/** Icon element for an item, tinted by its grade colour through CSS (data-grade). */
export function itemIcon(itemDefId: string, cls = "", grade?: string): HTMLElement {
  const el = h("span", { class: `gui-item-icon ${cls}`.trim(), "aria-hidden": "true" });
  el.style.setProperty("--icon", `url("${itemIconUrl(itemDefId)}")`);
  if (grade) el.dataset.grade = grade;
  return el;
}

/** Mall effects that are not items get an icon of their own. */
const EFFECT_ICONS: Readonly<Record<string, string>> = {
  bot_seconds: "hourglass",
  camp_manual: "camping-tent",
  barracks_expand: "barracks-tent",
  bag_slots: "knapsack",
};

/** Icon for an Item Mall product: the item it gives, or its effect. */
export function productIcon(effect: { kind: string; itemId?: string }, cls = ""): HTMLElement {
  if (effect.kind === "item" && effect.itemId) return itemIcon(effect.itemId, cls);
  const el = h("span", { class: `gui-item-icon ${cls}`.trim(), "aria-hidden": "true" });
  el.style.setProperty("--icon", `url("assets/icons/items/${EFFECT_ICONS[effect.kind] ?? "coins"}.svg")`);
  return el;
}

/** A general (summon results, the summon-point shop), tinted by rarity through CSS (data-rarity). */
export function generalIcon(rarity: string, cls = ""): HTMLElement {
  const el = h("span", { class: `gui-item-icon ${cls}`.trim(), "aria-hidden": "true" });
  el.style.setProperty("--icon", 'url("assets/icons/items/swordman.svg")');
  el.dataset.rarity = rarity;
  return el;
}
