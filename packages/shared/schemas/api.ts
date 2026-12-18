import { z } from "zod";
import gameConfigJson from "../data/game_config.json" with { type: "json" };

const authCfg = gameConfigJson.auth;
const charCfg = gameConfigJson.character;

export const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const Password = z.string().min(authCfg.passwordMinLength).max(authCfg.passwordMaxLength);

export const RegisterBody = z.object({
  email: Email,
  password: Password,
  /** PDPA: the player must accept the privacy policy / terms. */
  acceptTerms: z.literal(true),
});
export type RegisterBody = z.infer<typeof RegisterBody>;

export const LoginBody = z.object({
  email: Email,
  password: z.string().min(1).max(authCfg.passwordMaxLength),
});
export type LoginBody = z.infer<typeof LoginBody>;

export const RefreshBody = z.object({ refreshToken: z.string().min(16).max(512) });
export const ForgotPasswordBody = z.object({ email: Email });
export const ResetPasswordBody = z.object({ token: z.string().min(16).max(512), newPassword: Password });

/** Thai letters (incl. tone marks), Latin letters and digits. No spaces or symbols. */
export const CharacterName = z
  .string()
  .trim()
  .min(charCfg.nameMinLength)
  .max(charCfg.nameMaxLength)
  .regex(/^[\u0E00-\u0E7Fa-zA-Z0-9]+$/u, "invalid_characters");

export const CreateCharacterBody = z.object({ name: CharacterName });
export type CreateCharacterBody = z.infer<typeof CreateCharacterBody>;

export const CharacterIdParam = z.object({ id: z.uuid() });

export const AuthTokens = z.object({
  accessToken: z.string(),
  accessTokenExpiresIn: z.number().int(),
  refreshToken: z.string(),
});
export type AuthTokens = z.infer<typeof AuthTokens>;

export const CharacterSummary = z.object({
  id: z.string(),
  name: z.string(),
  level: z.number().int(),
  school: z.string().nullable(),
  schoolTier: z.number().int(),
  zoneId: z.string(),
  createdAt: z.string(),
});
export type CharacterSummary = z.infer<typeof CharacterSummary>;

/** Claims inside the short-lived access JWT. */
export const AccessTokenClaims = z.object({
  sub: z.string(), // account id
  sid: z.string(), // login session id — a newer login invalidates older sessions
  typ: z.literal("access"),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;
