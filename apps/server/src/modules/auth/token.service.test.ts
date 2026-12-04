import { SignJWT, UnsecuredJWT } from "jose";
import { describe, expect, it } from "vitest";

import { ConfigService } from "../../common/config/config.module.js";
import { parseEnv } from "../../common/config/env.js";
import {
  InvalidAccessTokenError,
  JWT_AUDIENCE,
  JWT_ISSUER,
  TokenService,
} from "./token.service.js";

const SECRET = "unit-test-secret-unit-test-secret-0001";
const env = parseEnv({
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: SECRET,
  OTP_PEPPER: "test-otp-pepper-test-otp-pepper-000001",
  ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
});
const tokens = new TokenService(new ConfigService(env));
const key = new TextEncoder().encode(SECRET);
const USER = "6f1c2a7e-2c1b-4b9e-9d55-1b0f8a3c2d10";

function base(alg = "HS256") {
  return new SignJWT({ inst: null, typ: "access" })
    .setProtectedHeader({ alg })
    .setSubject(USER)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt();
}

describe("TokenService (FR-1.2)", () => {
  it("round-trips a 15-minute access token", async () => {
    const token = await tokens.signAccess({
      userId: USER,
      institutionId: null,
    });
    const claims = await tokens.verifyAccess(token);
    expect(claims.sub).toBe(USER);
    expect(claims.inst).toBeNull();
    expect(claims.typ).toBe("access");
    expect(claims.exp - claims.iat).toBe(900);
  });

  it("rejects an expired token", async () => {
    const token = await base()
      .setIssuedAt(Math.floor(Date.now() / 1000) - 1000)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(key);
    await expect(tokens.verifyAccess(token)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });

  it("rejects a tampered payload", async () => {
    const token = await tokens.signAccess({
      userId: USER,
      institutionId: null,
    });
    const [header, payload, signature] = token.split(".");
    const claims = JSON.parse(Buffer.from(payload!, "base64url").toString());
    claims.sub = "0b6c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";
    const forged = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
    await expect(tokens.verifyAccess(forged)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });

  it('rejects alg "none"', async () => {
    const token = new UnsecuredJWT({ inst: null, typ: "access" })
      .setSubject(USER)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("5m")
      .encode();
    await expect(tokens.verifyAccess(token)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });

  it("rejects HS512 even when signed with the right secret", async () => {
    const token = await base("HS512").setExpirationTime("5m").sign(key);
    await expect(tokens.verifyAccess(token)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });

  it("rejects a token signed with another secret", async () => {
    const other = new TextEncoder().encode("x".repeat(40));
    const token = await base().setExpirationTime("5m").sign(other);
    await expect(tokens.verifyAccess(token)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });

  it("rejects a token for another audience or of another type", async () => {
    const wrongAudience = await base()
      .setAudience("someone-else")
      .setExpirationTime("5m")
      .sign(key);
    await expect(tokens.verifyAccess(wrongAudience)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
    const wrongType = await new SignJWT({ inst: null, typ: "mfa" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(USER)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key);
    await expect(tokens.verifyAccess(wrongType)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });
});
