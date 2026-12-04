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

  it("requires an OTP_PEPPER of 32+ characters; SMS_PROVIDER defaults to console", () => {
    const { OTP_PEPPER: _pepper, ...withoutPepper } = validSource;
    expect(() => parseEnv(withoutPepper)).toThrow(/OTP_PEPPER/);
    expect(() =>
      parseEnv({ ...validSource, OTP_PEPPER: "p".repeat(31) }),
    ).toThrow(/OTP_PEPPER: must be at least 32 characters/);
    expect(parseEnv(validSource).SMS_PROVIDER).toBe("console");
    expect(() => parseEnv({ ...validSource, SMS_PROVIDER: "twilio" })).toThrow(
      /SMS_PROVIDER/,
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
