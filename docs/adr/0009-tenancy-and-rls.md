# ADR 0009 — Tenancy and row-level security

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

An institution (a coaching center or school) is the tenant (spec 2.1). Spec
3.3 rule 6 says every query is scoped by `institution_id`, with Postgres
row-level security (RLS) as the second line of defense. FR-1.10 requires the
context to be set per transaction with `SET LOCAL app.institution_id`, by a
non-superuser app role, and the request context to live in nestjs-cls. A user
can belong to several institutions (spec 2.1) and must list them before
choosing one (FR-1.4). ADR 0003 already made the runtime role `NOBYPASSRLS`.

## Decision

- **Tenant tables** (`institutions`, `branches`, `roles`, `role_permissions`,
  `memberships`, and every later table with `institution_id`) have RLS
  **enabled and forced**. `institution_id` is `NOT NULL`, has an FK, and leads
  a composite index. The one exception is `roles` / `role_permissions`, where
  `institution_id IS NULL` marks a seeded system row.
- **Global tables** (`users`, `permissions`, and later the token and OTP
  tables) have no RLS, because login happens before a tenant is chosen.
- **Policies are declared in the Drizzle schema** (`pgPolicy`) so drizzle-kit
  generates them. `FORCE ROW LEVEL SECURITY`, the seed and the `REVOKE` on
  `permissions` are in one custom migration (`0003_rls_force_seed.sql`),
  because drizzle-kit cannot express them.
- **Fail closed.** Every policy compares with
  `nullif(current_setting('app.institution_id', true), '')::uuid`. Unset or
  empty means NULL, which matches nothing, so reads return zero rows and
  writes are rejected by `WITH CHECK`.
- **Context per transaction.** `withTenant`, `withUser` and `withLookup` in
  `@learnloop/db` open a transaction and call `set_config(name, value, true)`,
  the bind-parameter form of `SET LOCAL`. The setting dies with the
  transaction, so pooled connections never carry a tenant into the next
  request. IDs are validated as UUIDs before the transaction opens.
- **Before a tenant is chosen**, `memberships` also allows
  `user_id = app.user_id` for SELECT, and `institutions` allows rows the user
  is a member of. The `institutions` policy reads `memberships`; the
  `memberships` policies never read `institutions`, so there is no recursion.
- **Creating an institution** needs no `SECURITY DEFINER`: the service
  generates the UUID, sets it as `app.institution_id`, then inserts the
  institution and the Owner membership in that transaction.
- **System rows** are readable by every tenant but never writable at runtime:
  writes need `institution_id` equal to the tenant, which NULL never satisfies.
  A composite FK `(role_id, institution_id) -> roles(id, institution_id)`
  stops a tenant attaching permissions to a system role or another tenant's
  role. `learnloop_app` has only SELECT on `permissions`.
- **Lookup by secret** (`withLookup`, used from Module 1.3 on): a policy may
  also allow `token_hash = app.lookup_hash`, so a caller holding a
  high-entropy secret can find exactly that row without a tenant.
- **In the server**, `TenantContext` lives in nestjs-cls under `tenant`. Feature
  code reaches tenant data only through `TenantDb.run()` /
  `TenantDb.runAsUser()`, which fail before touching the database when the
  context is missing.
- **No `SECURITY DEFINER` functions and no `BYPASSRLS`** anywhere.

## Consequences

- A forgotten `WHERE institution_id = ...` returns nothing instead of another
  tenant's data. Bugs show up as empty results, not leaks.
- FORCE means the owner role is also filtered. Future data migrations that
  touch tenant rows must set the context or briefly use `NO FORCE` inside the
  migration.
- Seed changes need a new migration. `rls.int.test.ts` fails if the database
  drifts from `ROLE_PERMISSIONS` in `@learnloop/shared`.
- `rls.int.test.ts` also scans the catalog and fails if any table with
  `institution_id` lacks forced RLS, a policy or a leading index, or if a
  policy declared in the Drizzle schema is missing from the database. New
  tenant tables are covered automatically.
- Every query that needs a tenant runs inside a transaction, which costs one
  extra round trip (`set_config`) per unit of work.
- FK checks bypass RLS by design. `memberships.role_id` can point at any role
  row, so the service must resolve the role through RLS (system or own
  institution) before assigning it.
