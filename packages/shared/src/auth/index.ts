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
  twoFactorEnabled: z.boolean(),
  activeInstitutionId: z.string().uuid().nullable(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** Header the web app must send on cookie-authenticated requests (CSRF). */
export const CSRF_HEADER = "x-csrf";
export const CSRF_HEADER_VALUE = "1";
/** Name of the httpOnly refresh-token cookie. */
export const REFRESH_COOKIE = "ll_rt";
/**
 * Web app pages the Google callback redirects to (FR-1.3). After
 * GOOGLE_DONE_PATH the app calls /auth/refresh; MFA_PATH receives the MFA
 * ticket in the URL fragment (#ticket=...).
 */
export const GOOGLE_DONE_PATH = "/auth/google/done";
export const MFA_PATH = "/auth/mfa";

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

/** TOTP 2FA (FR-1.3, Module 1.6, ADR 0016): RFC 6238, SHA-1, 30 s, 6 digits. */
export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** One-time recovery codes issued when 2FA is turned on. */
export const RECOVERY_CODE_COUNT = 10;
/** A login that still needs the second factor gets a ticket this long. */
export const MFA_TICKET_TTL_SECONDS = 5 * 60;
/** Recovery code alphabet: lowercase, no 0/1/i/l/o. Shown as xxxxx-xxxxx. */
export const RECOVERY_CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

export const TotpCodeSchema = z.string().regex(/^\d{6}$/, "must be 6 digits");

/** Accepts "ABCDE-FGHJK" or "abcdefghjk"; normalises to the stored form. */
export const RecoveryCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/-/g, ""))
  .pipe(z.string().regex(/^[23456789abcdefghjkmnpqrstuvwxyz]{10}$/));

/** Either a current TOTP code or an unused recovery code. */
export const SecondFactorCodeSchema = z.union([
  TotpCodeSchema,
  RecoveryCodeSchema,
]);

export const TwoFactorEnrollResponseSchema = z.object({
  /** Base32 secret for manual entry. Shown once; never retrievable later. */
  secret: z.string(),
  /** otpauth:// URI for QR codes. */
  otpauthUri: z.string(),
});
export type TwoFactorEnrollResponse = z.infer<
  typeof TwoFactorEnrollResponseSchema
>;

export const TwoFactorVerifyRequestSchema = z
  .object({ code: TotpCodeSchema })
  .strict();
export type TwoFactorVerifyRequest = z.infer<
  typeof TwoFactorVerifyRequestSchema
>;

export const TwoFactorVerifyResponseSchema = z.object({
  /** Shown once. Each works one time in place of a TOTP code. */
  recoveryCodes: z.array(z.string()).length(RECOVERY_CODE_COUNT),
});
export type TwoFactorVerifyResponse = z.infer<
  typeof TwoFactorVerifyResponseSchema
>;

export const TwoFactorDisableRequestSchema = z
  .object({ code: SecondFactorCodeSchema })
  .strict();
export type TwoFactorDisableRequest = z.infer<
  typeof TwoFactorDisableRequestSchema
>;

/** Login answer when the account has 2FA: no tokens yet, only a ticket. */
export const MfaRequiredResponseSchema = z.object({
  mfaRequired: z.literal(true),
  mfaTicket: z.string().min(1),
  expiresIn: z.number().int().positive(),
});
export type MfaRequiredResponse = z.infer<typeof MfaRequiredResponseSchema>;

/** Body of password and OTP login: tokens, or a second-factor ticket. */
export const LoginResponseSchema = z.union([
  AuthTokenResponseSchema,
  MfaRequiredResponseSchema,
]);
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

export const MfaChallengeRequestSchema = z
  .object({
    ticket: z.string().min(1).max(2048),
    code: SecondFactorCodeSchema,
  })
  .strict();
export type MfaChallengeRequest = z.infer<typeof MfaChallengeRequestSchema>;

/** Roles an institution can force to use 2FA (FR-1.3). System role keys. */
export const MFA_PRIVILEGED_ROLE_KEYS = [
  "owner",
  "admin",
  "accountant",
] as const;
