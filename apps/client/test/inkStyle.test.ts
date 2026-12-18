import { describe, expect, it } from "vitest";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { inkQualityFromEnv, paperShift, parseInkQuality } from "../src/game/inkStyle.ts";

describe("ink style settings", () => {
  it("parses the quality from the URL first, then storage, defaulting to full", () => {
    const store = (v: string | null) => ({ getItem: () => v });
    expect(inkQualityFromEnv("?ink=0", store("2"))).toBe(0);
    expect(inkQualityFromEnv("?ink=1", store(null))).toBe(1);
    expect(inkQualityFromEnv("", store("0"))).toBe(0);
    expect(inkQualityFromEnv("", store(null))).toBe(2);
    expect(parseInkQuality("off")).toBe(0);
    expect(parseInkQuality("lite")).toBe(1);
    expect(parseInkQuality("garbage")).toBe(2);
  });

  it("paper shift desaturates and warms colours", () => {
    const g = paperShift(new Color3(0.2, 0.8, 0.2));
    expect(g.g - g.r).toBeLessThan(0.6); // less saturated than the input
    const w = paperShift(new Color3(0.5, 0.5, 0.5));
    expect(w.r).toBeGreaterThan(w.b); // warm
  });
});
