import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/guard.ts";
import { audit } from "../audit.ts";

export async function accountRoutes(app: FastifyInstance) {
  const { prisma } = app.deps;
  app.addHook("preHandler", requireAuth);

  app.get("/me", async (req) => {
    const a = await prisma.account.findUniqueOrThrow({ where: { id: req.auth!.accountId } });
    return {
      id: a.id,
      email: a.email,
      emailVerified: a.emailVerified,
      status: a.status,
      createdAt: a.createdAt,
    };
  });

  /**
   * PDPA: the player can ask for their account to be deleted. The account is flagged and logged out;
   * TODO(GAME_SPEC 14): define the grace period and the job that erases personal data after legal review.
   */
  app.post("/delete-request", async (req, reply) => {
    const accountId = req.auth!.accountId;
    await prisma.$transaction(async (tx) => {
      await tx.account.update({
        where: { id: accountId },
        data: { status: "deletion_requested", deletionRequestedAt: new Date(), activeSessionId: null },
      });
      await tx.refreshToken.updateMany({
        where: { accountId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await audit(tx, { actorId: accountId, action: "account.deletion_requested", ip: req.ip });
    });
    return reply.status(202).send({ ok: true });
  });
}
