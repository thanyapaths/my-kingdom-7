import { verifyAccessToken } from "@mk7/shared/auth";
import { JoinOptions } from "@mk7/shared";

export interface JoinCharacter {
  id: string;
  accountId: string;
  serverId: string;
  name: string;
  zoneId: string;
  level: number;
  x: number;
  z: number;
  facing: number;
}

/** What the game server needs from the database to authorise a join. Injected so it can be faked. */
export interface JoinRepo {
  activeSession(accountId: string): Promise<{ activeSessionId: string | null; status: string } | null>;
  character(id: string): Promise<JoinCharacter | null>;
}

export type JoinResult =
  | { ok: true; accountId: string; sessionId: string; character: JoinCharacter }
  | {
      ok: false;
      reason:
        | "no_token"
        | "bad_token"
        | "session_replaced"
        | "banned"
        | "bad_options"
        | "not_your_character"
        | "wrong_zone";
    };

/**
 * Authorise a join (GAME_SPEC phase 1: "เข้า game room ไม่ได้ถ้าไม่มี token").
 * Requires a valid access token for the account's live session and a character the account owns on this server.
 */
export async function authoriseJoin(
  token: string | undefined,
  rawOptions: unknown,
  ctx: { secret: string; serverId: string; zoneId: string; repo: JoinRepo },
): Promise<JoinResult> {
  if (!token) return { ok: false, reason: "no_token" };
  const claims = await verifyAccessToken(token, ctx.secret);
  if (!claims) return { ok: false, reason: "bad_token" };
  const options = JoinOptions.safeParse(rawOptions);
  if (!options.success) return { ok: false, reason: "bad_options" };

  const account = await ctx.repo.activeSession(claims.sub);
  if (!account || account.activeSessionId !== claims.sid) return { ok: false, reason: "session_replaced" };
  if (account.status === "banned") return { ok: false, reason: "banned" };

  const character = await ctx.repo.character(options.data.characterId);
  if (!character || character.accountId !== claims.sub || character.serverId !== ctx.serverId) {
    return { ok: false, reason: "not_your_character" };
  }
  if (character.zoneId !== ctx.zoneId) return { ok: false, reason: "wrong_zone" };
  return { ok: true, accountId: claims.sub, sessionId: claims.sid, character };
}
