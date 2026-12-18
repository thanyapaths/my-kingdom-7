import { z } from "zod";
import { DropFilter, EquipSlot } from "./game.ts";

/**
 * Options a client passes when joining a game room. Only identifiers — never results.
 * The access token travels separately (Colyseus `client.auth.token` → Authorization header).
 */
export const JoinOptions = z.object({
  characterId: z.uuid(),
});
export type JoinOptions = z.infer<typeof JoinOptions>;

/** Movement intent: a direction on the x/z plane. The server decides speed and the resulting position. */
export const MoveIntent = z.object({
  dx: z.number().finite().min(-1).max(1),
  dz: z.number().finite().min(-1).max(1),
  seq: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31),
});
export type MoveIntent = z.infer<typeof MoveIntent>;

const Empty = z.object({}).strict();
const Id = z.string().min(1).max(64);
const Coord = z.number().finite().min(-10_000).max(10_000);

/**
 * Every client → server message (GAME_SPEC 0: the client sends intents only; the server validates each one).
 * Unknown types and payloads that fail these schemas are dropped and logged.
 */
export const ClientMessages = {
  move: MoveIntent,
  /** Click on the ground: the server pathfinds on its navgrid. */
  moveTo: z.object({ x: Coord, z: Coord }),
  /** Click on a monster: walk into range and auto-attack. */
  attack: z.object({ targetId: Id }),
  stop: Empty,
  respawn: Empty,
  equip: z.object({ itemId: z.uuid() }),
  unequip: z.object({ slot: EquipSlot }),
  useItem: z.object({ itemId: z.uuid() }),
  claimOverflow: Empty,
  setDropFilter: DropFilter,
  inventory: Empty,
} as const;
export type ClientMessageType = keyof typeof ClientMessages;

export const ServerMessages = {
  /** Sent when the server rejects or corrects something the client did. */
  correction: z.object({ x: z.number(), z: z.number(), seq: z.number().int() }),
  kicked: z.object({ reason: z.enum(["duplicate_login", "server_shutdown"]) }),
} as const;

/** Validate an incoming client message. Returns null for anything malformed (caller logs and drops it). */
export function parseClientMessage<T extends ClientMessageType>(
  type: T,
  payload: unknown,
): z.infer<(typeof ClientMessages)[T]> | null {
  const result = ClientMessages[type].safeParse(payload);
  return result.success ? (result.data as z.infer<(typeof ClientMessages)[T]>) : null;
}
