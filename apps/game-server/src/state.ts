import { schema, t, type SchemaType } from "@colyseus/schema";

/**
 * Anything with a position that clients render: players, monsters, NPCs and followers.
 * Private numbers (EXP, qi, MP, silver, bag) are never in shared state; the owner receives them by message.
 */
export const Entity = schema(
  {
    kind: t.string<"player" | "monster" | "npc" | "follower">(),
    /** Monster definition id or NPC id ("" for players). */
    defId: t.string(),
    name: t.string(),
    level: t.uint16(),
    x: t.float32(),
    z: t.float32(),
    facing: t.float32(),
    moving: t.boolean(),
    hp: t.int32(),
    maxHp: t.int32(),
    dead: t.boolean(),
    /** Weapon model path ("" = unarmed). Changes when the player equips another weapon. */
    weapon: t.string(),
    /** Incremented on every attack so clients replay the attack animation. */
    action: t.uint16(),
    targetId: t.string(),
    /** Players only: last move intent sequence the server applied, for client reconciliation. */
    ackSeq: t.uint32(),
    /** Phase 5: equipment — the player's weapon is +10 and glows (GAME_SPEC 6.1). */
    weaponGlow: t.boolean(),
    // ── phase 5: followers ──
    /** Followers only: the owner's entity id (session id). defId is `merc:<classId>` or `gen:<generalDefId>`. */
    ownerId: t.string(),
    // ── end phase 5: followers ──
    /** Players only: the ridden horse's model (assets/mounts/<mount>.glb), "" on foot. */
    mount: t.string(),
  },
  "Entity",
);
export type Entity = SchemaType<typeof Entity>;

export const WorldState = schema(
  {
    zoneId: t.string(),
    /** Per-client visibility (AOI): each client only receives entities its StateView holds. */
    entities: t.map(Entity).view(),
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
