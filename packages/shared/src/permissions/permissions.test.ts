import { describe, expect, it } from "vitest";
import {
  PERMISSIONS,
  PermissionKeySchema,
  ROLE_PERMISSIONS,
  SYSTEM_ROLES,
  SYSTEM_ROLE_NAMES,
  type PermissionKey,
  type RoleKey,
} from "./index.js";

describe("permissions", () => {
  it("accepts every key in PERMISSIONS", () => {
    for (const key of PERMISSIONS) {
      expect(PermissionKeySchema.parse(key)).toBe(key);
    }
  });

  it("rejects an unknown key", () => {
    expect(() => PermissionKeySchema.parse("course:manage2")).toThrow();
  });

  it("has no duplicates", () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
  });
});

describe("ROLE_PERMISSIONS", () => {
  it("covers exactly the system roles, each with a display name", () => {
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual(
      [...SYSTEM_ROLES].sort(),
    );
    expect(Object.keys(SYSTEM_ROLE_NAMES).sort()).toEqual(
      [...SYSTEM_ROLES].sort(),
    );
  });

  it("has no duplicate keys per role", () => {
    for (const role of SYSTEM_ROLES) {
      const keys = ROLE_PERMISSIONS[role];
      expect(new Set(keys).size, role).toBe(keys.length);
    }
  });

  // The spec's matrix (section 2.3), one row per key: Owner, Admin, Teacher,
  // TA, Student, Parent, Accountant. 1 = granted (✓ or conditional), 0 = "–".
  // The last three keys are the approved additions (ADR 0012).
  const MATRIX: Record<PermissionKey, readonly (0 | 1)[]> = {
    "course:manage": [1, 1, 1, 0, 0, 0, 0],
    "content:upload": [1, 1, 1, 1, 0, 0, 0],
    "content:view": [1, 1, 1, 1, 1, 0, 0],
    "submission:create": [0, 0, 0, 0, 1, 0, 0],
    "submission:grade": [0, 1, 1, 1, 0, 0, 0],
    "grade:publish": [1, 1, 1, 0, 0, 0, 0],
    "grade:view": [1, 1, 1, 1, 1, 1, 0],
    "exam:manage": [1, 1, 1, 0, 0, 0, 0],
    "exam:take": [0, 0, 0, 0, 1, 0, 0],
    "attendance:mark": [0, 1, 1, 1, 1, 0, 0],
    "attendance:view": [1, 1, 1, 1, 1, 1, 0],
    "fee:manage": [1, 1, 0, 0, 0, 0, 1],
    "fee:view": [1, 1, 0, 0, 1, 1, 1],
    "ai:tutor": [0, 0, 1, 1, 1, 0, 0],
    "user:invite": [1, 1, 1, 0, 0, 0, 0],
    "audit:read": [1, 1, 0, 0, 0, 0, 0],
    "institution:manage": [1, 1, 0, 0, 0, 0, 0],
    "member:manage": [1, 1, 0, 0, 0, 0, 0],
    "role:manage": [1, 1, 0, 0, 0, 0, 0],
  };
  const COLUMNS: readonly RoleKey[] = [
    "owner",
    "admin",
    "teacher",
    "teaching_assistant",
    "student",
    "parent",
    "accountant",
  ];

  it("matches the spec matrix cell by cell", () => {
    for (const key of PERMISSIONS) {
      COLUMNS.forEach((role, i) => {
        expect(ROLE_PERMISSIONS[role].includes(key), `${role} / ${key}`).toBe(
          MATRIX[key][i] === 1,
        );
      });
    }
  });
});
