import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  pgEnum,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  CURRENT_INSTITUTION_ID,
  CURRENT_USER_ID,
  systemRowsReadablePolicy,
  tenantIsolationPolicy,
} from "./rls.js";
import { users } from "./users.js";

/**
 * Tenancy and access tables (spec 13.1). Every table here has forced RLS
 * (FORCE is applied in a custom migration; drizzle-kit cannot express it).
 */

export const membershipStatus = pgEnum("membership_status", [
  "invited",
  "pending_consent",
  "active",
  "suspended",
]);

/** The tenant. Its own `id` is the tenant key. */
export const institutions = pgTable(
  "institutions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("Asia/Dhaka"),
    // FR-1.3: when true, Owner, Admin and Accountant need TOTP 2FA to work in
    // this institution (ADR 0016).
    mfaRequiredForPrivileged: boolean("mfa_required_for_privileged")
      .notNull()
      .default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  () => [
    tenantIsolationPolicy("institutions", sql.raw("id")),
    // A user lists the institutions they belong to before choosing one.
    // Only while NO tenant is set: inside a tenant transaction the user must
    // never see (or gain permissions from) their other institutions.
    // The subquery is itself filtered by the memberships policies, and
    // memberships policies never reference institutions (no recursion).
    pgPolicy("institutions_member_select", {
      as: "permissive",
      for: "select",
      using: sql`${CURRENT_INSTITUTION_ID} IS NULL AND id IN (SELECT m.institution_id FROM memberships m WHERE m.user_id = ${CURRENT_USER_ID})`,
    }),
  ],
);

export const branches = pgTable(
  "branches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    institutionId: uuid("institution_id")
      .notNull()
      .references(() => institutions.id),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("branches_institution_name_key").on(t.institutionId, t.name),
    // Target of the composite FK from memberships (same-tenant branch scope).
    unique("branches_id_institution_key").on(t.id, t.institutionId),
    tenantIsolationPolicy("branches"),
  ],
);

/** Global catalog of permission keys. The app role gets SELECT only. */
export const permissions = pgTable("permissions", {
  key: text("key").primaryKey(),
});

/**
 * Roles are data (spec 2.4). institution_id NULL = seeded system role, the one
 * documented exception to "institution_id NOT NULL" on tenant tables.
 */
export const roles = pgTable(
  "roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    institutionId: uuid("institution_id").references(() => institutions.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("roles_institution_key_key")
      .on(t.institutionId, t.key)
      .nullsNotDistinct(),
    // Target of the composite FK from role_permissions.
    unique("roles_id_institution_key").on(t.id, t.institutionId),
    tenantIsolationPolicy("roles"),
    systemRowsReadablePolicy("roles"),
    // A user sees the roles of their own memberships before choosing a
    // tenant (GET /institutions/mine). memberships policies never reference
    // roles, so there is no recursion.
    pgPolicy("roles_member_select", {
      as: "permissive",
      for: "select",
      using: sql`${CURRENT_INSTITUTION_ID} IS NULL AND id IN (SELECT m.role_id FROM memberships m WHERE m.user_id = ${CURRENT_USER_ID})`,
    }),
  ],
);

export const rolePermissions = pgTable(
  "role_permissions",
  {
    // The simple FK checks existence for every row; the composite FK below
    // skips rows with institution_id NULL (MATCH SIMPLE).
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionKey: text("permission_key")
      .notNull()
      .references(() => permissions.key),
    // Denormalised from roles so the policy needs no join; NULL for system roles.
    institutionId: uuid("institution_id").references(() => institutions.id),
  },
  (t) => [
    primaryKey({ columns: [t.roleId, t.permissionKey] }),
    // Keeps role_permissions.institution_id equal to the role's institution.
    foreignKey({
      name: "role_permissions_role_fk",
      columns: [t.roleId, t.institutionId],
      foreignColumns: [roles.id, roles.institutionId],
    }).onDelete("cascade"),
    index("role_permissions_institution_role_idx").on(
      t.institutionId,
      t.roleId,
    ),
    tenantIsolationPolicy("role_permissions"),
    systemRowsReadablePolicy("role_permissions"),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    institutionId: uuid("institution_id")
      .notNull()
      .references(() => institutions.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    // System roles have institution_id NULL, so same-tenant role checks are
    // done by the service (it can only see system + own roles under RLS).
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    // Branch scope; NULL = institution-wide (spec 2.2).
    branchId: uuid("branch_id"),
    status: membershipStatus("status").notNull().default("active"),
    // Student roll number; the natural key for idempotent bulk onboarding (FR-1.5).
    roll: text("roll"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("memberships_institution_user_role_key").on(
      t.institutionId,
      t.userId,
      t.roleId,
    ),
    uniqueIndex("memberships_institution_roll_key")
      .on(t.institutionId, t.roll)
      .where(sql`${t.roll} IS NOT NULL`),
    index("memberships_user_idx").on(t.userId),
    foreignKey({
      name: "memberships_branch_fk",
      columns: [t.branchId, t.institutionId],
      foreignColumns: [branches.id, branches.institutionId],
    }),
    tenantIsolationPolicy("memberships"),
    // A user sees their own memberships before choosing a tenant (FR-1.4);
    // only while no tenant is set (no cross-tenant view inside a tenant).
    pgPolicy("memberships_self_select", {
      as: "permissive",
      for: "select",
      using: sql`${CURRENT_INSTITUTION_ID} IS NULL AND ${t.userId} = ${CURRENT_USER_ID}`,
    }),
  ],
);
