import { beforeAll, describe, expect, it } from "vitest";
import { gameData, generalCombatStats, seededRng } from "@mk7/shared";
import { loadZone, type Zone } from "../src/zones.ts";
import { World, type PlayerInit, type WorldEvent } from "../src/sim/world.ts";
import { FollowerSim, type FollowerMode, type FollowerSpawn } from "../src/sim/followerAi.ts";

const data = gameData();
const f = data.followers;
let zone: Zone;
beforeAll(async () => {
  zone = await loadZone(data.maps.find((m) => m.id === "changan_outskirts")!);
});

function setup(spawns: { id: string; monsterId: string; x: number; z: number }[] = []) {
  const world = new World({
    zoneId: "changan_outskirts",
    grid: zone.grid,
    spawnPoint: { x: 0, z: 46 },
    data,
    spawns: spawns.map((s) => ({ ...s, radius: 1, count: 1, fixed: true })),
    rng: seededRng(5),
    rate: () => 1,
  });
  world.spawnMonsters(1_000_000);
  world.now = 1_000_000;
  const sim = new FollowerSim(world, data, seededRng(11));
  return { world, sim };
}

const player = (over: Partial<PlayerInit> = {}): PlayerInit => ({
  id: "p1",
  characterId: "c1",
  name: "Alpha",
  level: 20,
  exp: 0,
  qi: 0,
  x: 0,
  z: 42,
  facing: 0,
  hp: 100_000,
  mp: null,
  baseStats: data.config.character.startingStats,
  equipment: [],
  ...over,
});

function general(
  generalDefId: string,
  over: Partial<FollowerSpawn> & { mode?: FollowerMode; level?: number } = {},
): FollowerSpawn {
  const def = f.generalById.get(generalDefId)!;
  return {
    id: `f:g:${generalDefId}`,
    ownerId: "p1",
    kind: "general",
    refId: generalDefId,
    defId: `gen:${generalDefId}`,
    name: def.name.en,
    level: over.level ?? 30,
    line: null,
    role: def.role,
    era: def.era,
    stats: generalCombatStats(def, over.level ?? 30, 1, f.stars),
    attackRange: def.attackRange,
    attackIntervalMs: def.attackIntervalMs,
    moveSpeed: def.moveSpeed,
    weaponModel: def.weaponModel,
    skills: def.skills.map((id) => ({ def: f.skillById.get(id)!, tier2: false })),
    hp: null,
    taunts: false,
    mode: "defend",
    ...over,
  };
}

/** Advance World + followers like the room does; returns every world event. */
function run(w: World, sim: FollowerSim, ms: number, until?: () => boolean): WorldEvent[] {
  const out: WorldEvent[] = [];
  for (let i = 0; i < ms / 50; i++) {
    const now = w.now + 50;
    w.tick(50, now);
    sim.tick(50, now);
    for (const ev of w.events) if (ev.t === "kill") sim.onKill(ev.monster, ev.eligible, () => 100);
    out.push(...w.events);
    w.events = [];
    if (until?.()) break;
  }
  return out;
}

describe("follower AI (GAME_SPEC 5.1)", () => {
  it("follows its owner and is placed back beside the owner when left far behind", () => {
    const { world, sim } = setup();
    const p = world.addPlayer(player());
    const g = sim.spawn(general("guan_yu", { mode: "follow" }), world.now)!;
    expect(Math.hypot(g.x - p.x, g.z - p.z)).toBeLessThan(f.config.ai.followDistance + 0.5);
    world.moveTo("p1", 0, 34);
    run(world, sim, 4000);
    expect(Math.hypot(p.x - 0, p.z - 34)).toBeLessThan(1);
    expect(Math.hypot(g.x - p.x, g.z - p.z)).toBeLessThan(f.config.ai.followDistance + 1.5);
    // Teleported owner (respawn, zone gate): the follower comes back at once.
    p.x = -26;
    p.z = -20;
    world.hash.update(p);
    run(world, sim, 100);
    expect(Math.hypot(g.x - p.x, g.z - p.z)).toBeLessThan(f.config.ai.followDistance + 0.5);
  });

  it("follow mode never fights; attack mode engages nearby monsters; defend waits for a threat", () => {
    const { world, sim } = setup([{ id: "b", monsterId: "wild_boar", x: 4, z: 40 }]);
    world.addPlayer(player());
    const boar = [...world.monsters.values()][0]!;
    const g = sim.spawn(general("guan_yu", { mode: "follow" }), world.now)!;
    run(world, sim, 2000);
    expect(boar.hp).toBe(boar.def.hp);
    sim.setMode(g.id, "defend");
    run(world, sim, 2000);
    expect(boar.hp).toBe(boar.def.hp); // a passive boar is no threat
    sim.setMode(g.id, "attack");
    run(world, sim, 15_000, () => boar.state === "dead");
    expect(boar.state).toBe("dead");
  });

  it("defends the owner: the owner's target and monsters attacking the owner", () => {
    const { world, sim } = setup([{ id: "b", monsterId: "wild_boar", x: 4, z: 40 }]);
    world.addPlayer(player());
    const boar = [...world.monsters.values()][0]!;
    sim.spawn(general("guan_yu"), world.now);
    world.attack("p1", boar.id);
    run(world, sim, 15_000, () => boar.state === "dead");
    expect(boar.state).toBe("dead");
  });

  it("a kill by a follower credits its owner (loot eligibility) and gives the group EXP", () => {
    const { world, sim } = setup([{ id: "b", monsterId: "wild_boar", x: 4, z: 40 }]);
    world.addPlayer(player({ x: 0, z: 46 }));
    const boar = [...world.monsters.values()][0]!;
    const g = sim.spawn(general("guan_yu", { mode: "attack" }), world.now)!;
    g.x = 3;
    g.z = 41;
    const events = run(world, sim, 15_000, () => boar.state === "dead");
    const kill = events.find((e) => e.t === "kill");
    expect(kill && kill.t === "kill" && kill.eligible.map((p) => p.id)).toEqual(["p1"]);
    expect(sim.events.filter((e) => e.t === "exp").map((e) => e.f.id)).toEqual([g.id]);
    // Hits are attributed to the follower entity for the combat text.
    expect(events.some((e) => e.t === "hit" && e.src === g.id && !e.miss)).toBe(true);
  });

  it("pulls monsters onto itself, retreats at low HP and is injured (not killed) at 0 HP", () => {
    const { world, sim } = setup([{ id: "b", monsterId: "bandit_chief", x: 6, z: 38 }]);
    world.addPlayer(player());
    const chief = [...world.monsters.values()][0]!;
    const g = sim.spawn(general("zhang_han", { mode: "attack", level: 1, taunts: true }), world.now)!;
    run(world, sim, 3000);
    expect(chief.targetId).toBe(g.id); // the monster turned on the follower
    expect(g.hp).toBeLessThan(sim.maxHp(g));
    run(world, sim, 60_000, () => g.retreating || g.dead);
    expect(g.retreating || g.dead).toBe(true);
    run(world, sim, 60_000, () => g.dead);
    expect(g.dead).toBe(true);
    expect(sim.events.some((e) => e.t === "injured" && e.f === g)).toBe(true);
    sim.despawn(g.id);
    // Released: the chief does not keep chasing a follower that is gone.
    run(world, sim, 500);
    expect(chief.targetId).not.toBe(g.id);
  });

  it("healers heal the most hurt ally", () => {
    const { world, sim } = setup();
    const p = world.addPlayer(player());
    const healer = [...f.generalById.values()].find((d) =>
      d.skills.some((s) => f.skillById.get(s)?.target === "heal_ally"),
    )!;
    sim.spawn(general(healer.id), world.now);
    p.hp = p.stats.maxHp * 0.3;
    const before = p.hp;
    world.now += 10_000;
    const events = run(world, sim, 2000);
    expect(p.hp).toBeGreaterThan(before);
    expect(events.some((e) => e.t === "heal" && e.id === "p1")).toBe(true);
  });

  it("counts deployed generals by era for the owner's era bonus", () => {
    const { world, sim } = setup();
    world.addPlayer(player());
    sim.spawn(general("han_xin"), world.now);
    sim.spawn({ ...general("liu_bang"), id: "f:g:2" }, world.now);
    expect(sim.generalsOfEra("p1", "han")).toBe(2);
    sim.despawn("f:g:2");
    expect(sim.generalsOfEra("p1", "han")).toBe(1);
    sim.despawnOwner("p1");
    expect(sim.generalsOfEra("p1", "han")).toBe(0);
    expect(sim.followers.size).toBe(0);
  });
});
