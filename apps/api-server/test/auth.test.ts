import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { verifyAccessToken } from "@mk7/shared/auth";
import { bearer, makeApp, PASSWORD, register, testEnv } from "./setup.ts";

let ctx: Awaited<ReturnType<typeof makeApp>>;
beforeEach(async () => {
  ctx = await makeApp();
});
afterAll(async () => {
  await ctx?.app.close();
  await ctx?.prisma.$disconnect();
});

const login = (email: string, password: string, ip = "10.0.0.1") =>
  ctx.app.inject({ method: "POST", url: "/auth/login", payload: { email, password }, remoteAddress: ip });

describe("register", () => {
  it("creates an account with an argon2 hash and returns tokens", async () => {
    const tokens = await register(ctx.app);
    const claims = await verifyAccessToken(tokens.accessToken, testEnv.JWT_SECRET);
    expect(claims?.typ).toBe("access");
    const account = await ctx.prisma.account.findUniqueOrThrow({ where: { email: "player@example.com" } });
    expect(account.passwordHash.startsWith("$argon2id$")).toBe(true);
    expect(account.passwordHash).not.toContain(PASSWORD);
  });
  it("rejects duplicate emails (case-insensitive)", async () => {
    await register(ctx.app);
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "PLAYER@example.com", password: PASSWORD, acceptTerms: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("email_taken");
  });
  it("rejects malformed bodies", async () => {
    for (const payload of [
      {},
      { email: "x", password: PASSWORD, acceptTerms: true },
      { email: "a@b.co", password: "1", acceptTerms: true },
    ]) {
      const res = await ctx.app.inject({ method: "POST", url: "/auth/register", payload });
      expect(res.statusCode).toBe(400);
    }
  });
});

describe("login", () => {
  it("succeeds with the right password and fails with a wrong one", async () => {
    await register(ctx.app);
    expect((await login("player@example.com", PASSWORD)).statusCode).toBe(200);
    const bad = await login("player@example.com", "wrong-password");
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error).toBe("invalid_credentials");
    expect((await login("nobody@example.com", PASSWORD)).statusCode).toBe(401);
  });

  it("locks after 5 wrong passwords within 15 minutes, even for the right password", async () => {
    await register(ctx.app);
    for (let i = 0; i < 4; i++) expect((await login("player@example.com", "wrong")).statusCode).toBe(401);
    const fifth = await login("player@example.com", "wrong");
    expect(fifth.statusCode).toBe(429);
    expect(fifth.json().error).toBe("account_locked");
    const right = await login("player@example.com", PASSWORD);
    expect(right.statusCode).toBe(429);
    expect(right.json().retryAfterSeconds).toBeGreaterThan(0);
  });

  it("unlocks after the 15 minute window", async () => {
    await register(ctx.app);
    for (let i = 0; i < 5; i++) await login("player@example.com", "wrong");
    expect((await login("player@example.com", PASSWORD)).statusCode).toBe(429);
    ctx.clock.advance(15 * 60 * 1000 + 1000);
    expect((await login("player@example.com", PASSWORD)).statusCode).toBe(200);
  });

  it("keys the lock by IP + account", async () => {
    await register(ctx.app);
    for (let i = 0; i < 5; i++) await login("player@example.com", "wrong", "10.0.0.1");
    expect((await login("player@example.com", PASSWORD, "10.0.0.1")).statusCode).toBe(429);
    expect((await login("player@example.com", PASSWORD, "10.0.0.2")).statusCode).toBe(200);
  });

  it("a successful login resets the failure counter", async () => {
    await register(ctx.app);
    for (let i = 0; i < 4; i++) await login("player@example.com", "wrong");
    expect((await login("player@example.com", PASSWORD)).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) expect((await login("player@example.com", "wrong")).statusCode).toBe(401);
  });

  it("a second login kicks the first session", async () => {
    const first = await register(ctx.app);
    const second = (await login("player@example.com", PASSWORD)).json();
    const meOld = await ctx.app.inject({
      method: "GET",
      url: "/account/me",
      headers: bearer(first.accessToken),
    });
    expect(meOld.statusCode).toBe(401);
    expect(meOld.json().error).toBe("session_replaced");
    const refreshOld = await ctx.app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(refreshOld.statusCode).toBe(401);
    const meNew = await ctx.app.inject({
      method: "GET",
      url: "/account/me",
      headers: bearer(second.accessToken),
    });
    expect(meNew.statusCode).toBe(200);
  });
});

describe("refresh", () => {
  it("rotates the refresh token on every use", async () => {
    const t0 = await register(ctx.app);
    const r1 = await ctx.app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: t0.refreshToken },
    });
    expect(r1.statusCode).toBe(200);
    const t1 = r1.json();
    expect(t1.refreshToken).not.toBe(t0.refreshToken);
    const r2 = await ctx.app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: t1.refreshToken },
    });
    expect(r2.statusCode).toBe(200);
  });

  it("reusing an old refresh token ends the whole session", async () => {
    const t0 = await register(ctx.app);
    const t1 = (
      await ctx.app.inject({
        method: "POST",
        url: "/auth/refresh",
        payload: { refreshToken: t0.refreshToken },
      })
    ).json();
    const reuse = await ctx.app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: t0.refreshToken },
    });
    expect(reuse.statusCode).toBe(401);
    const after = await ctx.app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: t1.refreshToken },
    });
    expect(after.statusCode).toBe(401);
    const me = await ctx.app.inject({ method: "GET", url: "/account/me", headers: bearer(t1.accessToken) });
    expect(me.statusCode).toBe(401);
  });

  it("only one of two concurrent refreshes with the same token succeeds", async () => {
    const t0 = await register(ctx.app);
    const results = await Promise.all(
      [0, 1].map(() =>
        ctx.app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken: t0.refreshToken } }),
      ),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  });

  it("rejects expired refresh tokens", async () => {
    const t0 = await register(ctx.app);
    await ctx.prisma.refreshToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const r = await ctx.app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: t0.refreshToken },
    });
    expect(r.statusCode).toBe(401);
  });

  it("logout ends the session", async () => {
    const t0 = await register(ctx.app);
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/auth/logout",
          payload: { refreshToken: t0.refreshToken },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (await ctx.app.inject({ method: "GET", url: "/account/me", headers: bearer(t0.accessToken) }))
        .statusCode,
    ).toBe(401);
  });
});

describe("password reset", () => {
  const resetToken = () => {
    const text = ctx.mailer.sent.at(-1)!.text;
    return decodeURIComponent(/reset=([^\s]+)/.exec(text)![1]!);
  };

  it("emails a 30-minute link and changes the password once", async () => {
    await register(ctx.app);
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: "player@example.com" },
    });
    expect(res.statusCode).toBe(202);
    const token = resetToken();
    const row = await ctx.prisma.passwordResetToken.findFirstOrThrow();
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(29 * 60 * 1000);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThanOrEqual(30 * 60 * 1000 + 1000);
    expect(row.tokenHash).not.toBe(token);

    const ok = await ctx.app.inject({
      method: "POST",
      url: "/auth/reset-password",
      payload: { token, newPassword: "a-brand-new-password" },
    });
    expect(ok.statusCode).toBe(204);
    expect((await login("player@example.com", PASSWORD)).statusCode).toBe(401);
    expect((await login("player@example.com", "a-brand-new-password")).statusCode).toBe(200);
    const again = await ctx.app.inject({
      method: "POST",
      url: "/auth/reset-password",
      payload: { token, newPassword: "another-password-1" },
    });
    expect(again.statusCode).toBe(400);
  });

  it("does not reveal whether an email exists", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: "nobody@example.com" },
    });
    expect(res.statusCode).toBe(202);
    expect(ctx.mailer.sent).toHaveLength(0);
  });

  it("rejects expired reset tokens", async () => {
    await register(ctx.app);
    await ctx.app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: "player@example.com" },
    });
    await ctx.prisma.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    const r = await ctx.app.inject({
      method: "POST",
      url: "/auth/reset-password",
      payload: { token: resetToken(), newPassword: "a-brand-new-password" },
    });
    expect(r.statusCode).toBe(400);
  });
});

describe("protected routes", () => {
  it("reject missing and forged tokens", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/account/me" })).statusCode).toBe(401);
    expect(
      (await ctx.app.inject({ method: "GET", url: "/account/me", headers: bearer("abc.def.ghi") }))
        .statusCode,
    ).toBe(401);
  });
  it("PDPA delete request logs the account out", async () => {
    const t = await register(ctx.app);
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/account/delete-request",
          headers: bearer(t.accessToken),
        })
      ).statusCode,
    ).toBe(202);
    const a = await ctx.prisma.account.findFirstOrThrow();
    expect(a.status).toBe("deletion_requested");
    expect(
      (await ctx.app.inject({ method: "GET", url: "/account/me", headers: bearer(t.accessToken) }))
        .statusCode,
    ).toBe(401);
  });
});
