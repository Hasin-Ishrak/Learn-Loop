import { describe, expect, it } from "vitest";
import {
  AccessTokenClaimsSchema,
  LoginRequestSchema,
  SignupRequestSchema,
} from "./index.js";

describe("auth contracts", () => {
  it("normalises email to trimmed lowercase", () => {
    const parsed = SignupRequestSchema.parse({
      email: "  Rahim@Example.COM ",
      password: "long-enough",
      fullName: " Rahim ",
    });
    expect(parsed.email).toBe("rahim@example.com");
    expect(parsed.fullName).toBe("Rahim");
  });

  it("rejects short signup passwords but not short login passwords", () => {
    expect(() =>
      SignupRequestSchema.parse({
        email: "a@b.co",
        password: "short",
        fullName: "A",
      }),
    ).toThrow();
    expect(
      LoginRequestSchema.parse({ email: "a@b.co", password: "x" }).password,
    ).toBe("x");
  });

  it("rejects passwords over 128 characters", () => {
    expect(() =>
      LoginRequestSchema.parse({ email: "a@b.co", password: "x".repeat(129) }),
    ).toThrow();
  });

  it("access claims require typ=access and uuid subject", () => {
    const base = {
      sub: "6f1c2a7e-2c1b-4b9e-9d55-1b0f8a3c2d10",
      inst: null,
      typ: "access",
      iat: 1,
      exp: 2,
    };
    expect(AccessTokenClaimsSchema.parse(base).inst).toBeNull();
    expect(() =>
      AccessTokenClaimsSchema.parse({ ...base, typ: "refresh" }),
    ).toThrow();
    expect(() =>
      AccessTokenClaimsSchema.parse({ ...base, sub: "admin" }),
    ).toThrow();
  });
});
