import { beforeAll, describe, expect, it } from "vitest";
import { gameData, seededRng } from "@mk7/shared";
import { loadZone, type Zone } from "../src/zones.ts";
import { Pathfinder } from "../src/sim/pathfind.ts";
import { SpatialHash } from "../src/sim/spatialHash.ts";
import { World, type PlayerInit } from "../src/sim/world.ts";

const data = gameData();
let zone: Zone;
beforeAll(async () => {
  zone = await loadZone(data.maps.find((m) => m.id === "changan_outskirts")!);
});

function makeWorld(spawns = data.spawns.changan_outskirts!, rate = 1) {
  return new World({
    zoneId: "changan_outskirts",
    grid: zone.grid,
    spawnPoint: { x: 0, z: 46 },
    data,
    spawns,
    rng: seededRng(5),
    rate: () => rate,
  });
}

const player = (over: Partial<PlayerInit> = {}): PlayerInit => ({
  id: "p1",
  characterId: "c1",
  name: "Alpha",
  level: 1,
  exp: 0,
  qi: 0,
  x: 0,
  z: 46,
  facing: 0,
  hp: null,
  mp: null,
  baseStats: data.config.character.startingStats,
  equipment: [],
  ...over,
});

function run(w: World, ms: number, start = 1_000_000) {
  let t = w.now || start;
  for (let i = 0; i < ms / 50; i++) w.tick(50, (t += 50));
}

describe("spatial hash", () => {
  it("finds entities within a radius across cells", () => {
    const h = new SpatialHash<{ x: number; z: number; id: number }>(8);
    const items = [
      { x: 0, z: 0, id: 1 },
      { x: 7.9, z: 0, id: 2 },
      { x: 9, z: 0, id: 3 },
      { x: -20, z: 20, id: 4 },
    ];
    for (const i of items) h.update(i);
    expect(
      h
        .query(0, 0, 8)
        .map((e) => e.id)
        .sort(),
    ).toEqual([1, 2]);
    items[3]!.x = 1;
    items[3]!.z = 1;
    h.update(items[3]!);
    expect(
      h
        .query(0, 0, 2)
        .map((e) => e.id)
        .sort(),
    ).toEqual([1, 4]);
    h.remove(items[0]!);
    expect(h.size).toBe(3);
  });
});

describe("pathfinding on the navgrid", () => {
  it("leaves the walled camp through the gate instead of through the palisade", () => {
    const pf = new Pathfinder(zone.grid);
    const path = pf.find(10, 46, 25, 46, 20_000)!;
    expect(path).not.toBeNull();
    // Every leg is walkable and the route goes north through the gate (z < 30).
    let [x, z] = [10, 46];
    for (const wp of path) {
      expect(zone.grid.isSegmentWalkable(x, z, wp.x, wp.z)).toBe(true);
      [x, z] = [wp.x, wp.z];
    }
    expect(Math.min(...path.map((p) => p.z))).toBeLessThan(30.5);
    expect(path.at(-1)).toEqual({ x: 25, z: 46 });
  });
  it("respects the expansion budget", () => {
    const pf = new Pathfinder(zone.grid);
    const t0 = performance.now();
    pf.find(10, 46, 25, 46, 50);
    expect(performance.now() - t0).toBeLessThan(20);
  });
  it("never routes through the river", () => {
    const pf = new Pathfinder(zone.grid);
    const path = pf.find(0, 10, 0, -15, 20_000)!;
    expect(path).not.toBeNull();
    let [x, z] = [0, 10];
    for (const wp of path) {
      expect(zone.grid.isSegmentWalkable(x, z, wp.x, wp.z)).toBe(true);
      [x, z] = [wp.x, wp.z];
    }
  });
});

describe("World", () => {
  it("click-to-move walks the server path at server speed", () => {
    const w = makeWorld([]);
    w.addPlayer(player());
    expect(w.moveTo("p1", 0, 40)).toBe(true);
    run(w, 500);
    const p = w.players.get("p1")!;
    expect(46 - p.z).toBeGreaterThan(1.5);
    expect(46 - p.z).toBeLessThan(4 * 0.5 * 1.1);
    run(w, 3000);
    expect(p.z).toBeCloseTo(40);
  });

  it("a character saved in a wall or in water is moved to the spawn point", () => {
    const w = makeWorld([]);
    const p = w.addPlayer(player({ x: 0, z: -3.5 })); // river
    expect([p.x, p.z]).toEqual([0, 46]);
  });

  it("monsters sleep far from players and wake when one comes near", () => {
    const w = makeWorld();
    w.spawnMonsters(1_000_000);
    run(w, 2000);
    expect([...w.monsters.values()].every((m) => m.state === "sleep")).toBe(true);
    w.addPlayer(player({ x: -26, z: -20 })); // near the bandit woods
    run(w, 2000);
    const bandits = [...w.monsters.values()].filter((m) => m.def.id === "bandit_scout");
    expect(bandits.some((m) => m.state !== "sleep")).toBe(true);
  });

  it("aggressive monsters chase, leash back home and heal", () => {
    const w = makeWorld([
      { id: "b", monsterId: "bandit_scout", x: -26, z: -30, radius: 1, count: 1, fixed: true },
    ]);
    w.spawnMonsters(1_000_000);
    const m = [...w.monsters.values()][0]!;
    w.addPlayer(player({ x: m.x + 3, z: m.z, hp: 100_000 }));
    run(w, 1500);
    expect(m.state).toBe("chase");
    // Run away far beyond the leash radius.
    const p = w.players.get("p1")!;
    p.x = m.homeX + 40;
    w.hash.update(p);
    run(w, 15_000);
    expect(["idle", "wander", "sleep", "return"]).toContain(m.state);
    expect(m.hp).toBe(m.def.hp);
  });

  it("basic attacks kill a monster; EXP, qi and the kill event go to eligible players only", () => {
    const w = makeWorld(
      [{ id: "d", monsterId: "wild_boar", x: 0, z: 40, radius: 1, count: 1, fixed: true }],
      2,
    );
    w.spawnMonsters(1_000_000);
    const m = [...w.monsters.values()][0]!;
    w.addPlayer(player({ x: 0, z: 42 }));
    w.addPlayer(player({ id: "p2", characterId: "c2", name: "Bravo", x: 0, z: 44 }));
    w.attack("p1", m.id);
    const events: typeof w.events = [];
    for (let i = 0; i < 600 && m.state !== "dead"; i++) {
      w.tick(50, w.now + 50);
      events.push(...w.events);
      w.events = [];
    }
    expect(m.state).toBe("dead");
    const kill = events.find((e) => e.t === "kill");
    expect(kill && kill.t === "kill" && kill.eligible.map((p) => p.id)).toEqual(["p1"]);
    const p1 = w.players.get("p1")!;
    expect(p1.exp + p1.level * 1000).toBeGreaterThan(1000); // gained EXP (rate ×2)
    expect(p1.qi).toBe(Math.round(m.def.level * m.def.qiRate * 2));
    expect(w.players.get("p2")!.qi).toBe(0);
    // Respawns after respawnMs.
    run(w, m.def.respawnMs + 200);
    expect(m.state).not.toBe("dead");
    expect(m.hp).toBe(m.def.hp);
  });

  it("dead players cannot act and respawn only after the timer", () => {
    const w = makeWorld([]);
    w.addPlayer(player());
    w.now = 1_000_000;
    const p = w.players.get("p1")!;
    w.damagePlayer(p, 10_000, false, "x");
    expect(p.dead).toBe(true);
    expect(w.moveTo("p1", 0, 40)).toBe(false);
    expect(w.respawn("p1")).toBe(false);
    run(w, data.config.combat.respawnMs + 100);
    expect(w.respawn("p1")).toBe(true);
    expect(p.hp).toBe(Math.round(p.stats.maxHp * data.config.combat.respawnHpPercent));
  });

  it("equipping a weapon changes stats, range and the visible model", () => {
    const w = makeWorld([]);
    const p = w.addPlayer(player());
    const atk0 = p.stats.atk;
    w.setEquipment("p1", [{ slot: "weapon", def: data.itemById.get("training_crossbow")! }]);
    expect(p.weapon.model).toBe("weapons/crossbow.glb");
    expect(p.weapon.range).toBe(9);
    expect(p.stats.atk).toBe(atk0 + 5);
    w.setEquipment("p1", []);
    expect(p.weapon.model).toBe("");
  });
});

describe("riding (mounts)", () => {
  const horse = () => ({ itemId: "mount_camp_horse", ...data.itemById.get("mount_camp_horse")!.mount! });

  it("a horse adds its speed bonus and the rider covers ground that much faster", () => {
    const w = makeWorld([]);
    const p = w.addPlayer(player());
    w.now = 1_000_000;
    const walk = p.stats.speedMul;
    expect(w.mount("p1", horse())).toBeNull();
    expect(p.stats.speedMul).toBeCloseTo(walk * 1.4);
    w.setMoveIntent("p1", 0, -1);
    const z0 = p.z;
    run(w, 1000);
    expect(z0 - p.z).toBeCloseTo(data.config.movement.walkSpeed * walk * 1.4, 0);
    expect(w.dismount("p1")).toBe(true);
    expect(p.stats.speedMul).toBeCloseTo(walk);
    expect(w.dismount("p1")).toBe(false);
  });

  it("cannot mount in combat; attacking, casting and dying put the rider on foot", () => {
    const w = makeWorld([{ id: "d", monsterId: "wild_boar", x: 0, z: 40, radius: 1, count: 1, fixed: true }]);
    w.spawnMonsters(1_000_000);
    const m = [...w.monsters.values()][0]!;
    const p = w.addPlayer(player({ x: 0, z: 44 }));
    w.now = 1_000_000;
    expect(w.mount("p1", horse())).toBeNull();
    w.attack("p1", m.id);
    for (let i = 0; i < 200 && p.mount; i++) w.tick(50, w.now + 50);
    expect(p.mount).toBeNull();
    expect(p.actionSeq).toBeGreaterThan(0);
    expect(w.mount("p1", horse())).toBe("mount_in_combat");
    // Out of combat again: mount, then a skill cast dismounts.
    w.stop("p1");
    p.lastCombatAt = 0;
    expect(w.mount("p1", horse())).toBeNull();
    p.skills.set("recruit_guard", { level: 1, usable: true, enlightened: false });
    expect(w.useSkill("p1", "recruit_guard").ok).toBe(true);
    expect(p.mount).toBeNull();
    // Death.
    p.lastCombatAt = 0;
    w.mount("p1", horse());
    w.damagePlayer(p, 1e9, false, "x");
    expect(p.mount).toBeNull();
    expect(w.mount("p1", horse())).toBe("dead");
  });
});
