import { beforeAll, describe, expect, it } from "vitest";
import { gameData, seededRng, type SpawnsFile } from "@mk7/shared";
import { loadZone, type Zone } from "../src/zones.ts";
import { World, type KnownSkillState, type PlayerInit, type WorldEvent } from "../src/sim/world.ts";

const data = gameData();
let zone: Zone;
beforeAll(async () => {
  zone = await loadZone(data.maps.find((m) => m.id === "changan_outskirts")!);
});

// Open ground north of the river, south of the camp.
const X = 0;
const Z = 15;

function makeWorld(spawns: SpawnsFile[string], opts: { rng?: () => number; hour?: number } = {}) {
  return new World({
    zoneId: "changan_outskirts",
    grid: zone.grid,
    spawnPoint: { x: 0, z: 46 },
    data,
    spawns,
    rng: opts.rng ?? seededRng(3),
    rate: () => 1,
    areas: zone.meta.areas,
    hourOf: () => opts.hour ?? 12,
  });
}

const dummyAt = (x: number, z: number, id = "d"): SpawnsFile[string][number] => ({
  id,
  monsterId: "training_dummy",
  x,
  z,
  radius: 1,
  count: 1,
  fixed: true,
});

function skills(...entries: (string | [string, Partial<KnownSkillState>])[]) {
  const m = new Map<string, KnownSkillState>();
  for (const e of entries) {
    const [id, over] = typeof e === "string" ? [e, {}] : e;
    m.set(id, { level: 1, enlightened: false, usable: true, ...over });
  }
  return m;
}

const player = (over: Partial<PlayerInit> = {}): PlayerInit => ({
  id: "p1",
  characterId: "c1",
  name: "Alpha",
  level: 10,
  exp: 0,
  qi: 0,
  x: X,
  z: Z,
  facing: 0,
  hp: null,
  mp: null,
  baseStats: data.config.character.startingStats,
  equipment: [],
  skills: skills("recruit_basic_slash", "recruit_guard", "recruit_forced_march", "recruit_bandage"),
  ...over,
});

/** Advance the world, collecting events. */
function run(w: World, ms: number): WorldEvent[] {
  const out: WorldEvent[] = [];
  let t = w.now || 1_000_000;
  for (let i = 0; i < ms / 50; i++) {
    w.tick(50, (t += 50));
    out.push(...w.events);
    w.events = [];
  }
  return out;
}

function start(w: World) {
  w.spawnMonsters(1_000_000);
  w.tick(50, 1_000_050);
  w.events = [];
}

const only = (w: World) => [...w.monsters.values()][0]!;
const hits = (evs: WorldEvent[], src: string) =>
  evs.filter((e): e is Extract<WorldEvent, { t: "hit" }> => e.t === "hit" && e.src === src && !e.miss);

describe("useSkill validation (GAME_SPEC 0: checked on the server every time)", () => {
  it("a skill cast again before its cooldown is refused, and works once it is ready", () => {
    const w = makeWorld([dummyAt(X, Z - 1.5)]);
    start(w);
    w.addPlayer(player());
    const d = only(w);
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: d.id })).toEqual({ ok: true, combo: null });
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: d.id })).toEqual({
      ok: false,
      code: "skill_cooldown",
    });
    run(w, 2900);
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: d.id })).toMatchObject({
      code: "skill_cooldown",
    });
    run(w, 150);
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: d.id }).ok).toBe(true);
  });

  it("refuses unknown skills, missing MP, bad targets and targets out of range", () => {
    const w = makeWorld([dummyAt(X, Z - 1.5, "near"), dummyAt(X + 12, Z, "far")]);
    start(w);
    const p = w.addPlayer(player());
    const [near, far] = [...w.monsters.values()];
    expect(w.useSkill("p1", "taoist_thunder_talisman", { targetId: near!.id })).toMatchObject({
      code: "unknown_skill",
    });
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: "m999" })).toMatchObject({
      code: "bad_target",
    });
    expect(w.useSkill("p1", "recruit_basic_slash", {})).toMatchObject({ code: "bad_target" });
    // Range 0 = weapon range (unarmed 2 m) + melee tolerance.
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: far!.id })).toMatchObject({
      code: "out_of_range",
    });
    p.mp = 1;
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: near!.id })).toMatchObject({
      code: "not_enough_mp",
    });
    // Nothing was spent by refused casts.
    expect(p.mp).toBe(1);
    expect(p.cooldowns.size).toBe(0);
  });

  it("skills of a school the character left are locked", () => {
    const w = makeWorld([dummyAt(X, Z - 1.5)]);
    start(w);
    w.addPlayer(player({ skills: skills(["assassin_shadow_stab", { usable: false }]) }));
    expect(w.useSkill("p1", "assassin_shadow_stab", { targetId: only(w).id })).toMatchObject({
      code: "skill_locked",
    });
  });

  it("bandage only works out of combat, and heals", () => {
    const w = makeWorld([dummyAt(X, Z - 1.5)]);
    start(w);
    const p = w.addPlayer(player());
    w.useSkill("p1", "recruit_basic_slash", { targetId: only(w).id });
    p.hp = 10;
    expect(w.useSkill("p1", "recruit_bandage")).toMatchObject({ code: "in_combat" });
    run(w, data.config.combat.inCombatMs + 100);
    const hpBefore = p.hp;
    expect(w.useSkill("p1", "recruit_bandage").ok).toBe(true);
    const heal = w.events.find((e) => e.t === "heal");
    expect(heal).toMatchObject({ id: "p1", amount: Math.round(p.stats.maxHp * 0.15) });
    expect(p.hp).toBeCloseTo(hpBefore + Math.round(p.stats.maxHp * 0.15), 5);
  });

  it("dead or stunned players cannot cast", () => {
    const w = makeWorld([dummyAt(X, Z - 1.5)]);
    start(w);
    const p = w.addPlayer(player());
    w.applyBuff(p, { stat: "stun", value: 1, durationMs: 1000, target: "self" }, "test", null);
    expect(w.useSkill("p1", "recruit_guard")).toMatchObject({ code: "stunned" });
    run(w, 1100);
    expect(w.useSkill("p1", "recruit_guard").ok).toBe(true);
    w.damagePlayer(p, 1e9, false, "x");
    expect(w.useSkill("p1", "recruit_forced_march")).toMatchObject({ code: "dead" });
  });
});

describe("skill damage (GAME_SPEC 4.6 with skill level, paths and combos)", () => {
  // rng 0.5: always hits, variance ×1.00, never crits (5.75% crit < 50) — the dummy has no DEF.
  const mid = () => 0.5;

  function slashDamage(over: Partial<PlayerInit>, hour = 12) {
    const w = makeWorld([dummyAt(X, Z - 1.5)], { rng: mid, hour });
    start(w);
    const p = w.addPlayer(player(over));
    w.useSkill("p1", "recruit_basic_slash", { targetId: only(w).id });
    return { dmg: hits(w.events, "p1")[0]!.dmg, atk: p.stats.atk };
  }

  it("uses multiplierByLevel[level − 1]", () => {
    const l1 = slashDamage({});
    expect(l1.dmg).toBe(Math.round(l1.atk * 1.2));
    const l10 = slashDamage({ skills: skills(["recruit_basic_slash", { level: 10 }]) });
    expect(l10.dmg).toBe(Math.round(l10.atk * 1.65));
  });

  it("applies the caster's path modifier against monsters (deviation, asura, yaksha at night)", () => {
    const dev = slashDamage({ mainPath: "garuda", subPath: "naga" });
    expect(dev.dmg).toBe(Math.round(dev.atk * 1.2 * 1.15));
    const asuraFull = slashDamage({ mainPath: "asura" });
    expect(asuraFull.dmg).toBe(Math.round(asuraFull.atk * 1.2));
    const asuraLow = slashDamage({ mainPath: "asura", hp: 1 });
    expect(asuraLow.dmg).toBeGreaterThan(asuraFull.dmg);
    const yakshaDay = slashDamage({ mainPath: "yaksha" }, 12);
    const yakshaNight = slashDamage({ mainPath: "yaksha" }, 23);
    expect(yakshaNight.dmg).toBe(Math.round(yakshaDay.atk * 1.2 * 1.1));
    // Rivalries only exist between players: garuda vs a monster gets no ×1.25.
    const garuda = slashDamage({ mainPath: "garuda" });
    expect(garuda.dmg).toBe(Math.round(garuda.atk * 1.2));
  });

  it("finishing a combo inside its window multiplies the finisher and is announced in fx", () => {
    const w = makeWorld([dummyAt(X, Z - 1.5)], { rng: mid });
    start(w);
    const p = w.addPlayer(player({ skills: skills("recruit_basic_slash", "recruit_whirlwind") }));
    p.mp = p.stats.maxMp = 500;
    const d = only(w);
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: d.id }).ok).toBe(true);
    run(w, 1000);
    expect(w.useSkill("p1", "recruit_whirlwind").ok).toBe(true);
    run(w, 2000); // slash is ready again (3 s), 2 s after the whirlwind = inside the window
    w.events = [];
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: d.id })).toEqual({
      ok: true,
      combo: "recruit_triple_cut",
    });
    expect(w.events.find((e) => e.t === "skill")).toMatchObject({ combo: "recruit_triple_cut" });
    expect(hits(w.events, "p1")[0]!.dmg).toBe(Math.round(p.stats.atk * 1.2 * 1.5));
    // Too slow: no combo.
    run(w, 3000);
    w.useSkill("p1", "recruit_whirlwind");
    run(w, 3100);
    expect(w.useSkill("p1", "recruit_basic_slash", { targetId: d.id })).toEqual({ ok: true, combo: null });
  });

  it("an enlightened skill adds its extra effect (basic slash → bleed)", () => {
    const w = makeWorld([dummyAt(X, Z - 1.5)], { rng: mid });
    start(w);
    w.addPlayer(player({ skills: skills(["recruit_basic_slash", { enlightened: true }]) }));
    const d = only(w);
    w.useSkill("p1", "recruit_basic_slash", { targetId: d.id });
    expect(d.buffs.map((b) => b.stat)).toEqual(["bleed"]);
    const after = d.hp;
    w.events = [];
    const evs = run(w, 3100);
    expect(hits(evs, "p1").length).toBe(3); // one bleed tick per second for 3 s, credited to the caster
    expect(d.hp).toBe(after - 3 * Math.round(d.def.hp * 0.03));
    expect(d.buffs).toHaveLength(0);
  });

  it("aoe_cone hits monsters in front of the caster only", () => {
    const w = makeWorld([dummyAt(X, Z - 2, "front"), dummyAt(X, Z + 2, "behind")], { rng: mid });
    start(w);
    const p = w.addPlayer(player({ level: 20, skills: skills("naga_wave_palm") }));
    p.mp = 100;
    const [front, behind] = [...w.monsters.values()];
    expect(w.useSkill("p1", "naga_wave_palm", { x: X, z: Z - 5 }).ok).toBe(true);
    expect(front!.hp).toBeLessThan(front!.def.hp);
    expect(behind!.hp).toBe(behind!.def.hp);
  });
});

describe("buffs, debuffs and control", () => {
  it("stun stops a monster from moving and attacking; it resumes afterwards", () => {
    const w = makeWorld([
      { id: "b", monsterId: "bandit_scout", x: X, z: Z - 5, radius: 1, count: 1, fixed: true },
    ]);
    start(w);
    const p = w.addPlayer(player({ hp: 100_000, skills: skills("legalist_shackle") }));
    p.stats.maxHp = 100_000;
    const m = only(w);
    run(w, 1500); // aggro + walk in
    expect(m.state).toBe("chase");
    expect(w.useSkill("p1", "legalist_shackle", { targetId: m.id }).ok).toBe(true);
    expect(m.mods.stunned).toBe(true);
    const at = { x: m.x, z: m.z };
    const during = run(w, 1400);
    expect(hits(during, m.id)).toHaveLength(0);
    expect(during.some((e) => e.t === "hit" && e.src === m.id)).toBe(false);
    expect([m.x, m.z]).toEqual([at.x, at.z]);
    const afterwards = run(w, 4000);
    expect(m.mods.stunned).toBe(false);
    expect(afterwards.some((e) => e.t === "hit" && e.src === m.id)).toBe(true);
  });

  it("slow reduces a monster's speed; self speed buffs raise the player's", () => {
    const w = makeWorld([
      { id: "w", monsterId: "grey_wolf", x: X, z: Z - 6, radius: 1, count: 1, fixed: true },
    ]);
    start(w);
    const p = w.addPlayer(player({ skills: skills("mohist_caltrops", ...["recruit_forced_march"]) }));
    p.mp = 100;
    const m = only(w);
    expect(w.useSkill("p1", "mohist_caltrops", { x: m.x, z: m.z }).ok).toBe(true);
    expect(m.mods.speedMul).toBeCloseTo(0.6);
    const base = p.stats.speedMul;
    expect(w.useSkill("p1", "recruit_forced_march").ok).toBe(true);
    expect(p.stats.speedMul).toBeCloseTo(base * 1.3);
    run(w, 5100);
    expect(p.stats.speedMul).toBeCloseTo(base);
    expect(m.mods.speedMul).toBe(1);
  });

  it("guard reduces damage taken; atk buffs feed derived stats", () => {
    const w = makeWorld([]);
    const p = w.addPlayer(player({ skills: skills("recruit_guard", "strategist_banner_drum") }));
    p.mp = 100;
    const atk = p.stats.atk;
    w.useSkill("p1", "recruit_guard");
    expect(p.mods.damageTaken).toBeCloseTo(0.7);
    w.useSkill("p1", "strategist_banner_drum");
    expect(p.stats.atk).toBe(Math.round(atk * 1.15));
  });

  it("stances change stats and can only be switched every switchCooldownMs", () => {
    const w = makeWorld([]);
    w.now = 1_000_000;
    const p = w.addPlayer(player());
    const { atk, def } = p.stats;
    expect(w.setStance("p1", "offense")).toBeNull();
    expect(p.stats.atk).toBe(Math.round(atk * 1.15));
    expect(p.stats.def).toBe(Math.round(def * 0.85));
    expect(w.setStance("p1", "defense")).toBe("stance_cooldown");
    run(w, data.stances.switchCooldownMs);
    expect(w.setStance("p1", "void")).toBeNull();
    expect(p.mods.reflect).toBeCloseTo(0.1);
    expect(p.stats.atk).toBe(atk);
  });

  it("meridian points and line bonuses feed derived stats", () => {
    const w = makeWorld([]);
    const plain = w.addPlayer(player());
    const w2 = makeWorld([]);
    const open = w2.addPlayer(player({ meridians: new Map([["lung", 5]]) }));
    expect(open.stats.maxHp).toBe(Math.round((plain.stats.maxHp + 5 * 40) * 1.05));
    w2.setProgress("p1", { meridians: new Map([["lung", 2]]) });
    expect(open.stats.maxHp).toBe(plain.stats.maxHp + 2 * 40);
  });

  it("ธาตุไฟเข้าแทรก drains 1% HP every 5 s in combat only", () => {
    const w = makeWorld([dummyAt(X, Z - 1.5)]);
    start(w);
    const p = w.addPlayer(player({ mainPath: "deva", subPath: "asura" }));
    expect(p.deviation).toBe(true);
    const full = p.hp;
    run(w, 6000);
    expect(p.hp).toBe(full); // out of combat
    p.hp = full - 100; // stop regen from hiding the drain
    w.useSkill("p1", "recruit_basic_slash", { targetId: only(w).id });
    const before = p.hp;
    run(w, 3000);
    w.useSkill("p1", "recruit_basic_slash", { targetId: only(w).id }); // still fighting at the 5 s mark
    run(w, 2050);
    expect(p.hp).toBeCloseTo(before - p.stats.maxHp * 0.01, 5);
  });
});

describe("trial ground (tutorial lesson 9)", () => {
  it("a borrowed signature skill works only on the trial ground and expires", () => {
    const area = zone.meta.areas.find((a) => a.id === "trial_ground")!;
    const w = makeWorld(data.spawns.changan_outskirts!.filter((s) => s.id === "trial_dummies"));
    start(w);
    const p = w.addPlayer(player({ x: 0, z: 15 }));
    expect(w.grantTrialSkill("p1", "assassin_shadow_stab", 120_000)).toBe(true);
    const dummy = [...w.monsters.values()][0]!;
    expect(w.useSkill("p1", "assassin_shadow_stab", { targetId: dummy.id })).toMatchObject({
      code: "trial_area_only",
    });
    p.x = dummy.x + 1;
    p.z = dummy.z;
    w.hash.update(p);
    expect(Math.hypot(p.x - area.x, p.z - area.z)).toBeLessThan(area.radius);
    expect(w.useSkill("p1", "assassin_shadow_stab", { targetId: dummy.id }).ok).toBe(true);
    const evs = run(w, 120_100);
    expect(evs.some((e) => e.t === "skills")).toBe(true);
    expect(p.trial).toBeNull();
    expect(w.useSkill("p1", "assassin_shadow_stab", { targetId: dummy.id })).toMatchObject({
      code: "unknown_skill",
    });
  });
});
