import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gameData } from "@mk7/shared";
import { lookFor } from "../src/game/entities.ts";

// jsdom gives import.meta.url an http: scheme, so resolve from the test runner's cwd (apps/client) instead.
const assets = resolve(process.cwd().endsWith("client") ? "." : "apps/client", "public/assets") + "/";

describe("entity models", () => {
  const data = gameData();
  const looks = [
    ...data.monsters.map((m) => ({ id: `monster:${m.id}`, look: lookFor("monster", m.id) })),
    ...data.npcs.map((n) => ({ id: `npc:${n.id}`, look: lookFor("npc", n.id) })),
    ...[...data.followers.generalById.keys()].map((g) => ({
      id: `gen:${g}`,
      look: lookFor("follower", `gen:${g}`),
    })),
    ...[...data.followers.classById.keys()].map((c) => ({
      id: `merc:${c}`,
      look: lookFor("follower", `merc:${c}`),
    })),
    { id: "player", look: lookFor("player", "") },
  ];

  it("points every monster, NPC, follower and player at a model file that exists", () => {
    const missing = looks.flatMap(({ id, look }) =>
      [look.model, look.weapon]
        .filter((p): p is string => !!p && !existsSync(assets + p))
        .map((p) => `${id} → ${p}`),
    );
    expect(missing).toEqual([]);
  });

  it("dresses each kind of character in its outfit", () => {
    expect(lookFor("player", "").model).toBe("characters/humanoid.glb");
    expect(lookFor("monster", "bandit_scout").model).toBe("characters/bandit.glb");
    expect(lookFor("monster", "bandit_chief").model).toBe("characters/soldier.glb");
    expect(lookFor("npc", "drill_instructor").model).toBe("characters/soldier.glb");
    expect(lookFor("npc", "camp_merchant").model).toBe("characters/scholar.glb");
    expect(lookFor("npc", "master_taoist").model).toBe("characters/scholar.glb");
  });
});
