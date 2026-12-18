import { createPrismaClient, type PrismaClient } from "../src/index.ts";

export function testPrisma(): PrismaClient {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL missing");
  return createPrismaClient(url);
}

/** Empties every table touched by tests. */
export async function resetDb(prisma: PrismaClient) {
  await prisma.$executeRawUnsafe(
    'TRUNCATE "AuditLog", "Character", "PasswordResetToken", "RefreshToken", "Account", "CourtJobRun" CASCADE',
  );
}
