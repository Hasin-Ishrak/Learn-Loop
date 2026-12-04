# ADR 0012 — RBAC-only model, added permission keys and role tiers

- **Status:** Accepted (extended by [0014](./0014-permission-caching.md): caching; writing roles also needs `member:manage`)
- **Date:** 2026-12-05

## Context

Spec 2.3 gives a role → permission matrix, some cells with conditions (own
sections, enrolled, after publish, child...). The user decided that Module 1
is **RBAC only**: ABAC (FR-1.8, FR-1.9) is out of scope. The matrix has no key
for running an institution, and nothing says who may grant which role. A
"target role ⊆ granter's permissions" rule was planned, but it fails on the
matrix: Owner and Admin lack the learner keys (`submission:create`,
`exam:take`, `ai:tutor`), so they could never invite a Student, and Admin's
keys are a superset of Owner's, so an Admin could make an Owner.

## Decision

- **Permissions** in an institution are the union of the keys of the user's
  **ACTIVE** memberships there. Conditional matrix cells are granted with a
  `cond:` comment in `ROLE_PERMISSIONS` and are not evaluated.
- **Three keys are added** (not in the spec matrix, approved 2026-12-05),
  granted to Owner and Admin only:
  - `institution:manage`: institution settings, branches.
  - `member:manage`: members, invite list, guardian links, import batches.
  - `role:manage`: custom roles and their permission sets.
- Routes declare `@RequirePermission(...keys)`; the global `AuthGuard` needs
  an active institution in the token and every listed key, read from the
  database per request (suspension applies at once). An empty list never
  passes. Module 1.4 adds the cache (ADR 0014).
- **Role tiers** decide who may grant a role, by invite now and by membership
  change in 1.4 (`canGrantRole`, chosen by the user over a subset rule on
  management keys):
  1. The system `owner` role is granted only by an active Owner.
  2. Holders of `member:manage` (Owner, Admin) grant any other role,
     including custom roles.
  3. Holders of `user:invite` alone (Teacher) grant only the system `student`
     role. "To own sections" needs sections (Phase 2) and is not evaluated.
  4. Everyone else grants nothing.
- Roles from another institution are rejected (400), even when visible to
  the user through one of their own memberships.

## Consequences

- Admin can create other Admins (same tier). Only Owners create Owners.
- A Teacher may invite students into the whole institution until sections
  exist; tighten when Phase 2 adds sections.
- Custom roles (1.4) are granted only by `member:manage` holders, whatever
  keys they contain; `role:manage` is Owner/Admin only, so no lower role can
  build a more powerful role.
- Changing a role's keys means a new seed migration; the seed drift test in
  `rls.int.test.ts` fails otherwise.
