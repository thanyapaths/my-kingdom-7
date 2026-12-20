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
});
