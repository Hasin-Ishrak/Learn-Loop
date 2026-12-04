import {
  index,
  integer,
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

/**
 * Phone OTP challenges (FR-1.1, Module 1.5). Global table (no RLS): login
 * happens before any tenant exists.
 *
 * The API inserts a row without a code; the worker mints the 6-digit code
 * right before sending the SMS and stores only an HMAC of it (OTP_PEPPER,
 * bound to the challenge id). A new request for the same phone invalidates
 * the open challenge; a challenge is single use and allows a fixed number of
 * attempts.
 */
export const otpChallenges = pgTable(
  "otp_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // E.164, e.g. +8801712345678.
    phone: text("phone").notNull(),
    codeHash: text("code_hash"),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("otp_challenges_phone_created_idx").on(t.phone, t.createdAt)],
);

/**
 * One-time recovery codes for TOTP 2FA (FR-1.3, ADR 0016). Global table (no
 * RLS): used at login, before any tenant. Only Argon2id hashes are stored;
 * a code works once.
 */
export const totpRecoveryCodes = pgTable(
  "totp_recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("totp_recovery_codes_user_idx").on(t.userId)],
);
