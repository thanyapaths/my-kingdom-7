import { SignJWT, jwtVerify } from "jose";
import { AccessTokenClaims } from "../schemas/api.ts";

const ALG = "HS256";
const ISSUER = "mk7-api";
const AUDIENCE = "mk7";

function key(secret: string): Uint8Array {
  if (secret.length < 32) throw new Error("JWT secret must be at least 32 characters");
  return new TextEncoder().encode(secret);
}

/** Issued only by api-server. */
export async function signAccessToken(
  claims: { accountId: string; sessionId: string },
  secret: string,
  ttlSeconds: number,
): Promise<string> {
  return new SignJWT({ sid: claims.sessionId, typ: "access" })
    .setProtectedHeader({ alg: ALG })
    .setSubject(claims.accountId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key(secret));
}

/** Verified by api-server and game-server. Returns null for any invalid, expired or malformed token. */
export async function verifyAccessToken(token: string, secret: string): Promise<AccessTokenClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: [ALG],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    const parsed = AccessTokenClaims.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
