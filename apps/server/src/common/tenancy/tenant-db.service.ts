import { Injectable } from "@nestjs/common";
import { withTenant, withUser, type Tx } from "@learnloop/db";
import { ClsService } from "nestjs-cls";

import { DatabaseService } from "../database/database.service.js";
import { getTenantContext } from "./tenant-context.js";

/** Thrown when tenant data is requested without a tenant context. */
export class MissingTenantContextError extends Error {
  constructor(what: string) {
    super(`No ${what} in the request context`);
    this.name = "MissingTenantContextError";
  }
}

/**
 * The only way feature code reaches tenant data. Every call runs in a
 * transaction with the RLS context taken from CLS (FR-1.10), so a query can
 * never run against "no tenant" by accident: it fails before touching the DB.
 */
@Injectable()
export class TenantDb {
  constructor(
    private readonly database: DatabaseService,
    private readonly cls: ClsService,
  ) {}

  /** Runs `fn` scoped to the active institution of the current request. */
  async run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const ctx = getTenantContext(this.cls);
    if (!ctx) throw new MissingTenantContextError("user");
    if (!ctx.institutionId) {
      throw new MissingTenantContextError("active institution");
    }
    return withTenant(
      this.database.db,
      { institutionId: ctx.institutionId, userId: ctx.userId },
      fn,
    );
  }

  /** Runs `fn` with only the current user set (own memberships/institutions). */
  async runAsUser<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const ctx = getTenantContext(this.cls);
    if (!ctx) throw new MissingTenantContextError("user");
    return withUser(this.database.db, ctx.userId, fn);
  }
}
