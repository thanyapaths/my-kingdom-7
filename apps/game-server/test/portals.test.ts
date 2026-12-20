import { describe, expect, it } from "vitest";
import { gameData } from "@mk7/shared";
import { loadZone, portalArrival } from "../src/zones.ts";

const data = gameData();
const zone = (id: string) => loadZone(data.maps.find((m) => m.id === id)!);

describe("warp gates", () => {
  it("every gate leads to a known open-world zone that has a gate leading back", async () => {
    for (const def of data.maps) {
      const z = await loadZone(def);
      for (const p of z.meta.portals) {
        const target = data.maps.find((m) => m.id === p.targetZoneId);
        expect(target, `${def.id}/${p.id}`).toBeDefined();
        expect(target!.kind).toBe("zone");
        if (def.id === "test_plain") continue; // the sandbox plain is one-way
        const back = await loadZone(target!);
        expect(
          back.meta.portals.some((q) => q.targetZoneId === def.id),
          `${target!.id} has no gate back to ${def.id}`,
        ).toBe(true);
        expect(z.grid.isWalkable(p.x, p.z), `${def.id}/${p.id} stands on walkable ground`).toBe(true);
      }
    }
  });

  it("arrival is just inside the gate leading back, on walkable ground, facing into the zone", async () => {
    const qin = await zone("qinling_foothills");
    expect(portalArrival(qin, "changan_outskirts")).toEqual({ x: 0, z: 51, facing: Math.PI });
    const changan = await zone("changan_outskirts");
    const at = portalArrival(changan, "qinling_foothills")!;
    const gate = changan.meta.portals.find((p) => p.targetZoneId === "qinling_foothills")!;
    expect(Math.hypot(at.x - gate.x, at.z - gate.z)).toBeCloseTo(gate.radius + 2.5, 1);
    expect(changan.grid.isWalkable(at.x, at.z)).toBe(true);
    expect(portalArrival(changan, "nowhere")).toBeNull();
  });

  it("the Qinling foothills hold Lv 10–20 monsters only", () => {
    const def = data.maps.find((m) => m.id === "qinling_foothills")!;
    expect(def.recommendedLevel).toEqual({ min: 10, max: 20 });
    const levels = data.spawns.qinling_foothills!.map((s) => data.monsterById.get(s.monsterId)!.level);
    expect(Math.min(...levels)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...levels)).toBeLessThanOrEqual(20);
  });

  it("every field zone holds monsters inside its recommended levels, and the boss at the top", () => {
    for (const def of data.maps.filter((m) => m.recommendedLevel)) {
      const { min, max } = def.recommendedLevel!;
      const levels = (data.spawns[def.id] ?? []).map((s) => data.monsterById.get(s.monsterId)!.level);
      expect(levels.length, def.id).toBeGreaterThan(0);
      expect(Math.min(...levels), def.id).toBeGreaterThanOrEqual(min);
      expect(Math.max(...levels), def.id).toBeLessThanOrEqual(max);
    }
  });

  it("the warp gates chain Chang'an to a Lv 50 zone, each zone starting where the one before ends", async () => {
    const chain = ["changan_outskirts"];
    for (;;) {
      const here = data.maps.find((m) => m.id === chain.at(-1))!;
      const z = await loadZone(here);
      const next = z.meta.portals
        .map((p) => data.maps.find((m) => m.id === p.targetZoneId)!)
        .find((m) => !chain.includes(m.id) && m.recommendedLevel?.min === here.recommendedLevel!.max);
      if (!next) break;
      chain.push(next.id);
    }
    expect(chain).toEqual([
      "changan_outskirts",
      "qinling_foothills",
      "hanzhong_basin",
      "jianmen_pass",
      "bashu_bamboo_forest",
      "min_river_fort",
      "songpan_highlands",
    ]);
    expect(data.maps.find((m) => m.id === chain.at(-1))!.recommendedLevel!.max).toBe(50);
  });

  it("Luoyang and Chengdu are towns joined to each other, each with its own Lv 10–50 route", async () => {
    const gates = async (id: string) => (await zone(id)).meta.portals.map((p) => p.targetZoneId).sort();
    expect(await gates("changan_outskirts")).toContain("luoyang_city");
    expect(await gates("luoyang_city")).toEqual(["changan_outskirts", "chengdu_city", "mangshan_tombs"]);
    expect(await gates("chengdu_city")).toEqual(["dujiang_weir", "luoyang_city"]);
    const routes = {
      luoyang_city: ["mangshan_tombs", "yique_gorge", "hulao_pass"],
      chengdu_city: ["dujiang_weir", "qingcheng_mountain", "emei_foothills"],
    };
    for (const [town, route] of Object.entries(routes)) {
      const t = await zone(town);
      expect(data.spawns[town] ?? [], `${town} has no monsters`).toEqual([]);
      expect(t.grid.has(t.meta.spawnPoints[0]!.x, t.meta.spawnPoints[0]!.z, "safe_zone")).toBe(true);
      expect(t.meta.npcs.length, `${town} has a merchant and a smith`).toBe(2);
      let prev = town;
      let level = 10;
      for (const id of route) {
        const def = data.maps.find((m) => m.id === id)!;
        expect(def.recommendedLevel!.min, id).toBe(level);
        level = def.recommendedLevel!.max;
        expect(await gates(id), id).toContain(prev);
        expect(await gates(prev), prev).toContain(id);
        prev = id;
      }
      expect(level).toBe(50);
    }
  });

  it("arriving through any gate lands on walkable ground outside every gate's ring", async () => {
    for (const def of data.maps.filter((m) => m.kind === "zone")) {
      const z = await loadZone(def);
      for (const p of z.meta.portals) {
        if (def.id === "test_plain") continue;
        const target = await loadZone(data.maps.find((m) => m.id === p.targetZoneId)!);
        const at = portalArrival(target, def.id);
        expect(at, `${def.id} → ${p.targetZoneId}`).not.toBeNull();
        for (const q of target.meta.portals)
          expect(Math.hypot(at!.x - q.x, at!.z - q.z), `${def.id} → ${p.targetZoneId}`).toBeGreaterThan(
            q.radius + 1.5,
          );
      }
    }
  });

  it("every spawn area of the new zones is mostly walkable", async () => {
    for (const id of [
      "hanzhong_basin",
      "jianmen_pass",
      "bashu_bamboo_forest",
      "min_river_fort",
      "songpan_highlands",
    ]) {
      const z = await zone(id);
      for (const s of data.spawns[id]!) {
        let ok = 0;
        let all = 0;
        for (let dx = -s.radius; dx <= s.radius; dx += 1)
          for (let dz = -s.radius; dz <= s.radius; dz += 1) {
            if (dx * dx + dz * dz > s.radius * s.radius) continue;
            all++;
            if (z.grid.isWalkable(s.x + dx, s.z + dz)) ok++;
          }
        expect(ok / all, `${id}/${s.id}`).toBeGreaterThan(0.6);
        expect(z.grid.isWalkable(s.x, s.z), `${id}/${s.id} centre`).toBe(true);
      }
    }
  });
});
