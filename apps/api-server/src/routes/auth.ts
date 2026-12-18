import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { signAccessToken } from "@mk7/shared/auth";
import { ForgotPasswordBody, LoginBody, RefreshBody, RegisterBody, ResetPasswordBody } from "@mk7/shared";
import type { Prisma } from "@mk7/db";
import { HttpError, parse } from "../http.ts";
import { getDummyHash, hashPassword, verifyPassword } from "../auth/passwords.ts";
import { hashToken, newOpaqueToken } from "../auth/tokens.ts";
import { audit } from "../audit.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function authRoutes(app: FastifyInstance) {
  const { env, prisma, throttle, mailer } = app.deps;

  async function issueTokens(tx: Prisma.TransactionClient, accountId: string, sessionId: string) {
    const refreshToken = newOpaqueToken();
    await tx.refreshToken.create({
      data: {
        accountId,
        sessionId,
        tokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * DAY_MS),
      },
    });
    const accessToken = await signAccessToken(
      { accountId, sessionId },
      env.JWT_SECRET,
      env.ACCESS_TOKEN_TTL_SECONDS,
    );
    return { accessToken, accessTokenExpiresIn: env.ACCESS_TOKEN_TTL_SECONDS, refreshToken };
  }

  /** Starts a new session: older sessions lose their refresh tokens and their access tokens stop working. */
  function startSession(accountId: string, req: FastifyRequest, action: string) {
    const sessionId = randomUUID();
    return prisma.$transaction(async (tx) => {
      await tx.refreshToken.updateMany({
        where: { accountId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.account.update({ where: { id: accountId }, data: { activeSessionId: sessionId } });
      await audit(tx, { actorId: accountId, action, payload: { sessionId }, ip: req.ip });
      return issueTokens(tx, accountId, sessionId);
    });
  }

  app.post("/register", async (req, reply) => {
    const body = parse(RegisterBody, req.body);
    const passwordHash = await hashPassword(body.password);
    try {
      const account = await prisma.account.create({
        data: { email: body.email, passwordHash, termsAcceptedAt: new Date() },
      });
      const tokens = await startSession(account.id, req, "account.register");
      return reply.status(201).send(tokens);
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") throw new HttpError(409, "email_taken");
      throw e;
    }
  });

  app.post("/login", async (req) => {
    const body = parse(LoginBody, req.body);
    const key = `${req.ip}|${body.email}`;
    const locked = await throttle.lockedFor(key);
    if (locked > 0) throw new HttpError(429, "account_locked", { retryAfterSeconds: locked });

    const account = await prisma.account.findUnique({ where: { email: body.email } });
    const ok = await verifyPassword(account?.passwordHash ?? (await getDummyHash()), body.password);
    if (!account || !ok) {
      await throttle.recordFailure(key);
      await audit(prisma, { actorId: account?.id ?? null, action: "account.login_failed", ip: req.ip });
      const nowLocked = await throttle.lockedFor(key);
      if (nowLocked > 0) throw new HttpError(429, "account_locked", { retryAfterSeconds: nowLocked });
      throw new HttpError(401, "invalid_credentials");
    }
    if (account.status === "banned") throw new HttpError(403, "account_banned");
    await throttle.reset(key);
    return startSession(account.id, req, "account.login");
  });

  app.post("/refresh", async (req) => {
    const body = parse(RefreshBody, req.body);
    const tokenHash = hashToken(body.refreshToken);
    const stored = await prisma.refreshToken.findUnique({ where: { tokenHash }, include: { account: true } });
    if (!stored) throw new HttpError(401, "invalid_refresh_token");

    if (stored.revokedAt) {
      // Reuse of a rotated token: treat the session as stolen and end it.
      await prisma.$transaction([
        prisma.refreshToken.updateMany({
          where: { sessionId: stored.sessionId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
        prisma.account.updateMany({
          where: { id: stored.accountId, activeSessionId: stored.sessionId },
          data: { activeSessionId: null },
        }),
      ]);
      await audit(prisma, { actorId: stored.accountId, action: "account.refresh_reuse", ip: req.ip });
      throw new HttpError(401, "invalid_refresh_token");
    }
    if (stored.expiresAt <= new Date() || stored.account.activeSessionId !== stored.sessionId) {
      throw new HttpError(401, "invalid_refresh_token");
    }
    if (stored.account.status === "banned") throw new HttpError(403, "account_banned");

    return prisma.$transaction(async (tx) => {
      // Conditional update: of two concurrent refreshes with the same token, only one wins.
      const { count } = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count !== 1) throw new HttpError(401, "invalid_refresh_token");
      return issueTokens(tx, stored.accountId, stored.sessionId);
    });
  });

  app.post("/logout", async (req, reply) => {
    const body = parse(RefreshBody, req.body);
    const stored = await prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(body.refreshToken) },
    });
    if (stored) {
      await prisma.$transaction([
        prisma.refreshToken.updateMany({
          where: { sessionId: stored.sessionId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
        prisma.account.updateMany({
          where: { id: stored.accountId, activeSessionId: stored.sessionId },
          data: { activeSessionId: null },
        }),
      ]);
    }
    return reply.status(204).send();
  });

  app.post("/forgot-password", async (req, reply) => {
    const body = parse(ForgotPasswordBody, req.body);
    const account = await prisma.account.findUnique({ where: { email: body.email } });
    if (account && account.status !== "banned") {
      const token = newOpaqueToken();
      await prisma.passwordResetToken.create({
        data: {
          accountId: account.id,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + env.PASSWORD_RESET_TTL_MINUTES * 60 * 1000),
        },
      });
      const link = `${env.PUBLIC_CLIENT_URL}/?reset=${encodeURIComponent(token)}`;
      await mailer.send({
        to: account.email,
        subject: "My Kingdom 7 — รีเซ็ตรหัสผ่าน / Reset your password",
        text: `ลิงก์รีเซ็ตรหัสผ่าน (ใช้ได้ ${env.PASSWORD_RESET_TTL_MINUTES} นาที):\n${link}\n\nReset link (valid ${env.PASSWORD_RESET_TTL_MINUTES} minutes):\n${link}`,
      });
      await audit(prisma, { actorId: account.id, action: "account.password_reset_requested", ip: req.ip });
    }
    // Same answer whether or not the email exists, so accounts cannot be discovered.
    return reply.status(202).send({ ok: true });
  });

  app.post("/reset-password", async (req, reply) => {
    const body = parse(ResetPasswordBody, req.body);
    const stored = await prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashToken(body.token) },
    });
    if (!stored || stored.usedAt || stored.expiresAt <= new Date())
      throw new HttpError(400, "invalid_reset_token");
    const passwordHash = await hashPassword(body.newPassword);
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.passwordResetToken.updateMany({
        where: { id: stored.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (count !== 1) throw new HttpError(400, "invalid_reset_token");
      await tx.account.update({
        where: { id: stored.accountId },
        data: { passwordHash, activeSessionId: null },
      });
      await tx.refreshToken.updateMany({
        where: { accountId: stored.accountId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await audit(tx, { actorId: stored.accountId, action: "account.password_reset", ip: req.ip });
    });
    return reply.status(204).send();
  });
}
