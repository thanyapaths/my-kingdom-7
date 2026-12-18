import { schema, t, type SchemaType } from "@colyseus/schema";

export const PlayerState = schema(
  {
    characterId: t.string(),
    name: t.string(),
    level: t.number(),
    x: t.number(),
    z: t.number(),
    facing: t.number(),
    moving: t.boolean(),
    /** Last move intent sequence the server applied, for client reconciliation. */
    ackSeq: t.number(),
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

export const WorldState = schema(
  {
    zoneId: t.string(),
    players: t.map(PlayerState),
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
