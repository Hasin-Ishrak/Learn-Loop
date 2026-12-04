import { describe, expect, it } from "vitest";

import {
  CreateRoleRequestSchema,
  UpdateMemberRequestSchema,
  UpdateRoleRequestSchema,
} from "./index.js";

describe("member contracts", () => {
  it("needs at least one change and allows only active/suspended", () => {
    expect(UpdateMemberRequestSchema.safeParse({}).success).toBe(false);
    expect(
      UpdateMemberRequestSchema.safeParse({ status: "suspended" }).success,
    ).toBe(true);
    expect(
      UpdateMemberRequestSchema.safeParse({ status: "pending_consent" })
        .success,
    ).toBe(false);
    expect(
      UpdateMemberRequestSchema.safeParse({ branchId: null }).success,
    ).toBe(true);
    expect(
      UpdateMemberRequestSchema.safeParse({ status: "active", extra: 1 })
        .success,
    ).toBe(false);
  });
});

describe("role contracts", () => {
  it("custom role keys are slugs and never a system role key", () => {
    const base = { name: "Librarian", permissions: [] };
    expect(
      CreateRoleRequestSchema.safeParse({ ...base, key: "librarian" }).success,
    ).toBe(true);
    for (const key of ["owner", "teacher", "Bad Key", "x", "1abc"]) {
      expect(
        CreateRoleRequestSchema.safeParse({ ...base, key }).success,
        key,
      ).toBe(false);
    }
  });

  it("permission sets are known keys, deduplicated and sorted", () => {
    const parsed = CreateRoleRequestSchema.parse({
      key: "librarian",
      name: " Librarian ",
      permissions: ["content:view", "audit:read", "content:view"],
    });
    expect(parsed.name).toBe("Librarian");
    expect(parsed.permissions).toEqual(["audit:read", "content:view"]);
    expect(
      CreateRoleRequestSchema.safeParse({
        key: "librarian",
        name: "Librarian",
        permissions: ["root:all"],
      }).success,
    ).toBe(false);
  });

  it("an update needs a name or a permission set", () => {
    expect(UpdateRoleRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateRoleRequestSchema.safeParse({ permissions: [] }).success).toBe(
      true,
    );
  });
});
