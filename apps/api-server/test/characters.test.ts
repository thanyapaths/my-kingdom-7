import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { bearer, makeApp, register } from "./setup.ts";

let ctx: Awaited<ReturnType<typeof makeApp>>;
let token: string;
beforeEach(async () => {
  ctx = await makeApp();
  token = (await register(ctx.app)).accessToken;
});
afterAll(async () => {
  await ctx?.app.close();
  await ctx?.prisma.$disconnect();
});

const create = (name: string, t = token) =>
  ctx.app.inject({ method: "POST", url: "/characters", headers: bearer(t), payload: { name } });

describe("characters", () => {
  it("creates a recruit with no school at tier 0", async () => {
    const res = await create("ขุนศึก");
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      name: "ขุนศึก",
      level: 1,
      school: null,
      schoolTier: 0,
      zoneId: "changan_outskirts",
    });
    const list = await ctx.app.inject({ method: "GET", url: "/characters", headers: bearer(token) });
    expect(list.json().characters).toHaveLength(1);
    // Placed at the recruit camp spawn point of the starting zone, not at the map origin (the river).
    const row = await ctx.prisma.character.findUniqueOrThrow({ where: { id: res.json().id } });
    expect([row.x, row.z]).toEqual([0, 46]);
  });

  it("allows at most 3 characters per server, even when created concurrently", async () => {
    const results = await Promise.all(["Aa1", "Bb2", "Cc3", "Dd4", "Ee5"].map((n) => create(n)));
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(3);
    expect(
      results.filter((r) => r.statusCode === 409).every((r) => r.json().error === "character_limit_reached"),
    ).toBe(true);
  });

  it("names are unique per server", async () => {
    expect((await create("Wei")).statusCode).toBe(201);
    const other = (await register(ctx.app, "other@example.com")).accessToken;
    const dup = await create("Wei", other);
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe("name_taken");
  });

  it("rejects invalid names", async () => {
    expect((await create("a")).statusCode).toBe(400);
    expect((await create("has space")).statusCode).toBe(400);
  });

  it("deletes and selects only the caller's own characters", async () => {
    const mine = (await create("Mine")).json();
    const other = (await register(ctx.app, "other@example.com")).accessToken;
    const theirs = (await create("Theirs", other)).json();
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: `/characters/${theirs.id}/select`,
          headers: bearer(token),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await ctx.app.inject({ method: "DELETE", url: `/characters/${theirs.id}`, headers: bearer(token) }))
        .statusCode,
    ).toBe(404);
    const sel = await ctx.app.inject({
      method: "POST",
      url: `/characters/${mine.id}/select`,
      headers: bearer(token),
    });
    expect(sel.statusCode).toBe(200);
    expect(sel.json().zoneId).toBe("changan_outskirts");
    expect(
      (await ctx.app.inject({ method: "DELETE", url: `/characters/${mine.id}`, headers: bearer(token) }))
        .statusCode,
    ).toBe(204);
    expect(
      (await ctx.app.inject({ method: "GET", url: "/characters", headers: bearer(token) })).json().characters,
    ).toHaveLength(0);
    const audits = await ctx.prisma.auditLog.findMany({ where: { action: "character.delete" } });
    expect(audits).toHaveLength(1);
  });

  it("requires a token", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/characters" })).statusCode).toBe(401);
  });
});
