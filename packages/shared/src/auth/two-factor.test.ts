import { describe, expect, it } from "vitest";

import { UpdateInstitutionRequestSchema } from "../institutions/index.js";
import {
  LoginResponseSchema,
  MfaChallengeRequestSchema,
  RecoveryCodeSchema,
  TwoFactorDisableRequestSchema,
} from "./index.js";

describe("2FA contracts", () => {
  it("normalises recovery codes and rejects ambiguous letters", () => {
    expect(RecoveryCodeSchema.parse(" ABCDE-FGHJK ")).toBe("abcdefghjk");
    expect(RecoveryCodeSchema.parse("abcdefghjk")).toBe("abcdefghjk");
    for (const bad of [
      "abcde-fghj",
      "abcde-fghjkl",
      "abcde-fghi1",
      "o0o0o0o0o0",
    ]) {
      expect(RecoveryCodeSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("a second factor is a 6-digit code or a recovery code", () => {
    expect(TwoFactorDisableRequestSchema.parse({ code: "012345" }).code).toBe(
      "012345",
    );
    expect(
      TwoFactorDisableRequestSchema.parse({ code: "ABCDE-FGHJK" }).code,
    ).toBe("abcdefghjk");
    expect(
      MfaChallengeRequestSchema.safeParse({ ticket: "t", code: "12345" })
        .success,
    ).toBe(false);
  });

  it("login answers tokens or an MFA ticket", () => {
    expect(
      LoginResponseSchema.safeParse({
        accessToken: "a",
        tokenType: "Bearer",
        expiresIn: 900,
      }).success,
    ).toBe(true);
    expect(
      LoginResponseSchema.safeParse({
        mfaRequired: true,
        mfaTicket: "t",
        expiresIn: 300,
      }).success,
    ).toBe(true);
    expect(LoginResponseSchema.safeParse({ mfaRequired: true }).success).toBe(
      false,
    );
  });

  it("institution updates need a known time zone and at least one field", () => {
    expect(
      UpdateInstitutionRequestSchema.parse({ timezone: "Asia/Dhaka" }),
    ).toEqual({ timezone: "Asia/Dhaka" });
    expect(
      UpdateInstitutionRequestSchema.safeParse({ timezone: "Mars/Olympus" })
        .success,
    ).toBe(false);
    expect(UpdateInstitutionRequestSchema.safeParse({}).success).toBe(false);
    expect(
      UpdateInstitutionRequestSchema.safeParse({ name: "x" }).success,
    ).toBe(false);
  });
});
