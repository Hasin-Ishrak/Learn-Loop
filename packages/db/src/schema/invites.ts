import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { lookupByHashPolicy, tenantIsolationPolicy } from "./rls.js";
import { branches, institutions, roles } from "./tenancy.js";
import { users } from "./users.js";

/**
 * Email invitations into an institution (FR-1.4). The raw token exists only
 * in the email: the worker mints it right before sending and stores its
 * SHA-256 here (ADR 0013). `token_hash` is NULL until the email job ran.
 */
export const invites = pgTable(
  "invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    institutionId: uuid("institution_id")
      .notNull()
      .references(() => institutions.id),
    // Stored lowercase; compared with the accepting user's email.
    email: text("email").notNull(),
    // System role (institution_id NULL) or a role of this institution; the
    // service checks which roles the inviter may grant (ADR 0012).
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    branchId: uuid("branch_id"),
    tokenHash: text("token_hash").unique("invites_token_hash_key"),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("invites_institution_created_idx").on(t.institutionId, t.createdAt),
    foreignKey({
      name: "invites_branch_fk",
      columns: [t.branchId, t.institutionId],
      foreignColumns: [branches.id, branches.institutionId],
    }),
    check("invites_email_lowercase", sql`${t.email} = lower(${t.email})`),
    tenantIsolationPolicy("invites"),
    lookupByHashPolicy("invites"),
  ],
);
