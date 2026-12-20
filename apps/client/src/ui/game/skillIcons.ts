import { skillDef } from "./progression.ts";
import { h } from "../dom.ts";

/**
 * Player skill → icon from game-icons.net (CC BY 3.0, see public/assets/CREDITS.md). The SVGs live in
 * public/assets/icons/skills/<skillId>.svg; the value is the game-icons name they were taken from.
 */
export const SKILL_ICONS: Readonly<Record<string, string>> = {
  recruit_basic_slash: "sword-slice",
  recruit_guard: "checked-shield",
  recruit_forced_march: "boot-prints",
  recruit_bandage: "bandage-roll",
  recruit_whirlwind: "spinning-sword",
  strategist_banner_drum: "drum",
  strategist_pincer: "pincers",
  strategist_feint: "fencer",
  mohist_repeater: "crossbow",
  mohist_bulwark: "bordered-shield",
  mohist_caltrops: "caltrops",
  taoist_thunder_talisman: "lightning-tear",
  taoist_star_reading: "star-swirl",
  taoist_mist_step: "fog",
  confucian_rites_of_healing: "healing",
  confucian_virtue_ward: "aura",
  confucian_admonish: "scroll-unfurled",
  legalist_edict_of_iron: "gavel",
  legalist_five_punishments: "whip",
  legalist_shackle: "manacles",
  assassin_shadow_stab: "backstab",
  assassin_smoke_veil: "smoke-bomb",
  assassin_vein_cut: "bleeding-wound",
  deva_heaven_canopy: "heraldic-sun",
  deva_nine_lamps: "candle-light",
  naga_wave_palm: "big-wave",
  naga_whirlpool: "whirlwind",
  yaksha_night_shadow: "hooded-assassin",
  yaksha_gate_claw: "claw-slashes",
  gandharva_soul_lute: "lyre",
  gandharva_cold_flute: "flute",
  asura_thousand_arms: "master-of-arms",
  asura_sky_fury: "fire-ring",
  garuda_golden_wing: "feathered-wing",
  garuda_naga_slayer: "eagle-emblem",
  kinnara_moon_dance: "moon-orbit",
  kinnara_seven_shadows: "two-shadows",
  mahoraga_stone_scales: "scale-mail",
  mahoraga_earth_venom: "snake-bite",
  celestial_pageant: "sparkles",
};

/** Icon tint by what the skill hits: enemies red, areas purple, self buffs/heals jade. */
export function skillTone(skillId: string): "enemy" | "area" | "self" {
  const target = skillDef(skillId)?.target ?? "";
  if (target.startsWith("aoe")) return "area";
  return target === "enemy" ? "enemy" : "self";
}

/** Icon element for a skill (empty span when the skill has no icon yet). */
export function skillIcon(skillId: string | null, cls = ""): HTMLElement {
  const el = h("span", { class: `gui-skill-icon ${cls}`.trim(), "aria-hidden": "true" });
  setSkillIcon(el, skillId);
  return el;
}

export function setSkillIcon(el: HTMLElement, skillId: string | null) {
  const has = !!skillId && skillId in SKILL_ICONS;
  el.hidden = !has;
  el.dataset.tone = has ? skillTone(skillId!) : "";
  el.style.setProperty("--icon", has ? `url("assets/icons/skills/${skillId}.svg")` : "none");
}
