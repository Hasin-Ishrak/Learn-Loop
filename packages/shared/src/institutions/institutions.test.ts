import { describe, expect, it } from "vitest";

import {
  AcceptInviteRequestSchema,
  CreateInstitutionRequestSchema,
  CreateInviteRequestSchema,
  IdempotencyKeySchema,
} from "./index.js";

describe("institution contracts", () => {
  it("trims names and rejects empty ones", () => {
    expect(CreateInstitutionRequestSchema.parse({ name: "  School " })).toEqual(
      { name: "School" },
    );
    expect(
      CreateInstitutionRequestSchema.safeParse({ name: "  " }).success,
    ).toBe(false);
  });

  it("normalises invite emails and requires a role UUID", () => {
    const parsed = CreateInviteRequestSchema.parse({
      email: " New.Teacher@Example.TEST ",
      roleId: "0b6c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d",
    });
    expect(parsed.email).toBe("new.teacher@example.test");
    expect(
      CreateInviteRequestSchema.safeParse({ email: "a@b.co", roleId: "owner" })
        .success,
    ).toBe(false);
  });

  it("bounds invite tokens and idempotency keys", () => {
    expect(
      AcceptInviteRequestSchema.safeParse({ token: "short" }).success,
    ).toBe(false);
    expect(IdempotencyKeySchema.safeParse("0f8a-key").success).toBe(true);
    expect(IdempotencyKeySchema.safeParse("").success).toBe(false);
    expect(IdempotencyKeySchema.safeParse("has space").success).toBe(false);
    expect(IdempotencyKeySchema.safeParse("x".repeat(256)).success).toBe(false);
  });
});
