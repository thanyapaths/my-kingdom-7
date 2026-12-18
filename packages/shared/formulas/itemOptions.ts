import type { ItemDef, ItemStats } from "../schemas/game.ts";
import type {
  EnhanceFile,
  ItemOptionsData,
  ItemOptionsFile,
  OptionDef,
  OptionLine,
  OptionSlot,
} from "../schemas/equipment.ts";
import type { Rng } from "./rng.ts";

/** Weapons and armour (helmet, boots, accessories and seals included) carry enhancement and option lines. */
export function isEquipment(def: ItemDef): boolean {
  return (def.type === "weapon" || def.type === "armor") && !!def.slot;
}

export function optionSlotOf(def: ItemDef): OptionSlot | null {
  return isEquipment(def) ? (def.slot as OptionSlot) : null;
}

/** An option's 100% value on this item: max × (1 + scalePerItemLevel × (levelReq − 1)). */
export function optionMax(opt: OptionDef, def: ItemDef, cfg: Pick<ItemOptionsFile, "scalePerItemLevel">) {
  return opt.max * (1 + cfg.scalePerItemLevel * (def.levelReq - 1));
}

/** The stored value of a line with roll fraction `roll`: whole numbers for flat stats, 0.1 for points, 0.1% else. */
export function optionValue(
  opt: OptionDef,
  def: ItemDef,
  cfg: Pick<ItemOptionsFile, "scalePerItemLevel">,
  roll: number,
): number {
  const v = optionMax(opt, def, cfg) * roll;
  if (opt.unit === "flat") return Math.max(1, Math.round(v));
  if (opt.unit === "points") return Math.max(0.1, Math.round(v * 10) / 10);
  return Math.max(0.001, Math.round(v * 1000) / 1000);
}

/** Options that may appear on this item, normal or special. */
export function optionPool(cfg: ItemOptionsFile, def: ItemDef, special: boolean): OptionDef[] {
  const slot = optionSlotOf(def);
  if (!slot) return [];
  return cfg.options.filter((o) => o.special === special && o.slots.includes(slot));
}

/** Weighted pick with a single uniform draw `u` in [0, 1). */
export function pickWeighted<T extends { weight: number }>(pool: readonly T[], u: number): T | undefined {
  const total = pool.reduce((s, o) => s + o.weight, 0);
  let x = u * total;
  for (const o of pool) {
    x -= o.weight;
    if (x < 0) return o;
  }
  return pool.at(-1);
}

/** Inverse CDF over `{count, weight}` entries sorted by count, so a larger `u` never gives fewer lines. */
export function lineCountFor(dist: readonly { count: number; weight: number }[], u: number): number {
  const sorted = [...dist].sort((a, b) => a.count - b.count);
  return pickWeighted(sorted, u)?.count ?? 0;
}

export interface LineSpec {
  count: number;
  /** The last `special` lines are special options (falls back to normal options if none fit the slot). */
  special: number;
  valueRange: readonly [number, number];
  /** Catalyst: the first line is this option (its value is still rolled). */
  fixedFirst?: string;
}

/**
 * Roll option lines. Every line draws exactly two numbers (pick, value) in order, so two rolls fed the same random
 * stream line up position by position (the dominance test in packages/shared/test/equipment.test.ts relies on it).
 * Options never repeat on one item.
 */
export function rollLines(cfg: ItemOptionsFile, def: ItemDef, spec: LineSpec, rng: Rng): OptionLine[] {
  const normal = optionPool(cfg, def, false);
  const specials = optionPool(cfg, def, true);
  const used = new Set<string>();
  const lines: OptionLine[] = [];
  const [lo, hi] = spec.valueRange;
  for (let i = 0; i < spec.count; i++) {
    const uPick = rng();
    const uValue = rng();
    const isSpecial = i >= spec.count - spec.special;
    let opt: OptionDef | undefined;
    if (i === 0 && spec.fixedFirst) opt = cfg.options.find((o) => o.id === spec.fixedFirst);
    else {
      const free = (pool: OptionDef[]) => pool.filter((o) => !used.has(o.id));
      const pool = isSpecial && free(specials).length ? free(specials) : free(normal);
      opt = pickWeighted(pool, uPick);
    }
    if (!opt) break;
    used.add(opt.id);
    const roll = lo + uValue * (hi - lo);
    lines.push({
      id: opt.id,
      value: optionValue(opt, def, cfg, roll),
      roll,
      ...(opt.special ? { special: true } : {}),
    });
  }
  return lines;
}

/**
 * Options of an equipment drop (GAME_SPEC 6.2): monsters 0–2 lines at 40–80%, bosses 1–3 at 50–90% with a low
 * chance that the last line is special. Draw order: line count, then (pick, value) per line, then the special roll.
 */
export function rollDropOptions(
  cfg: ItemOptionsFile,
  def: ItemDef,
  source: "monster" | "boss",
  rng: Rng,
): ItemOptionsData {
  const src = cfg.sources[source];
  const count = lineCountFor(src.lines, rng());
  const lines = rollLines(cfg, def, { count, special: 0, valueRange: src.valueRange }, rng);
  if (src.specialChance > 0 && lines.length > 0 && rng() < src.specialChance) {
    const specials = optionPool(cfg, def, true);
    const opt = pickWeighted(specials, rng());
    const last = lines.at(-1)!;
    if (opt)
      lines[lines.length - 1] = {
        ...last,
        id: opt.id,
        value: optionValue(opt, def, cfg, last.roll),
        special: true,
      };
  }
  return { source, lines };
}

/** Re-roll the value of one line (ขัดเกลา) inside `valueRange`; the option itself stays. */
export function rerollLine(
  cfg: ItemOptionsFile,
  def: ItemDef,
  line: OptionLine,
  valueRange: readonly [number, number],
  rng: Rng,
): OptionLine {
  const opt = cfg.options.find((o) => o.id === line.id);
  if (!opt) return line;
  const roll = valueRange[0] + rng() * (valueRange[1] - valueRange[0]);
  return { ...line, roll, value: optionValue(opt, def, cfg, roll) };
}

/**
 * Order two option sets: more lines wins; with the same number of lines, the higher total roll wins.
 * Positive when `a` is better.
 */
export function compareOptionSets(a: readonly OptionLine[], b: readonly OptionLine[]): number {
  if (a.length !== b.length) return a.length - b.length;
  const sum = (l: readonly OptionLine[]) => l.reduce((s, x) => s + x.roll, 0);
  return sum(a) - sum(b);
}

/** Flat bonuses an item adds to the character (stat keys of StatBonuses.flat). */
export type GearFlatKey =
  "str" | "agi" | "int" | "vit" | "spi" | "hp" | "mp" | "atk" | "matk" | "def" | "mdef" | "crit";

export interface GearContribution {
  /** Main stats after the enhancement bonus. */
  stats: ItemStats;
  flat: Partial<Record<GearFlatKey, number>>;
  percent: Partial<Record<"hp" | "atk" | "matk" | "def", number>>;
  qiGain: number;
  /**
   * Stored for display; their combat effect is a TODO until the simulation has the hooks
   * (life steal, cooldown reduction, troop types, path damage).
   */
  pending: Partial<Record<"lifesteal" | "cooldownReduction" | "vsCavalry" | "pathDamage", number>>;
}

/** Main stats × (1 + cumulative enhancement bonus), rounded (GAME_SPEC 6.1 "โบนัสค่าหลักสะสม"). */
export function enhancedStats(
  def: ItemDef,
  enhance: number,
  cfg: Pick<EnhanceFile, "bonusByLevel">,
): ItemStats {
  const bonus = cfg.bonusByLevel[Math.max(0, Math.min(cfg.bonusByLevel.length - 1, enhance))] ?? 0;
  const out: ItemStats = {};
  for (const [k, v] of Object.entries(def.baseStats ?? {}) as [keyof ItemStats, number | undefined][])
    if (v) out[k] = Math.round(v * (1 + bonus));
  return out;
}

/** What one equipped item adds: enhanced main stats plus its option lines. */
export function gearContribution(
  def: ItemDef,
  enhance: number,
  options: ItemOptionsData | null,
  enhanceCfg: Pick<EnhanceFile, "bonusByLevel">,
  optionById: ReadonlyMap<string, OptionDef>,
): GearContribution {
  const g: GearContribution = {
    stats: enhancedStats(def, enhance, enhanceCfg),
    flat: {},
    percent: {},
    qiGain: 0,
    pending: {},
  };
  const add = <K extends string>(rec: Partial<Record<K, number>>, k: K, v: number) =>
    (rec[k] = (rec[k] ?? 0) + v);
  for (const line of options?.lines ?? []) {
    const opt = optionById.get(line.id);
    if (!opt) continue;
    switch (opt.stat) {
      case "atkPercent":
        add(g.percent, "atk", line.value);
        add(g.percent, "matk", line.value);
        break;
      case "defPercent":
        add(g.percent, "def", line.value);
        break;
      case "hpPercent":
        add(g.percent, "hp", line.value);
        break;
      case "qiGain":
        g.qiGain += line.value;
        break;
      case "lifesteal":
      case "cooldownReduction":
      case "vsCavalry":
      case "pathDamage":
        // TODO(GAME_SPEC 6.2): apply once combat has life steal, cooldown reduction, troop types and path damage.
        add(g.pending, opt.stat, line.value);
        break;
      default:
        add(g.flat, opt.stat, line.value);
    }
  }
  return g;
}
