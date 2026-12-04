import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const userStatus = pgEnum("user_status", ["active", "disabled"]);

/**
 * Global table (no RLS): a person can belong to several institutions, and
 * login happens before an institution is chosen (spec 2.1, FR-1.4).
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Stored lowercase; the CHECK keeps the unique index case-insensitive.
    email: text("email"),
    // E.164, e.g. +8801712345678.
    phone: text("phone"),
    // Null for phone-only (OTP) and Google-only accounts.
    passwordHash: text("password_hash"),
    fullName: text("full_name").notNull(),
    // FR-1.13 minors' privacy.
    dateOfBirth: date("date_of_birth"),
    guardianConsent: boolean("guardian_consent").notNull().default(false),
    // Platform Super Admin is a flag, not a tenant role (spec 2.2).
    isPlatformAdmin: boolean("is_platform_admin").notNull().default(false),
    status: userStatus("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("users_email_key").on(t.email),
    uniqueIndex("users_phone_key").on(t.phone),
    check(
      "users_email_or_phone",
      sql`${t.email} IS NOT NULL OR ${t.phone} IS NOT NULL`,
    ),
    check("users_email_lowercase", sql`${t.email} = lower(${t.email})`),
  ],
);
