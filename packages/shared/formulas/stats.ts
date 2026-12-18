import type { StatBlock } from "../schemas/data.ts";
import type { ItemStats, StatsFile } from "../schemas/game.ts";

export interface DerivedStats {
  maxHp: number;
  maxMp: number;
  atk: number;
  matk: number;
  def: number;
  mdef: number;
  hit: number;
  eva: number;
  crit: number;
  /** Multiplier on base walk speed from AGI. */
  speedMul: number;
}

/** Flat and percentage bonuses from gear, meridians, stances and buffs. */
export interface StatBonuses {
  flat: Partial<Record<keyof StatBlock | "hp" | "mp" | "atk" | "matk" | "def" | "mdef" | "crit", number>>;
  percent: Partial<Record<"hp" | "mp" | "atk" | "matk" | "def", number>>;
}

export function emptyBonuses(): StatBonuses {
  return { flat: {}, percent: {} };
}

function lin(coef: Record<string, number>, vars: Record<string, number>): number {
  let v = coef.base ?? 0;
  for (const [k, c] of Object.entries(coef)) if (k !== "base") v += c * (vars[k] ?? 0);
  return v;
}

/** GAME_SPEC 4.1 — primary stats (STR/AGI/INT/VIT/SPI) → secondary stats. Coefficients live in stats.json. */
export function deriveStats(
  base: StatBlock,
  level: number,
  cfg: StatsFile,
  gear: ItemStats[] = [],
  bonuses: StatBonuses = emptyBonuses(),
): DerivedStats {
  const f = bonuses.flat;
  const p = bonuses.percent;
  const prim = {
    str: base.str + (f.str ?? 0),
    agi: base.agi + (f.agi ?? 0),
    int: base.int + (f.int ?? 0),
    vit: base.vit + (f.vit ?? 0),
    spi: base.spi + (f.spi ?? 0),
    level,
  };
  const gearSum = (k: keyof ItemStats) => gear.reduce((s, g) => s + (g[k] ?? 0), 0);
  const d = cfg.derived;
  const pct = (v: number, k: keyof StatBonuses["percent"]) => v * (1 + (p[k] ?? 0));
  return {
    maxHp: Math.round(pct(lin(d.hp, prim) + (f.hp ?? 0), "hp")),
    maxMp: Math.round(pct(lin(d.mp, prim) + (f.mp ?? 0), "mp")),
    atk: Math.round(pct(lin(d.atk, prim) + gearSum("atk") + (f.atk ?? 0), "atk")),
    matk: Math.round(pct(lin(d.matk, prim) + gearSum("matk") + (f.matk ?? 0), "matk")),
    def: Math.round(pct(lin(d.def, prim) + gearSum("def") + (f.def ?? 0), "def")),
    mdef: Math.round(lin(d.mdef, prim) + gearSum("mdef") + (f.mdef ?? 0)),
    hit: lin(d.hit, prim),
    eva: lin(d.eva, prim),
    crit: lin(d.crit, prim) + (f.crit ?? 0),
    speedMul: 1 + Math.min(cfg.speed.maxBonus, prim.agi * cfg.speed.agiBonusPerPoint),
  };
}

/** Points available to spend: (level − 1) × perLevel minus what is already allocated above the starting stats. */
export function unspentStatPoints(
  stats: StatBlock,
  starting: StatBlock,
  level: number,
  perLevel: number,
): number {
  const spent = (Object.keys(starting) as (keyof StatBlock)[]).reduce(
    (s, k) => s + (stats[k] - starting[k]),
    0,
  );
  return (level - 1) * perLevel - spent;
}
