import followersJson from "./data/followers.json" with { type: "json" };
import mercClassesJson from "./data/mercenary_classes.json" with { type: "json" };
import mercTraitsJson from "./data/mercenary_traits.json" with { type: "json" };
import recruitJson from "./data/recruit_config.json" with { type: "json" };
import generalsJson from "./data/generals.json" with { type: "json" };
import generalLoreJson from "./data/general_lore.json" with { type: "json" };
import generalStarsJson from "./data/general_stars.json" with { type: "json" };
import bondsJson from "./data/bonds.json" with { type: "json" };
import bannersJson from "./data/gacha_banners.json" with { type: "json" };
import followerSkillsJson from "./data/follower_skills.json" with { type: "json" };
import followerItemsJson from "./data/follower_items.json" with { type: "json" };
import followerDropsJson from "./data/follower_drops.json" with { type: "json" };
import {
  BondsFile,
  FollowerDropsFile,
  FollowerItemsFile,
  FollowersFile,
  FollowerSkillsFile,
  GachaBannersFile,
  GeneralLoreFile,
  GeneralsFile,
  GeneralStarsFile,
  MercClassesFile,
  MercTraitsFile,
  RARITIES,
  RecruitConfigFile,
  type GeneralDef,
  type GeneralLoreDef,
  type MercClassDef,
} from "./schemas/followers.ts";
import type { DropTablesFile, ItemDef, MonsterDef } from "./schemas/game.ts";

/** Follower items (tokens, materials, souls, manuals) are appended to items.json by loadGameData. */
export function followerItems(): ItemDef[] {
  return FollowerItemsFile.parse(followerItemsJson);
}

/**
 * Follower drops (follower_drops.json, server side only) are merged into the monster drop tables, so one kill is
 * still one loot roll and one transaction. "*" entries go to every table of monsters at or above minMonsterLevel.
 */
export function mergeFollowerDrops(tables: DropTablesFile, monsters: MonsterDef[]): DropTablesFile {
  const drops = FollowerDropsFile.parse(followerDropsJson);
  const levelByTable = new Map<string, number>();
  for (const m of monsters)
    if (m.dropTable) levelByTable.set(m.dropTable, Math.max(levelByTable.get(m.dropTable) ?? 0, m.level));
  for (const d of drops) {
    const targets =
      d.table === "*"
        ? [...levelByTable].filter(([, lv]) => lv >= d.minMonsterLevel).map(([id]) => id)
        : [d.table];
    for (const id of targets)
      tables.tables[id]?.items.push({ itemId: d.itemId, chance: d.chance, min: d.min, max: d.max });
  }
  return tables;
}

/** Every follower data file, parsed and indexed (GAME_SPEC 5, 11). */
export function loadFollowerData() {
  const merc = MercClassesFile.parse(mercClassesJson);
  const generals = GeneralsFile.parse(generalsJson);
  const skills = FollowerSkillsFile.parse(followerSkillsJson);
  const banners = GachaBannersFile.parse(bannersJson);
  const lore = GeneralLoreFile.parse(generalLoreJson);
  return {
    config: FollowersFile.parse(followersJson),
    merc,
    classById: new Map<string, MercClassDef>(merc.classes.map((c) => [c.id, c])),
    traits: MercTraitsFile.parse(mercTraitsJson),
    recruit: RecruitConfigFile.parse(recruitJson),
    generals,
    generalById: new Map<string, GeneralDef>(generals.map((g) => [g.id, g])),
    lore,
    loreById: new Map<string, GeneralLoreDef>(lore.map((l) => [l.id, l])),
    stars: GeneralStarsFile.parse(generalStarsJson),
    bonds: BondsFile.parse(bondsJson),
    gacha: banners,
    skills,
    skillById: new Map(skills.map((s) => [s.id, s])),
  };
}
export type FollowerData = ReturnType<typeof loadFollowerData>;

/** Cross-file checks, run by loadGameData so a typo fails at server start (GAME_SPEC 11). */
export function validateFollowerData(
  f: FollowerData,
  ctx: { itemIds: Set<string>; zoneIds: Set<string>; npcIds: Set<string> },
): string[] {
  const errors: string[] = [];
  const need = (ok: boolean, msg: string) => ok || errors.push(msg);
  const item = (id: string, where: string) => need(ctx.itemIds.has(id), `${where}: unknown item ${id}`);

  // Promotion tree: one tier-1 root, parents one tier below, tiers 3–4 with exactly one child.
  const roots = f.merc.classes.filter((c) => c.parent === null);
  need(roots.length === 1 && roots[0]!.tier === 1, "mercenary_classes: exactly one tier-1 root");
  for (const c of f.merc.classes) {
    need(f.skillById.has(c.skill), `class ${c.id}: unknown skill ${c.skill}`);
    if (c.parent) {
      const p = f.classById.get(c.parent);
      need(!!p && p.tier === c.tier - 1, `class ${c.id}: parent must be one tier below`);
      need(c.line !== null && (p?.line === null || p?.line === c.line), `class ${c.id}: line mismatch`);
    }
    const children = f.merc.classes.filter((x) => x.parent === c.id);
    const tier = f.merc.tiers.find((t) => t.tier === c.tier);
    if (c.tier < 5) need(children.length > 0, `class ${c.id}: no promotion`);
    if (tier?.promotion && !tier.promotion.choose)
      need(children.length === 1, `class ${c.id}: a no-choice promotion needs exactly one child`);
    if (c.tier === 5) need(children.length === 0, `class ${c.id}: tier 5 is the last tier`);
  }
  for (const t of f.merc.tiers) {
    need(t.minLevel <= t.maxLevel, `tier ${t.tier}: level range`);
    if (t.promotion) item(t.promotion.tokenItemId, `tier ${t.tier}`);
    need((t.tier === 5) === (t.promotion === null), `tier ${t.tier}: only tier 5 has no promotion`);
  }
  for (const id of Object.values(f.merc.lineMaterials)) item(id, "lineMaterials");
  item(f.merc.lineChangeItemId, "lineChangeItemId");
  item(f.merc.growth.tonicItemId, "growth tonic");
  item(f.recruit.refreshItemId, "recruit refresh item");
  item(f.config.injury.healItemId, "injury heal item");
  item(f.stars.expManualItemId, "exp manual");
  for (const r of RARITIES) item(f.stars.soulItemByRarity[r], `soul ${r}`);
  need(
    f.recruit.origins.some((o) => o.regionId === f.recruit.defaultRegionId),
    "recruit: unknown default region",
  );
  for (const tr of f.traits)
    for (const x of tr.excludes)
      need(
        f.traits.some((t) => t.id === x),
        `trait ${tr.id}: unknown exclude ${x}`,
      );

  // Generals: historical people, plus the gods and Journey to the West characters (each with its historicity in
  // general_lore.json), unique ids, known skills; bonds/banners reference them.
  for (const g of f.generals)
    for (const s of g.skills) need(f.skillById.has(s), `general ${g.id}: unknown skill ${s}`);
  for (const g of f.generals) need(f.loreById.has(g.id), `general ${g.id}: no entry in general_lore.json`);
  for (const l of f.lore) need(f.generalById.has(l.id), `general_lore ${l.id}: unknown general`);
  need(f.loreById.size === f.lore.length, "general_lore: duplicate id");
  for (const b of f.bonds) {
    need(b.min <= b.members.length, `bond ${b.id}: min above member count`);
    for (const m of b.members) need(f.generalById.has(m), `bond ${b.id}: unknown general ${m}`);
  }
  for (const b of f.gacha.banners) {
    const sum = RARITIES.reduce((s, r) => s + b.rates[r], 0);
    need(Math.abs(sum - 1) < 1e-9, `banner ${b.id}: rates sum to ${sum}, not 1`);
    need(b.pity.ssr < b.pity.ur, `banner ${b.id}: SSR pity must come before UR pity`);
    if (b.pity.usr !== undefined) {
      need(b.pity.ur < b.pity.usr, `banner ${b.id}: UR pity must come before USR pity`);
      need(b.rates.USR > 0, `banner ${b.id}: a USR pity tier needs a USR rate`);
    }
    if (b.pity.sr !== undefined)
      need(b.pity.sr < b.pity.ssr, `banner ${b.id}: SR pity must come before SSR pity`);
    for (const g of [...b.pool, ...(b.rateUp?.generals ?? [])])
      need(f.generalById.has(g), `banner ${b.id}: unknown general ${g}`);
    item(b.ticketItemId, `banner ${b.id}`);
    // Every rarity the banner can give (a base rate, or a pity tier that forces it) needs a general.
    const gives = (r: (typeof RARITIES)[number]) =>
      b.rates[r] > 0 || r === "UR" || (r === "USR" && b.pity.usr !== undefined);
    for (const r of RARITIES.filter(gives))
      need(
        f.generals.some((g) => g.rarity === r && (b.pool.length === 0 || b.pool.includes(g.id))),
        `banner ${b.id}: no ${r} general in the pool`,
      );
  }
  for (const o of f.gacha.shop) {
    if (o.kind === "item") need(!!o.itemId && ctx.itemIds.has(o.itemId), `shop ${o.id}: unknown item`);
    else need(!!o.rarity, `shop ${o.id}: general offer needs a rarity`);
  }
  for (const p of f.config.placements) {
    need(ctx.zoneIds.has(p.zoneId), `follower npc placement: unknown zone ${p.zoneId}`);
    need(
      f.config.npcs.some((n) => n.id === p.npcId),
      `follower npc placement: unknown npc ${p.npcId}`,
    );
  }
  for (const n of f.config.npcs) need(!ctx.npcIds.has(n.id), `follower npc ${n.id} clashes with npcs.json`);
  need(f.config.barracks.start <= f.config.barracks.max, "barracks: start above max");
  for (const s of f.skills) {
    if (s.target === "enemy" || s.target === "aoe_enemy") need(!!s.multiplier, `skill ${s.id}: multiplier`);
    if (s.target === "aoe_enemy" || s.target === "buff_allies") need(!!s.radius, `skill ${s.id}: radius`);
    if (s.target === "heal_ally") need(!!s.healPercent, `skill ${s.id}: healPercent`);
    if (s.target === "buff_allies") need(!!s.buff, `skill ${s.id}: buff`);
  }
  return errors;
}
