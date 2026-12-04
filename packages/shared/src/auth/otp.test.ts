import { describe, expect, it } from "vitest";

import { OtpRequestSchema, OtpVerifySchema } from "./index.js";

describe("OTP contracts", () => {
  it("accepts a trimmed phone and nothing else", () => {
    expect(OtpRequestSchema.parse({ phone: " 01712345678 " })).toEqual({
      phone: "01712345678",
    });
    expect(
      OtpRequestSchema.safeParse({ phone: "017", email: "a@b.co" }).success,
    ).toBe(false);
  });

  it("codes are exactly 6 digits; fullName is optional", () => {
    const base = { phone: "01712345678" };
    expect(OtpVerifySchema.safeParse({ ...base, code: "012345" }).success).toBe(
      true,
    );
    for (const code of ["12345", "1234567", "12a456", " 123456"]) {
      expect(OtpVerifySchema.safeParse({ ...base, code }).success, code).toBe(
        false,
      );
    }
    expect(
      OtpVerifySchema.parse({ ...base, code: "123456", fullName: " Rahim " })
        .fullName,
    ).toBe("Rahim");
  });
});
