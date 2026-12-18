import { describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { signAccessToken, verifyAccessToken } from "../auth/jwt.ts";

const secret = "x".repeat(40);

describe("access tokens", () => {
  it("round-trips claims", async () => {
    const t = await signAccessToken({ accountId: "acc", sessionId: "sess" }, secret, 60);
    expect(await verifyAccessToken(t, secret)).toMatchObject({ sub: "acc", sid: "sess", typ: "access" });
  });
  it("rejects a token signed with another secret", async () => {
    const t = await signAccessToken({ accountId: "acc", sessionId: "sess" }, "y".repeat(40), 60);
    expect(await verifyAccessToken(t, secret)).toBeNull();
  });
  it("rejects expired, garbage and alg-none tokens", async () => {
    const expired = await new SignJWT({ sid: "s", typ: "access" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("a")
      .setIssuer("mk7-api")
      .setAudience("mk7")
      .setExpirationTime(Math.floor(Date.now() / 1000) - 10)
      .sign(new TextEncoder().encode(secret));
    expect(await verifyAccessToken(expired, secret)).toBeNull();
    expect(await verifyAccessToken("garbage", secret)).toBeNull();
    const none =
      Buffer.from('{"alg":"none"}').toString("base64url") +
      "." +
      Buffer.from('{"sub":"a","sid":"s","typ":"access"}').toString("base64url") +
      ".";
    expect(await verifyAccessToken(none, secret)).toBeNull();
  });
});
