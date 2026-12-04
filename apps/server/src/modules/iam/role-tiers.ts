import type { PermissionKey } from "@learnloop/shared";

/** The role being granted (by invite now, by membership change in 1.4). */
export interface TargetRole {
  key: string;
  isSystem: boolean;
}

/** What the granting user holds in the active institution. */
export interface Grantor {
  /** Keys of the system roles of the grantor's ACTIVE memberships. */
  systemRoleKeys: ReadonlySet<string>;
  permissions: ReadonlySet<PermissionKey>;
}

/**
 * Role tiers (ADR 0012), chosen because a permission-subset rule does not
 * work on the spec matrix (Owner/Admin lack the learner keys, and Admin's
 * keys are a superset of Owner's):
 *
 * 1. The system `owner` role is granted only by an active Owner.
 * 2. `member:manage` holders (Owner, Admin) may grant any other role.
 * 3. `user:invite` alone (Teacher) grants only the system `student` role.
 * 4. Anyone else grants nothing.
 */
export function canGrantRole(grantor: Grantor, target: TargetRole): boolean {
  if (target.isSystem && target.key === "owner") {
    return grantor.systemRoleKeys.has("owner");
  }
  if (grantor.permissions.has("member:manage")) return true;
  if (grantor.permissions.has("user:invite")) {
    return target.isSystem && target.key === "student";
  }
  return false;
}
