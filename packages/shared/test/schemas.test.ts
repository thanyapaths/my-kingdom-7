import { describe, expect, it } from "vitest";
import { CharacterName, LoginBody, RegisterBody } from "../schemas/api.ts";
import { parseClientMessage } from "../schemas/messages.ts";
import { loadGameData } from "../gameData.ts";

describe("data files", () => {
  it("all load and validate", () => {
    const d = loadGameData();
    expect(d.config.character.maxPerAccountPerServer).toBe(3);
    expect(d.config.auth.maxFailedLogins).toBe(5);
  });
  it("school tiers reference existing trial quests, and the graduation quest has its instance", () => {
    const d = loadGameData();
    for (const t of d.schoolTiers.tiers)
      if (t.trialQuestId) expect(d.quests.some((q) => q.id === t.trialQuestId)).toBe(true);
    const grad = d.quests.find((q) => q.unlocks === "choose_school")!;
    expect(d.maps.find((m) => m.id === grad.instanceZoneId)?.kind).toBe("instance");
  });
});

describe("phase 3 client messages", () => {
  it("validate skill, quest and school intents", () => {
    expect(parseClientMessage("useSkill", { skillId: "recruit_guard" })).not.toBeNull();
    expect(parseClientMessage("useSkill", { skillId: "x", x: 1e9, z: 0 })).toBeNull();
    expect(parseClientMessage("setHotbar", { slots: Array(11).fill(null) })).toBeNull();
    expect(parseClientMessage("allocateStats", { str: 1, agi: 0, int: 0, vit: 0, spi: -1 })).toBeNull();
    expect(parseClientMessage("choosePath", { slot: "third", pathId: "naga" })).toBeNull();
    expect(parseClientMessage("startGraduation", { zoneId: "x" })).toBeNull();
    expect(
      parseClientMessage("buy", { npcId: "camp_merchant", itemId: "hp_potion_small", qty: 0 }),
    ).toBeNull();
  });
});

describe("API schemas", () => {
  it("normalises email and requires accepting terms", () => {
    expect(
      RegisterBody.parse({ email: " A@Example.com ", password: "12345678", acceptTerms: true }).email,
    ).toBe("a@example.com");
    expect(RegisterBody.safeParse({ email: "a@example.com", password: "12345678" }).success).toBe(false);
    expect(
      RegisterBody.safeParse({ email: "a@example.com", password: "short", acceptTerms: true }).success,
    ).toBe(false);
    expect(LoginBody.safeParse({ email: "not-an-email", password: "x" }).success).toBe(false);
  });
  it("accepts Thai and Latin character names only", () => {
    expect(CharacterName.safeParse("ขุนศึก").success).toBe(true);
    expect(CharacterName.safeParse("Wei99").success).toBe(true);
    expect(CharacterName.safeParse("a").success).toBe(false);
    expect(CharacterName.safeParse("bad name").success).toBe(false);
    expect(CharacterName.safeParse("<script>").success).toBe(false);
  });
});

describe("client messages", () => {
  it("drops malformed move intents", () => {
    expect(parseClientMessage("move", { dx: 1, dz: 0, seq: 1 })).toEqual({ dx: 1, dz: 0, seq: 1 });
    expect(parseClientMessage("move", { dx: 50, dz: 0, seq: 1 })).toBeNull();
    expect(parseClientMessage("move", { dx: "1", dz: 0, seq: 1 })).toBeNull();
    expect(parseClientMessage("move", { x: 100, z: 100 })).toBeNull();
  });
});
