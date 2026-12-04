import { z } from "zod";

/**
 * Permission keys. The first sixteen come from the spec's permission matrix
 * (section 2.3). The last three are NOT in the spec matrix: Module 1 is
 * RBAC-only and needs keys for running an institution (approved 2026-12-05,
 * see docs/adr/0012). Single source of truth: derive the type and the Zod enum
 * from this array.
 */
export const PERMISSIONS = [
  "course:manage",
  "content:upload",
  "content:view",
  "submission:create",
  "submission:grade",
  "grade:publish",
  "grade:view",
  "exam:manage",
  "exam:take",
  "attendance:mark",
  "attendance:view",
  "fee:manage",
  "fee:view",
  "ai:tutor",
  "user:invite",
  "audit:read",
  // Not in spec matrix, approved 2026-12-05 (ADR 0012).
  "institution:manage",
  "member:manage",
  "role:manage",
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

export const PermissionKeySchema = z.enum(PERMISSIONS);

/**
 * Seeded system roles. Custom roles will also exist, so `RoleKey` covers the
 * system roles only. The platform super admin is handled separately (it is not
 * a tenant role) and is intentionally not in this list.
 */
export const SYSTEM_ROLES = [
  "owner",
  "admin",
  "teacher",
  "teaching_assistant",
  "student",
  "parent",
  "accountant",
] as const;

export type RoleKey = (typeof SYSTEM_ROLES)[number];

export const RoleKeySchema = z.enum(SYSTEM_ROLES);

/** Display names for the seeded system roles (spec section 2.2). */
export const SYSTEM_ROLE_NAMES: Record<RoleKey, string> = {
  owner: "Institution Owner",
  admin: "Admin / Principal",
  teacher: "Teacher",
  teaching_assistant: "Teaching Assistant",
  student: "Student",
  parent: "Parent / Guardian",
  accountant: "Accountant",
};

/**
 * Role -> permission mapping for the seeded system roles. Mirrors the spec's
 * permission matrix (section 2.3) cell by cell: a ✓ or a conditional cell
 * grants the key, a "–" does not.
 *
 * Module 1 is RBAC-only: conditions noted as `cond:` are NOT evaluated here.
 * They belong to the modules that own the data (sections, grades, exams...).
 *
 * The database seed (packages/db migrations) must match this mapping; an
 * integration test fails on drift.
 */
export const ROLE_PERMISSIONS: Record<RoleKey, readonly PermissionKey[]> = {
  // Spec matrix: Owner is "–" for submission:grade, attendance:mark,
  // submission:create, exam:take and ai:tutor.
  owner: [
    "course:manage",
    "content:upload",
    "content:view",
    "grade:publish",
    "grade:view",
    "exam:manage",
    "attendance:view",
    "fee:manage",
    "fee:view",
    "user:invite",
    "audit:read",
    "institution:manage",
    "member:manage",
    "role:manage",
  ],
  admin: [
    "course:manage",
    "content:upload",
    "content:view",
    "submission:grade",
    "grade:publish",
    "grade:view",
    "exam:manage",
    "attendance:mark",
    "attendance:view",
    "fee:manage",
    "fee:view",
    "user:invite",
    "audit:read",
    "institution:manage",
    "member:manage",
    "role:manage",
  ],
  teacher: [
    "course:manage", // cond: own sections
    "content:upload", // cond: own sections
    "content:view", // cond: own sections
    "submission:grade", // cond: own sections
    "grade:publish", // cond: own sections
    "grade:view", // cond: own sections
    "exam:manage", // cond: own sections
    "attendance:mark", // cond: own sections
    "attendance:view", // cond: own sections
    "ai:tutor",
    "user:invite", // cond: students to own sections
  ],
  teaching_assistant: [
    "content:upload", // cond: assigned
    "content:view", // cond: assigned
    "submission:grade", // cond: assigned
    "grade:view", // cond: assigned
    "attendance:mark", // cond: assigned
    "attendance:view", // cond: assigned
    "ai:tutor",
  ],
  student: [
    "content:view", // cond: enrolled
    "submission:create", // cond: enrolled, before lock
    "grade:view", // cond: own, after publish
    "exam:take", // cond: enrolled, in window
    "attendance:mark", // cond: self via QR
    "attendance:view", // cond: own
    "fee:view", // cond: own
    "ai:tutor", // cond: enrolled, not during exam
  ],
  parent: [
    "grade:view", // cond: child, after publish
    "attendance:view", // cond: child
    "fee:view", // cond: child
  ],
  accountant: ["fee:manage", "fee:view"],
};
