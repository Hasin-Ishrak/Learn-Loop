import { describe, expect, it } from "vitest";

import { hashOtpCode, newOtpCode, otpCodeMatches } from "./otp-code.js";

const PEPPER = "p".repeat(32);
const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";

describe("OTP codes", () => {
  it("are 6 digits, zero-padded, and vary", () => {
    const codes = new Set(Array.from({ length: 200 }, () => newOtpCode()));
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(codes.size).toBeGreaterThan(190);
  });

  it("hashes are keyed by the pepper and bound to the challenge", () => {
    const hash = hashOtpCode(PEPPER, A, "123456");
    expect(hash).not.toContain("123456");
    expect(hashOtpCode(PEPPER, B, "123456")).not.toBe(hash);
    expect(hashOtpCode("q".repeat(32), A, "123456")).not.toBe(hash);
  });

  it("match only the same code on the same challenge", () => {
    const stored = hashOtpCode(PEPPER, A, "123456");
    expect(otpCodeMatches(PEPPER, A, "123456", stored)).toBe(true);
    expect(otpCodeMatches(PEPPER, A, "123457", stored)).toBe(false);
    expect(otpCodeMatches(PEPPER, B, "123456", stored)).toBe(false);
    expect(otpCodeMatches(PEPPER, A, "123456", "abcd")).toBe(false);
  });
});
