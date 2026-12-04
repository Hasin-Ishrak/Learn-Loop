import { z } from "zod";

/**
 * Auth contracts (FR-1.1, FR-1.2). Request schemas normalise input (trim,
 * lowercase email) so the server and the web app agree on one shape.
 */

export const EmailSchema = z.string().trim().toLowerCase().email().max(254);

/** 8+ chars; 128 max caps hashing cost for absurd inputs. */
export const PasswordSchema = z.string().min(8).max(128);

export const SignupRequestSchema = z.object({
  email: EmailSchema,
  password: PasswordSchema,
  fullName: z.string().trim().min(1).max(200),
});
export type SignupRequest = z.infer<typeof SignupRequestSchema>;

export const LoginRequestSchema = z.object({
  email: EmailSchema,
  // No length rules on login: never hint which passwords could exist.
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** Body returned by signup, login and refresh. The refresh token is a cookie. */
export const AuthTokenResponseSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.literal("Bearer"),
  expiresIn: z.number().int().positive(),
});
export type AuthTokenResponse = z.infer<typeof AuthTokenResponseSchema>;

/** Verified access-token claims (HS256 JWT, 15 minutes by default). */
export const AccessTokenClaimsSchema = z.object({
  sub: z.string().uuid(),
  /** Active institution (FR-1.4); null until the user selects one. */
  inst: z.string().uuid().nullable(),
  typ: z.literal("access"),
  iat: z.number().int(),
  exp: z.number().int(),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaimsSchema>;

export const MeResponseSchema = z.object({
  id: z.string().uuid(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  fullName: z.string(),
  isPlatformAdmin: z.boolean(),
  activeInstitutionId: z.string().uuid().nullable(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** Header the web app must send on cookie-authenticated requests (CSRF). */
export const CSRF_HEADER = "x-csrf";
export const CSRF_HEADER_VALUE = "1";
/** Name of the httpOnly refresh-token cookie. */
export const REFRESH_COOKIE = "ll_rt";

/** Phone OTP login and signup (FR-1.1, Module 1.5). */
export const OTP_CODE_LENGTH = 6;
/** A code is valid for 5 minutes. */
export const OTP_TTL_SECONDS = 5 * 60;
/** Wrong guesses allowed per challenge; then it is locked. */
export const OTP_MAX_ATTEMPTS = 5;

/** Raw phone input; the server normalises it to E.164 (default region BD). */
export const PhoneInputSchema = z.string().trim().min(3).max(32);

export const OtpRequestSchema = z.object({ phone: PhoneInputSchema }).strict();
export type OtpRequest = z.infer<typeof OtpRequestSchema>;

/** The same answer whether or not the phone is registered. */
export const OtpRequestResponseSchema = z.object({
  expiresIn: z.number().int().positive(),
});
export type OtpRequestResponse = z.infer<typeof OtpRequestResponseSchema>;

export const OtpVerifySchema = z
  .object({
    phone: PhoneInputSchema,
    code: z.string().regex(/^\d{6}$/, "must be 6 digits"),
    // Needed only to create an account for a phone that has none.
    fullName: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type OtpVerify = z.infer<typeof OtpVerifySchema>;
