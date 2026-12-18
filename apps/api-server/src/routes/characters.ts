import type { FastifyInstance } from "fastify";
import { CharacterIdParam, CreateCharacterBody, type CharacterSummary } from "@mk7/shared";
import type { Character } from "@mk7/db";
import { requireAuth } from "../auth/guard.ts";
import { HttpError, parse } from "../http.ts";
import { audit } from "../audit.ts";

function summary(c: Character): CharacterSummary {
  return {
    id: c.id,
    name: c.name,
    level: c.level,
    school: c.school,
    schoolTier: c.schoolTier,
    zoneId: c.zoneId,
    createdAt: c.createdAt.toISOString(),
  };
}

export async function characterRoutes(app: FastifyInstance) {
  const { prisma, env, data } = app.deps;
  const cfg = data.config.character;
  app.addHook("preHandler", requireAuth);

  app.get("/", async (req) => {
    const list = await prisma.character.findMany({
      where: { accountId: req.auth!.accountId, serverId: env.SERVER_ID },
      orderBy: { createdAt: "asc" },
    });
    return { characters: list.map(summary), maxCharacters: cfg.maxPerAccountPerServer };
  });

  app.post("/", async (req, reply) => {
    const body = parse(CreateCharacterBody, req.body);
    const accountId = req.auth!.accountId;
    const zone = data.maps.find((m) => m.id === cfg.startingZoneId);
    if (!zone) throw new Error(`starting zone ${cfg.startingZoneId} missing from maps.json`);
    try {
      const created = await prisma.$transaction(async (tx) => {
        // Lock the account row so concurrent creates cannot exceed the per-server limit.
        await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${accountId}::uuid FOR UPDATE`;
        const count = await tx.character.count({ where: { accountId, serverId: env.SERVER_ID } });
        if (count >= cfg.maxPerAccountPerServer) throw new HttpError(409, "character_limit_reached");
        const c = await tx.character.create({
          data: {
            accountId,
            serverId: env.SERVER_ID,
            name: body.name,
            // Every character starts as a recruit (ทหารฝึกหัด): no school, tier 0 (GAME_SPEC 4.3.1).
            school: null,
            schoolTier: 0,
            stats: cfg.startingStats,
            zoneId: zone.id,
            x: 0,
            z: 0,
          },
        });
        await audit(tx, {
          actorId: accountId,
          action: "character.create",
          payload: { characterId: c.id, name: c.name },
          ip: req.ip,
        });
        return c;
      });
      return reply.status(201).send(summary(created));
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") throw new HttpError(409, "name_taken");
      throw e;
    }
  });

  app.delete("/:id", async (req, reply) => {
    const { id } = parse(CharacterIdParam, req.params);
    const accountId = req.auth!.accountId;
    await prisma.$transaction(async (tx) => {
      const c = await tx.character.findFirst({ where: { id, accountId, serverId: env.SERVER_ID } });
      if (!c) throw new HttpError(404, "character_not_found");
      await tx.character.delete({ where: { id } });
      // TODO(GAME_SPEC 13): decide on a restore window before deletion becomes final.
      await audit(tx, {
        actorId: accountId,
        action: "character.delete",
        payload: { characterId: id, name: c.name, level: c.level },
        ip: req.ip,
      });
    });
    return reply.status(204).send();
  });

  /** Confirms the character belongs to the caller and tells the client which zone to join. */
  app.post("/:id/select", async (req) => {
    const { id } = parse(CharacterIdParam, req.params);
    const c = await prisma.character.findFirst({
      where: { id, accountId: req.auth!.accountId, serverId: env.SERVER_ID },
    });
    if (!c) throw new HttpError(404, "character_not_found");
    return { character: summary(c), zoneId: c.zoneId };
  });
}
