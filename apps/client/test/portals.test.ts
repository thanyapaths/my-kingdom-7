import { describe, expect, it } from "vitest";
import { portalEntered, portalLabel } from "../src/game/portals.ts";
import { portalOnMinimap } from "../src/game/minimap.ts";
import { sandboxRecast } from "../src/game/session.ts";
import { setLocale } from "../src/i18n.ts";

const gates = [{ id: "g", x: 10, z: 0, radius: 2.5, targetZoneId: "qinling_foothills" }];

describe("warp gates on the client", () => {
  it("fires once when stepping into a ring, and again only after stepping out", () => {
    let inside: string | null = null;
    const walk = (x: number) => {
      const r = portalEntered(gates, { x, z: 0 }, inside);
      inside = r.inside;
      return r.entered?.id ?? null;
    };
    expect(walk(5)).toBeNull();
    expect(walk(7.6)).toBe("g");
    expect(walk(9)).toBeNull(); // still inside: not resent every frame
    expect(walk(6)).toBeNull(); // out again
    expect(walk(8)).toBe("g");
  });

  it("labels a gate with where it leads and the recommended levels", () => {
    setLocale("th");
    expect(portalLabel("qinling_foothills")).toBe("ไป เชิงเขาฉินหลิง · Lv 10–20");
    setLocale("en");
    expect(portalLabel("qinling_foothills")).toBe("To Qinling Foothills · Lv 10–20");
    expect(portalLabel("graduation_camp")).toBe("To Bandit Camp (Graduation Battle)");
  });

  it("labels the new Lv 20–50 zones", () => {
    setLocale("th");
    expect(portalLabel("hanzhong_basin")).toBe("ไป แอ่งฮั่นจง · Lv 20–26");
    expect(portalLabel("songpan_highlands")).toBe("ไป ที่ราบสูงซงพาน · Lv 44–50");
  });

  it("keeps a gate on the minimap: in place when near, pinned to the rim in its direction when far", () => {
    const alpha = Math.PI / 2; // camera south of the player looking north: north is up
    const near = portalOnMinimap(0, -10, alpha);
    expect(near.inView).toBe(true);
    expect(near.x).toBeCloseTo(0);
    expect(near.y).toBeCloseTo(-10);
    const far = portalOnMinimap(0, -100, alpha);
    expect(far.inView).toBe(false);
    expect(far.x).toBeCloseTo(0);
    expect(far.y).toBeLessThan(-20);
    expect(Math.hypot(far.x, far.y)).toBeLessThan(28);
  });

  it("the sandbox previews each field zone with its own monsters", () => {
    expect(sandboxRecast("changan_outskirts")).toEqual({});
    expect(sandboxRecast("qinling_foothills")).toMatchObject({
      wild_boar: "tusked_boar",
      bandit_chief: "bandit_captain",
    });
    expect(sandboxRecast("songpan_highlands")).toEqual({
      wild_boar: "highland_boar",
      grey_wolf: "snow_wolf",
      bandit_scout: "tubo_raider",
      bandit_chief: "tubo_warlord",
      training_dummy: "qiang_warrior",
    });
  });
});
