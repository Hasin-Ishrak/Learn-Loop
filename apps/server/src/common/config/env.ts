import { z } from "zod";

const booleanString = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),
    WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
    // FR-1.2. HS256 signing key; 32+ characters (256 bits for HS256).
    JWT_SECRET: z
      .string()
      .min(32, "must be at least 32 characters (HS256 key)"),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(3600)
      .default(900),
    REFRESH_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(3600)
      .default(60 * 60 * 24 * 30),
    // Secure cookie flag. Defaults to true in production, false otherwise
    // (local dev runs over http://localhost).
    COOKIE_SECURE: booleanString.optional(),
    // Outbound email (invites, Module 1.3). Local dev and CI use Mailpit.
    SMTP_URL: z.string().url().default("smtp://localhost:1025"),
    MAIL_FROM: z
      .string()
      .min(3)
      .default("LearnLoop <no-reply@learnloop.local>"),
    // Phone OTP (Module 1.5, ADR 0017). Unset SMS_PROVIDER switches phone
    // OTP login off (its routes answer 404). Only "console" exists so far:
    // it prints the SMS in development only.
    SMS_PROVIDER: z.enum(["console"]).optional(),
    // HMAC key for stored OTP codes; 32+ characters. Required with a provider.
    OTP_PEPPER: z.string().min(32, "must be at least 32 characters").optional(),
    // 2FA (Module 1.6). AES-256-GCM key for TOTP secrets (spec 14.1):
    // base64 of exactly 32 random bytes.
    ENCRYPTION_KEY: z
      .string()
      .refine(
        (value) =>
          /^[A-Za-z0-9+/]+={0,2}$/.test(value) &&
          Buffer.from(value, "base64").length === 32,
        "must be base64 of exactly 32 bytes",
      ),
    // Google login (FR-1.3). All three or none; none disables Google login.
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    GOOGLE_REDIRECT_URI: z.string().url().optional(),
  })
  .refine(
    (env) =>
      [
        env.GOOGLE_CLIENT_ID,
        env.GOOGLE_CLIENT_SECRET,
        env.GOOGLE_REDIRECT_URI,
      ].filter((v) => v === undefined).length %
        3 ===
      0,
    {
      message:
        "set all of GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI, or none",
      path: ["GOOGLE_CLIENT_ID"],
    },
  )
  .refine(
    (env) => env.SMS_PROVIDER === undefined || env.OTP_PEPPER !== undefined,
    { message: "required when SMS_PROVIDER is set", path: ["OTP_PEPPER"] },
  )
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === "production",
  }));

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(
      [
        "Invalid environment variables:",
        ...problems.map((p) => `  - ${p}`),
      ].join("\n"),
    );
    this.name = "EnvValidationError";
    this.problems = problems;
  }
}

/**
 * Pure parser: reads a source object and either returns typed env or throws.
 * Keeping this separate from `loadEnv` makes it testable without touching
 * `process.env` or the process exit.
 */
export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    throw new EnvValidationError(problems);
  }

  return result.data;
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

/**
 * Entry-point loader. Loads `.env` (Node built-in, no dotenv dependency),
 * validates `process.env`, and exits with code 1 before Nest starts if
 * anything is wrong.
 */
export function loadEnv(): Env {
  try {
    try {
      process.loadEnvFile();
    } catch (error) {
      // No .env file is perfectly fine; the process env may provide values.
      if (!isMissingFileError(error)) {
        throw error;
      }
    }

    return parseEnv();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      console.error(
        "\nSee apps/server/.env.example for the full list of variables.",
      );
    } else {
      console.error("Failed to load environment configuration:");
      console.error(error);
    }

    process.exit(1);
  }
}
