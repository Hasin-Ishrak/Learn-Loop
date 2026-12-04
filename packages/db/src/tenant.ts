import { sql } from "drizzle-orm";

import type { Db } from "./client.js";

/** The transaction handle passed to callbacks. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface TenantScope {
  institutionId: string;
  userId: string;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(name: string, value: string): void {
  if (!UUID_RE.test(value)) {
    throw new TypeError(`${name} must be a UUID`);
  }
}

/**
 * Sets the RLS context for the current transaction only.
 *
 * `set_config(name, value, true)` is the bind-parameter equivalent of
 * `SET LOCAL`, which cannot take parameters. The setting ends with the
 * transaction, so nothing leaks to the next user of a pooled connection.
 */
async function setContext(
  tx: Tx,
  values: { institutionId?: string; userId?: string; lookupHash?: string },
): Promise<void> {
  await tx.execute(
    sql`SELECT
      set_config('app.institution_id', ${values.institutionId ?? ""}, true),
      set_config('app.user_id', ${values.userId ?? ""}, true),
      set_config('app.lookup_hash', ${values.lookupHash ?? ""}, true)`,
  );
}

/**
 * Runs `fn` in a transaction scoped to one institution (FR-1.10). Every tenant
 * query in the app goes through here (or `TenantDb` in the server).
 */
export async function withTenant<T>(
  db: Db,
  scope: TenantScope,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid("institutionId", scope.institutionId);
  assertUuid("userId", scope.userId);
  return db.transaction(async (tx) => {
    await setContext(tx, scope);
    return fn(tx);
  });
}

/**
 * Runs `fn` with only the user set: the user can read their own memberships
 * and institutions, nothing tenant-scoped. Used before a tenant is chosen.
 */
export async function withUser<T>(
  db: Db,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid("userId", userId);
  return db.transaction(async (tx) => {
    await setContext(tx, { userId });
    return fn(tx);
  });
}

/**
 * Runs `fn` with only a secret's hash set, so tables whose policy allows
 * `token_hash = app.lookup_hash` (invites, guardian link codes; added in later
 * sub-steps) reveal exactly the row whose secret the caller holds.
 */
export async function withLookup<T>(
  db: Db,
  lookupHash: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (lookupHash.length < 32) {
    throw new TypeError("lookupHash must be a full-length hash");
  }
  return db.transaction(async (tx) => {
    await setContext(tx, { lookupHash });
    return fn(tx);
  });
}
