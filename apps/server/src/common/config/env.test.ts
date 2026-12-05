import { describe, expect, it } from "vitest";
import { EnvValidationError, parseEnv } from "./env.js";

const validSource = {
  NODE_ENV: "development",
  API_PORT: "3000",
  LOG_LEVEL: "info",
  DATABASE_URL: "postgresql://learnloop:learnloop@localhost:5432/learnloop",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: "x".repeat(32),
  OTP_PEPPER: "p".repeat(32),
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
};

describe("auth settings", () => {
  it("rejects a JWT_SECRET shorter than 32 characters", () => {
    expect(() =>
      parseEnv({ ...validSource, JWT_SECRET: "x".repeat(31) }),
    ).toThrow(/JWT_SECRET: must be at least 32 characters/);
  });

  it("requires JWT_SECRET", () => {
    const { JWT_SECRET: _secret, ...withoutSecret } = validSource;
    expect(() => parseEnv(withoutSecret)).toThrow(/JWT_SECRET/);
  });

  it("phone OTP is off without SMS_PROVIDER; then no OTP_PEPPER is needed", () => {
    const { OTP_PEPPER: _pepper, ...withoutPepper } = validSource;
    const env = parseEnv(withoutPepper);
    expect(env.SMS_PROVIDER).toBeUndefined();
    expect(env.OTP_PEPPER).toBeUndefined();
    expect(parseEnv(validSource).SMS_PROVIDER).toBeUndefined();
    expect(() => parseEnv({ ...validSource, SMS_PROVIDER: "twilio" })).toThrow(
      /SMS_PROVIDER/,
    );
  });

  it("requires an OTP_PEPPER of 32+ characters when SMS_PROVIDER is set", () => {
    const { OTP_PEPPER: _pepper, ...withoutPepper } = validSource;
    expect(() =>
      parseEnv({ ...withoutPepper, SMS_PROVIDER: "console" }),
    ).toThrow(/OTP_PEPPER: required when SMS_PROVIDER is set/);
    expect(() =>
      parseEnv({
        ...validSource,
        SMS_PROVIDER: "console",
        OTP_PEPPER: "p".repeat(31),
      }),
    ).toThrow(/OTP_PEPPER: must be at least 32 characters/);
    expect(
      parseEnv({ ...validSource, SMS_PROVIDER: "console" }).SMS_PROVIDER,
    ).toBe("console");
  });

  it("requires ENCRYPTION_KEY as base64 of exactly 32 bytes", () => {
    const { ENCRYPTION_KEY: _key, ...withoutKey } = validSource;
    expect(() => parseEnv(withoutKey)).toThrow(/ENCRYPTION_KEY/);
    for (const bad of [
      Buffer.alloc(31).toString("base64"),
      Buffer.alloc(33).toString("base64"),
      "not base64 at all!",
    ]) {
      expect(() => parseEnv({ ...validSource, ENCRYPTION_KEY: bad })).toThrow(
        /ENCRYPTION_KEY: must be base64 of exactly 32 bytes/,
      );
    }
  });

  it("Google login needs all three settings or none", () => {
    expect(parseEnv(validSource).GOOGLE_CLIENT_ID).toBeUndefined();
    const google = {
      GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "secret",
      GOOGLE_REDIRECT_URI: "http://localhost:3000/auth/google/callback",
    };
    expect(parseEnv({ ...validSource, ...google }).GOOGLE_CLIENT_ID).toBe(
      google.GOOGLE_CLIENT_ID,
    );
    const { GOOGLE_CLIENT_SECRET: _s, ...partial } = google;
    expect(() => parseEnv({ ...validSource, ...partial })).toThrow(
      /GOOGLE_CLIENT_ID: set all of/,
    );
  });

  it("defaults token TTLs and COOKIE_SECURE by environment", () => {
    const dev = parseEnv(validSource);
    expect(dev.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(dev.REFRESH_TOKEN_TTL_SECONDS).toBe(2_592_000);
    expect(dev.COOKIE_SECURE).toBe(false);
    expect(
      parseEnv({ ...validSource, NODE_ENV: "production" }).COOKIE_SECURE,
    ).toBe(true);
    expect(
      parseEnv({
        ...validSource,
        NODE_ENV: "production",
        COOKIE_SECURE: "false",
      }).COOKIE_SECURE,
    ).toBe(false);
  });

  it("rejects an access token TTL above one hour", () => {
    expect(() =>
      parseEnv({ ...validSource, ACCESS_TOKEN_TTL_SECONDS: "7200" }),
    ).toThrow(/ACCESS_TOKEN_TTL_SECONDS/);
  });
});

describe("parseEnv", () => {
  it("parses a valid environment and applies defaults", () => {
    const { API_PORT: _apiPort, ...withoutPort } = validSource;

    const env = parseEnv(withoutPort);

    expect(env.NODE_ENV).toBe("development");
    expect(env.API_PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.DATABASE_URL).toBe(validSource.DATABASE_URL);
    expect(env.REDIS_URL).toBe(validSource.REDIS_URL);
  });

  it("fails with a readable problem when DATABASE_URL is missing", () => {
    const { DATABASE_URL: _databaseUrl, ...withoutDatabase } = validSource;

    expect(() => parseEnv(withoutDatabase)).toThrow(EnvValidationError);

    try {
      parseEnv(withoutDatabase);
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as EnvValidationError).problems.join("\n")).toContain(
        "DATABASE_URL",
      );
    }
  });
});
