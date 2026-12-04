import { sql, type SQL } from "drizzle-orm";
import { pgPolicy } from "drizzle-orm/pg-core";

/**
 * Row-Level Security building blocks (FR-1.10, ADR 0009).
 *
 * Context is set per transaction by `withTenant` / `withUser`
 * (`set_config(..., true)`, the bind-parameter equivalent of SET LOCAL).
 * `nullif(..., '')` turns an unset or empty setting into NULL, and any
 * comparison with NULL is not true, so every policy fails closed.
 */
export const CURRENT_INSTITUTION_ID = sql.raw(
  `nullif(current_setting('app.institution_id', true), '')::uuid`,
);
export const CURRENT_USER_ID = sql.raw(
  `nullif(current_setting('app.user_id', true), '')::uuid`,
);

/**
 * Standard policy for a tenant table: every command is limited to rows of the
 * active institution, and writes must stay inside it.
 */
export function tenantIsolationPolicy(
  table: string,
  column: SQL = sql.raw("institution_id"),
) {
  const predicate = sql`${column} = ${CURRENT_INSTITUTION_ID}`;
  return pgPolicy(`${table}_tenant_isolation`, {
    as: "permissive",
    for: "all",
    using: predicate,
    withCheck: predicate,
  });
}

/**
 * Seeded system rows (institution_id IS NULL) are readable by every tenant.
 * Only SELECT: writes still need institution_id = active tenant, which NULL
 * never satisfies, so system rows are not writable at runtime.
 */
export function systemRowsReadablePolicy(table: string) {
  return pgPolicy(`${table}_system_rows_select`, {
    as: "permissive",
    for: "select",
    using: sql`institution_id IS NULL`,
  });
}

/**
 * Hash of a high-entropy secret (invite token, later guardian link code) the
 * caller holds. Set by `withLookup` only; NULL otherwise.
 */
export const CURRENT_LOOKUP_HASH = sql.raw(
  `nullif(current_setting('app.lookup_hash', true), '')`,
);

/**
 * SELECT the single row whose secret the caller already holds, with no tenant
 * chosen yet (accepting an invite). Writes still need the tenant policy.
 */
export function lookupByHashPolicy(table: string, column = "token_hash") {
  return pgPolicy(`${table}_lookup_select`, {
    as: "permissive",
    for: "select",
    using: sql`${sql.raw(column)} = ${CURRENT_LOOKUP_HASH}`,
  });
}
