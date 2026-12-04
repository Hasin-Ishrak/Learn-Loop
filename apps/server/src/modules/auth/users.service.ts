import { Injectable } from "@nestjs/common";
import { and, eq, isNull, users } from "@learnloop/db";

import { DatabaseService } from "../../common/database/database.service.js";

export type UserRow = typeof users.$inferSelect;

/** Thrown when an insert hits the unique email/phone index. */
export class DuplicateUserError extends Error {
  constructor() {
    super("duplicate user");
    this.name = "DuplicateUserError";
  }
}

/** `users` is a global table (no RLS, ADR 0009), so no tenant context. */
@Injectable()
export class UsersService {
  constructor(private readonly database: DatabaseService) {}

  async findByEmail(email: string): Promise<UserRow | undefined> {
    const [row] = await this.database.db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return row;
  }

  async findById(id: string): Promise<UserRow | undefined> {
    const [row] = await this.database.db
      .select()
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    return row;
  }

  async createWithPassword(input: {
    email: string;
    fullName: string;
    passwordHash: string;
  }): Promise<UserRow> {
    try {
      const [row] = await this.database.db
        .insert(users)
        .values(input)
        .returning();
      if (!row) throw new Error("insert returned no row");
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateUserError();
      throw error;
    }
  }

  async findByPhone(phone: string): Promise<UserRow | undefined> {
    const [row] = await this.database.db
      .select()
      .from(users)
      .where(eq(users.phone, phone))
      .limit(1);
    return row;
  }

  /** Phone-only account (OTP signup, FR-1.1): no email, no password. */
  async createWithPhone(input: {
    phone: string;
    fullName: string;
  }): Promise<UserRow> {
    try {
      const [row] = await this.database.db
        .insert(users)
        .values(input)
        .returning();
      if (!row) throw new Error("insert returned no row");
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateUserError();
      throw error;
    }
  }

  /** FR-1.3 Google login: the account linked to an OpenID subject. */
  async findByGoogleSub(sub: string): Promise<UserRow | undefined> {
    const [row] = await this.database.db
      .select()
      .from(users)
      .where(eq(users.googleSub, sub))
      .limit(1);
    return row;
  }

  /** Links a Google subject to an account that has none yet. */
  async linkGoogle(userId: string, sub: string): Promise<UserRow | undefined> {
    try {
      const [row] = await this.database.db
        .update(users)
        .set({ googleSub: sub, updatedAt: new Date() })
        .where(and(eq(users.id, userId), isNull(users.googleSub)))
        .returning();
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) return undefined;
      throw error;
    }
  }

  /** Google-only account: verified email, no password. */
  async createWithGoogle(input: {
    email: string;
    fullName: string;
    googleSub: string;
  }): Promise<UserRow> {
    try {
      const [row] = await this.database.db
        .insert(users)
        .values(input)
        .returning();
      if (!row) throw new Error("insert returned no row");
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateUserError();
      throw error;
    }
  }

  async isActivePlatformAdmin(id: string): Promise<boolean> {
    const user = await this.findById(id);
    return user?.status === "active" && user.isPlatformAdmin;
  }
}

function isUniqueViolation(error: unknown): boolean {
  // Drizzle wraps driver errors and keeps the pg error as `cause`.
  for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: string }).code === "23505") return true;
  }
  return false;
}
