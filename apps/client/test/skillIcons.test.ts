import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gameData } from "@mk7/shared";
import { SKILL_ICONS } from "../src/ui/game/skillIcons.ts";

describe("skill icons", () => {
  it("every player skill has an icon file", () => {
    for (const s of gameData().skills) {
      expect(SKILL_ICONS[s.id], s.id).toBeTruthy();
      const file = resolve(__dirname, `../public/assets/icons/skills/${s.id}.svg`);
      expect(existsSync(file), file).toBe(true);
    }
  });
});
