import {
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { institutions } from "./tenancy.js";
import { users } from "./users.js";

/**
 * Rotating refresh tokens (FR-1.2, ADR 0010). Global table (no RLS): refresh
 * happens before any tenant context exists.
 *
 * Only a SHA-256 hash of the token is stored. Every token belongs to a family
 * (one login); rotation marks the old token used and issues a child in the
 * same family. Presenting a used token after the grace window revokes the
 * whole family (reuse detection).
 */
export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    familyId: uuid("family_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    parentId: uuid("parent_id"),
    // Active institution claim carried across rotations (FR-1.4). Not named
    // institution_id: this is a global table, not tenant-owned data.
    activeInstitutionId: uuid("active_institution_id").references(
      () => institutions.id,
      {
        onDelete: "set null",
      },
    ),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("refresh_tokens_token_hash_key").on(t.tokenHash),
    index("refresh_tokens_family_idx").on(t.familyId),
    index("refresh_tokens_user_idx").on(t.userId),
  ],
);
