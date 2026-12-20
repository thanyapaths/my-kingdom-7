import { describe, expect, it } from "vitest";
import { portalEntered, portalLabel } from "../src/game/portals.ts";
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
});
