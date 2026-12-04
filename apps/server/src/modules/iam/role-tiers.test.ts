import {
  ROLE_PERMISSIONS,
  SYSTEM_ROLES,
  type RoleKey,
} from "@learnloop/shared";
import { describe, expect, it } from "vitest";

import { canGrantRole, type Grantor } from "./role-tiers.js";

function systemGrantor(key: RoleKey): Grantor {
  return {
    systemRoleKeys: new Set([key]),
    permissions: new Set(ROLE_PERMISSIONS[key]),
  };
}
const system = (key: string) => ({ key, isSystem: true });

describe("canGrantRole (ADR 0012 role tiers)", () => {
  it("only an Owner grants the Owner role", () => {
    for (const key of SYSTEM_ROLES) {
      expect(canGrantRole(systemGrantor(key), system("owner")), key).toBe(
        key === "owner",
      );
    }
  });

  it("Owner and Admin grant every other system role and custom roles", () => {
    for (const grantor of ["owner", "admin"] as const) {
      for (const key of SYSTEM_ROLES.filter((k) => k !== "owner")) {
        expect(canGrantRole(systemGrantor(grantor), system(key))).toBe(true);
      }
      expect(
        canGrantRole(systemGrantor(grantor), { key: "owner", isSystem: false }),
        "a custom role keyed 'owner' is just a custom role",
      ).toBe(true);
    }
  });

  it("a Teacher grants only the system Student role", () => {
    for (const key of SYSTEM_ROLES) {
      expect(canGrantRole(systemGrantor("teacher"), system(key)), key).toBe(
        key === "student",
      );
    }
    expect(
      canGrantRole(systemGrantor("teacher"), {
        key: "student",
        isSystem: false,
      }),
      "a custom role keyed 'student' is not the system Student role",
    ).toBe(false);
  });

  it("roles without user:invite or member:manage grant nothing", () => {
    for (const grantor of [
      "teaching_assistant",
      "student",
      "parent",
      "accountant",
    ] as const) {
      for (const key of SYSTEM_ROLES) {
        expect(canGrantRole(systemGrantor(grantor), system(key))).toBe(false);
      }
    }
  });
});
