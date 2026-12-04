# ADR 0014 — Permission caching, invalidation and role-definition tier

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

Every `@RequirePermission` route reads the caller's permissions (ADR 0012).
Reading them from Postgres on every request is correct but costs a
transaction per request. The plan for Module 1.4 asks for a Redis cache with
pub/sub invalidation that never falls back to "allow". A cache must not keep
a suspended member's access alive, including when a reader races a change.

Custom roles (spec 2.4) also need an escalation rule: a custom role holding
`role:manage` could otherwise add any key to itself.

## Decision

- **Two levels.** `PermissionService.grantorIn(user, inst)` looks in an
  in-process map (30 s), then Redis `perm:<inst>:<user>` (10 min), then the
  database. Entries hold the permission keys and system role keys of the
  user's ACTIVE memberships in that institution.
- **Versioned entries.** Each institution has a counter `perm:ver:<inst>`. A
  reader reads the counter (in the same `MGET` as the entry) **before** the
  database and tags what it writes with it. An entry is used only if its tag
  equals the current counter, so data loaded from an older state is never
  served after a change, however the reads and writes interleave.
- **Invalidation is per institution.** Changes to memberships (PATCH
  /members, invite accept) and to role permissions (PATCH /roles) call
  `invalidate(inst)`: `INCR perm:ver:<inst>` and `PUBLISH perm:invalidate
<inst>` in one `MULTI`. It runs **inside** the transaction, so a Redis
  failure rolls the change back (503), and again **after** commit, which
  rejects anything a reader cached between the two calls. A coarse,
  per-institution scope keeps it simple; membership changes are rare.
- **In-process cache only while subscribed.** Each API instance subscribes
  to `perm:invalidate` on a separate connection and drops the institution's
  entries on a message. It keeps a per-institution epoch so a load that
  overlapped a message is not stored. The map is used only while the
  subscription is live; on disconnect it is cleared and switched off, and on
  reconnect it starts empty (messages may have been missed).
- **Redis down → database.** Any Redis error or a call slower than 250 ms
  skips the cache for that request and reads Postgres. There is no path that
  answers "allowed" without data. Changes that must invalidate are refused
  (503) while Redis is down.
- `membershipState` (switching, refresh) is not cached.
- **Role definitions are an Admin-tier act** (extends ADR 0012): `GET /roles`
  needs `role:manage`; creating, editing and deleting roles needs
  `role:manage` **and** `member:manage`. Whoever may write roles may already
  grant every non-Owner role, so a role definition never gives its author
  more than they have. Owner remains a system role key, never a key set.
- **Members** (`GET /members`, `PATCH /members/:id`, `member:manage`) follow
  the role tiers for both the current and the new role (an Admin cannot
  change an Owner), change status only between `active` and `suspended`,
  and keep at least one active Owner. The active Owners are locked
  (`FOR UPDATE`, ordered) before the target row, so concurrent demotions
  serialize without deadlocks.
- **Route marking.** An integration test walks every Nest handler and fails
  if one has no access policy, or a `permission` policy with no keys. A
  second test calls every permission route as each system role and checks
  that access matches `ROLE_PERMISSIONS`.

## Consequences

- A suspended member loses access on the next request after the API change
  commits. A direct SQL change (outside the API) is visible after at most
  10 minutes, or 30 s for the in-process copy once the Redis entry is gone.
- Any membership or role change in an institution drops every cached set in
  it; the next request per user reads the database once.
- While Redis is down, permission checks cost one database transaction each
  and member/role changes and invite accepts answer 503.
- `GET /roles` needs `role:manage`, so a Teacher (who may invite Students)
  cannot look up the Student role id through the API.
