import ratesJson from "./data/rates.json" with { type: "json" };
import rateEventsJson from "./data/rate_events.json" with { type: "json" };
import gameConfigJson from "./data/game_config.json" with { type: "json" };
import mapsJson from "./data/maps.json" with { type: "json" };
import statsJson from "./data/stats.json" with { type: "json" };
import itemsJson from "./data/items.json" with { type: "json" };
import skillsJson from "./data/skills.json" with { type: "json" };
import schoolsJson from "./data/schools.json" with { type: "json" };
import schoolTiersJson from "./data/school_tiers.json" with { type: "json" };
import pathsJson from "./data/paths.json" with { type: "json" };
import meridiansJson from "./data/meridians.json" with { type: "json" };
import combosJson from "./data/combos.json" with { type: "json" };
import stancesJson from "./data/stances.json" with { type: "json" };
import monstersJson from "./data/monsters.json" with { type: "json" };
import dropTablesJson from "./data/drop_tables.json" with { type: "json" };
import spawnsJson from "./data/spawns.json" with { type: "json" };
import npcsJson from "./data/npcs.json" with { type: "json" };
import shopNpcJson from "./data/shop_npc.json" with { type: "json" };
import questsJson from "./data/quests.json" with { type: "json" };
import campJson from "./data/camp.json" with { type: "json" };
import botJson from "./data/bot.json" with { type: "json" };
import { GameConfigFile, MapsFile, RateEventsFile, RatesFile } from "./schemas/data.ts";
import {
  BotFile,
  CampFile,
  CombosFile,
  DropTablesFile,
  ItemsFile,
  MeridiansFile,
  MonstersFile,
  NpcsFile,
  PathsFile,
  QuestsFile,
  SchoolsFile,
  SchoolTiersFile,
  ShopNpcFile,
  SkillsFile,
  SpawnsFile,
  StancesFile,
  StatsFile,
  type ItemDef,
  SCRIPTURE_PREFIX,
} from "./schemas/game.ts";
// ── phase 5: equipment ──
import { equipmentItems, loadEquipmentData, validateEquipment } from "./equipmentData.ts";
// ── end phase 5: equipment ──
// ── phase 5: followers (GAME_SPEC 5) ──
import { followerItems, loadFollowerData, mergeFollowerDrops, validateFollowerData } from "./followerData.ts";
// ── end phase 5: followers ──
// ── phase 6: court (GAME_SPEC 7) ──
import { courtItems, loadCourtData, validateCourtData } from "./courtData.ts";
// ── end phase 6: court ──
// ── phase 7: Item Mall and top-up (GAME_SPEC 3.5, 3.6) ──
import { loadMallData, mallItems, validateMallData } from "./mallData.ts";
// ── end phase 7 ──

/**
 * Every data file is validated with its Zod schema when first loaded (GAME_SPEC 11), then cross-checked
 * so a typo in one file (an unknown item in a drop table, say) fails at server start, not mid-game.
 */
export function loadGameData() {
  const skills = SkillsFile.parse(skillsJson);
  const baseItems = ItemsFile.parse(itemsJson);
  // One scripture item per skill that is learned from scriptures (GAME_SPEC 4.4).
  const scriptureItems: ItemDef[] = skills
    .filter((s) => s.learn === "scripture")
    .map((s) => ({
      id: SCRIPTURE_PREFIX + s.id,
      name: { th: `คัมภีร์${s.name.th}`, en: `Scripture: ${s.name.en}` },
      type: "scripture",
      grade: s.path ? "blue" : "green",
      levelReq: s.levelReq ?? 1,
      stackable: true,
      maxStack: 99,
      teachesSkill: s.id,
      sellPrice: s.path ? 50 : 10,
    }));
  // ── phase 5: equipment ── (equipment_items.json: crafted gear, materials, stones, talismans, recipe scrolls)
  // phase 5: followers — follower items (souls, tokens, manuals, line materials) live in follower_items.json.
  const items = [
    ...baseItems,
    ...equipmentItems(),
    ...scriptureItems,
    ...followerItems(),
    ...courtItems(), // phase 6: the bestowed weapon
    ...mallItems(), // phase 7: Item Mall items (EXP elixir, outfits, mounts) live in mall_items.json.
  ];
  const equipment = loadEquipmentData();
  // ── end phase 5: equipment ──

  const data = {
    rates: RatesFile.parse(ratesJson),
    rateEvents: RateEventsFile.parse(rateEventsJson),
    config: GameConfigFile.parse(gameConfigJson),
    maps: MapsFile.parse(mapsJson),
    stats: StatsFile.parse(statsJson),
    items,
    itemById: new Map(items.map((i) => [i.id, i])),
    skills,
    skillById: new Map(skills.map((s) => [s.id, s])),
    schools: SchoolsFile.parse(schoolsJson),
    schoolTiers: SchoolTiersFile.parse(schoolTiersJson),
    paths: PathsFile.parse(pathsJson),
    meridians: MeridiansFile.parse(meridiansJson),
    combos: CombosFile.parse(combosJson),
    stances: StancesFile.parse(stancesJson),
    monsters: MonstersFile.parse(monstersJson),
    monsterById: new Map(MonstersFile.parse(monstersJson).map((m) => [m.id, m])),
    dropTables: DropTablesFile.parse(dropTablesJson),
    spawns: SpawnsFile.parse(spawnsJson),
    npcs: NpcsFile.parse(npcsJson),
    shops: ShopNpcFile.parse(shopNpcJson),
    quests: QuestsFile.parse(questsJson),
    camp: CampFile.parse(campJson),
    bot: BotFile.parse(botJson),
    // ── phase 5: equipment ──
    ...equipment,
    // ── end phase 5: equipment ──
    // ── phase 5: followers (GAME_SPEC 5) ──
    followers: loadFollowerData(),
    // ── end phase 5: followers ──
    // ── phase 6: court — ranks, season emperors, favour, exams, memorials, eunuch events ──
    court: loadCourtData(),
    // ── end phase 6: court ──
    // ── phase 7: Item Mall catalog (shop.json) and top-up packages (topup.json) ──
    mall: loadMallData(),
    // ── end phase 7 ──
  };
  // phase 5: followers — follower drops are merged into the monster drop tables (one roll per kill).
  mergeFollowerDrops(data.dropTables, data.monsters);
  validateReferences(data);
  return data;
}
export type GameData = ReturnType<typeof loadGameData>;

function validateReferences(d: GameData) {
  const errors: string[] = [];
  const need = (ok: boolean, msg: string) => ok || errors.push(msg);
  for (const s of d.schools) {
    need(d.itemById.has(s.starterWeapon), `school ${s.id}: unknown starter weapon ${s.starterWeapon}`);
    for (const k of s.basicSkills)
      need(d.skillById.get(k)?.school === s.id, `school ${s.id}: skill ${k} missing or not of this school`);
    need(
      d.npcs.some((n) => n.id === s.masterNpcId),
      `school ${s.id}: unknown master npc ${s.masterNpcId}`,
    );
  }
  for (const sk of d.skills) {
    if (sk.path)
      need(
        d.paths.paths.some((p) => p.id === sk.path),
        `skill ${sk.id}: unknown path ${sk.path}`,
      );
    if (sk.school)
      need(
        d.schools.some((s) => s.id === sk.school),
        `skill ${sk.id}: unknown school ${sk.school}`,
      );
    if ((sk.target === "aoe_self" || sk.target === "aoe_target" || sk.target === "aoe_cone") && !sk.radius)
      errors.push(`skill ${sk.id}: area skill needs a radius`);
  }
  for (const [id, t] of Object.entries(d.dropTables.tables)) {
    for (const e of t.items) {
      if (e.itemId) need(d.itemById.has(e.itemId), `drop table ${id}: unknown item ${e.itemId}`);
      else if (e.pool)
        need(!!d.dropTables.scripturePools[e.pool], `drop table ${id}: unknown pool ${e.pool}`);
      else errors.push(`drop table ${id}: entry needs itemId or pool`);
    }
  }
  for (const [pool, ids] of Object.entries(d.dropTables.scripturePools))
    for (const s of ids)
      need(d.itemById.has(SCRIPTURE_PREFIX + s), `pool ${pool}: ${s} is not a scripture skill`);
  for (const m of d.monsters)
    if (m.dropTable) need(!!d.dropTables.tables[m.dropTable], `monster ${m.id}: unknown drop table`);
  for (const [zone, list] of Object.entries(d.spawns)) {
    need(
      d.maps.some((m) => m.id === zone),
      `spawns: unknown zone ${zone}`,
    );
    for (const sp of list)
      need(d.monsterById.has(sp.monsterId), `spawn ${sp.id}: unknown monster ${sp.monsterId}`);
  }
  for (const [id, shop] of Object.entries(d.shops))
    for (const it of shop.items) need(d.itemById.has(it.itemId), `shop ${id}: unknown item ${it.itemId}`);
  for (const t of d.schoolTiers.tiers)
    if (t.trialQuestId)
      need(
        d.quests.some((q) => q.id === t.trialQuestId),
        `school tier ${t.tier}: unknown trial quest ${t.trialQuestId}`,
      );
  for (const q of d.quests) {
    if (q.giver && q.giver !== "school_master")
      need(
        d.npcs.some((n) => n.id === q.giver),
        `quest ${q.id}: unknown giver ${q.giver}`,
      );
    if (q.instanceZoneId)
      need(
        d.maps.some((m) => m.id === q.instanceZoneId && m.kind === "instance"),
        `quest ${q.id}: unknown instance ${q.instanceZoneId}`,
      );
    if (q.requires)
      need(
        d.quests.some((x) => x.id === q.requires),
        `quest ${q.id}: unknown prerequisite`,
      );
    for (const o of q.objectives) {
      if (o.npcId)
        need(
          d.npcs.some((n) => n.id === o.npcId),
          `quest ${q.id}: unknown npc ${o.npcId}`,
        );
      if (o.monsterId) need(d.monsterById.has(o.monsterId), `quest ${q.id}: unknown monster ${o.monsterId}`);
      if (o.itemId) need(d.itemById.has(o.itemId), `quest ${q.id}: unknown item ${o.itemId}`);
    }
    for (const it of [...(q.rewards.items ?? []), ...(q.onAccept?.items ?? [])])
      need(d.itemById.has(it.itemId), `quest ${q.id}: unknown reward item ${it.itemId}`);
  }
  for (const [id, shop] of Object.entries(d.shops))
    if (shop.unlockQuestId)
      need(
        d.quests.some((q) => q.id === shop.unlockQuestId),
        `shop ${id}: unknown unlock quest`,
      );
  for (const c of d.combos)
    for (const s of c.sequence) need(d.skillById.has(s), `combo ${c.id}: unknown skill ${s}`);
  for (const s of d.paths.synergies)
    need(d.skillById.has(s.unlocksSkill), `synergy: unknown skill ${s.unlocksSkill}`);
  for (const dr of d.camp.dropsPerHour)
    need(d.itemById.has(dr.itemId), `camp: unknown drop item ${dr.itemId}`);
  need(
    d.camp.tierUpgradeCost.length === d.camp.tierMultipliers.length - 1,
    "camp: tierUpgradeCost needs one entry per tier above 0",
  );
  if (d.meridians.meridians.length !== d.meridians.costMultiplierByMeridian.length)
    errors.push("meridians: cost table length");
  // ── phase 5: equipment ──
  need(new Set(d.items.map((i) => i.id)).size === d.items.length, "items: duplicate ids");
  errors.push(...validateEquipment(d));
  // ── end phase 5: equipment ──
  // ── phase 5: followers ──
  errors.push(
    ...validateFollowerData(d.followers, {
      itemIds: new Set(d.itemById.keys()),
      zoneIds: new Set(d.maps.map((m) => m.id)),
      npcIds: new Set(d.npcs.map((n) => n.id)),
    }),
  );
  // ── end phase 5: followers ──
  // ── phase 6: court ──
  errors.push(
    ...validateCourtData(d.court, {
      itemIds: new Set(d.itemById.keys()),
      monsterIds: new Set(d.monsterById.keys()),
      zoneIds: new Set(d.maps.map((m) => m.id)),
      npcIds: new Set([...d.npcs.map((n) => n.id), ...d.followers.config.npcs.map((n) => n.id)]),
      schoolIds: new Set(d.schools.map((s) => s.id)),
    }),
  );
  // ── end phase 6: court ──
  // ── phase 7 ──
  errors.push(...validateMallData(d.mall, { itemIds: new Set(d.itemById.keys()) }));
  // ── end phase 7 ──
  if (errors.length) throw new Error(`game data is inconsistent:\n- ${errors.join("\n- ")}`);
}

let cached: GameData | undefined;
export function gameData(): GameData {
  cached ??= loadGameData();
  return cached;
}
