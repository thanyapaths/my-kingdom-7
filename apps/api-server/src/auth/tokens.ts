import { createHash, randomBytes } from "node:crypto";

/** Opaque random token (refresh / password reset). Only its SHA-256 hash is stored. */
export function newOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
