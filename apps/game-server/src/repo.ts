import type { PrismaClient } from "@mk7/db";
import type { JoinRepo } from "./auth.ts";

export function prismaJoinRepo(prisma: PrismaClient): JoinRepo {
  return {
    activeSession: (accountId) =>
      prisma.account.findUnique({
        where: { id: accountId },
        select: { activeSessionId: true, status: true },
      }),
    character: async (id) => {
      const c = await prisma.character.findUnique({ where: { id } });
      return (
        c && {
          id: c.id,
          accountId: c.accountId,
          serverId: c.serverId,
          name: c.name,
          zoneId: c.zoneId,
          level: c.level,
          x: c.x,
          z: c.z,
          facing: c.facing,
        }
      );
    },
  };
}

export function prismaSavePosition(prisma: PrismaClient) {
  return async (characterId: string, pos: { x: number; z: number; facing: number; zoneId: string }) => {
    await prisma.character.update({ where: { id: characterId }, data: pos });
  };
}
