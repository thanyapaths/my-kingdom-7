import type { FastifyReply } from "fastify";
import type { z } from "zod";

/** Error responses are machine codes; the client maps them to locales/*.json strings. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/** Validate untrusted input with Zod (GAME_SPEC 0.2). Malformed input → 400. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HttpError(400, "invalid_request", {
      issues: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return result.data;
}

export function sendError(reply: FastifyReply, err: HttpError) {
  return reply.status(err.statusCode).send({ error: err.code, ...err.extra });
}
