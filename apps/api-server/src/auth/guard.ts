import type { FastifyRequest } from "fastify";
import { verifyAccessToken } from "@mk7/shared/auth";
import { HttpError } from "../http.ts";

/**
 * preHandler: requires a valid access token whose session is still the account's active session.
 * A newer login elsewhere makes older tokens fail here (GAME_SPEC 3.1 "login ซ้อน → เตะ session เก่า").
 */
export async function requireAuth(req: FastifyRequest): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw new HttpError(401, "unauthorized");
  const claims = await verifyAccessToken(header.slice(7), req.server.deps.env.JWT_SECRET);
  if (!claims) throw new HttpError(401, "unauthorized");
  const account = await req.server.deps.prisma.account.findUnique({
    where: { id: claims.sub },
    select: { status: true, activeSessionId: true },
  });
  if (!account || account.activeSessionId !== claims.sid) throw new HttpError(401, "session_replaced");
  if (account.status === "banned") throw new HttpError(403, "account_banned");
  req.auth = { accountId: claims.sub, sessionId: claims.sid };
}
