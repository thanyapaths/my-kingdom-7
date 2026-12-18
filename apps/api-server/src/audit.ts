import type { Prisma, PrismaClient } from "@mk7/db";

type Db = PrismaClient | Prisma.TransactionClient;

export function audit(
  db: Db,
  entry: { actorId: string | null; action: string; payload?: Prisma.InputJsonValue; ip?: string },
) {
  return db.auditLog.create({
    data: {
      actorId: entry.actorId,
      action: entry.action,
      payload: entry.payload ?? {},
      ip: entry.ip ?? null,
    },
  });
}
