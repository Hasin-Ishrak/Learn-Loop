export * from "./schema/index.js";
export { createDb } from "./client.js";
export type { Db, CreateDbOptions } from "./client.js";
export { withTenant, withUser, withLookup } from "./tenant.js";
export type { TenantScope, Tx } from "./tenant.js";
// Query helpers re-exported so apps use the same drizzle-orm instance as the
// schema without depending on drizzle-orm directly.
export { and, eq, gt, isNull, sql } from "drizzle-orm";
