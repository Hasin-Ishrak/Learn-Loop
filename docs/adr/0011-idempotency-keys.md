# ADR 0011 — Idempotency keys for creation POSTs

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

Spec 14.7 requires idempotency keys on the institution and invite creation
POSTs. A retried request (timeout, double click, flaky mobile network) must
not create a second institution or send a second invite.

## Decision

- `POST /institutions` and `POST /invites` use `@Idempotent()`
  (`IdempotencyInterceptor`). The `Idempotency-Key` header is **required**:
  without it the request fails with a 400 problem. Keys are 1-255 printable
  ASCII characters; clients should send a fresh UUID per user action.
- The Redis key is `idem:` + SHA-256 of `user id | method + route | key`, so
  keys are scoped per user and per route, and no user id or key is stored in
  clear text.
- The request is fingerprinted with SHA-256 of its body as canonical JSON
  (object keys sorted), so key order does not matter.
- Flow:
  1. `SET NX` a `pending` record (60 s TTL, covers a crashed request).
  2. The handler runs. On success the status and body are stored as `done`
     for **24 hours**. On error the key is deleted so the client can retry.
  3. A repeat with the same key and body replays the stored status and body
     with `Idempotent-Replayed: true`. While the first is still running it
     gets 409. The same key with a different body gets 422.
- If Redis is unreachable the request fails with 503 rather than risking a
  duplicate (same fail-closed rule as the rate limiter, ADR 0010).
- CORS allows the `Idempotency-Key` request header and exposes
  `Idempotent-Replayed`.

## Consequences

- Only these two routes need keys today; later creation POSTs opt in with
  `@Idempotent()`.
- Replays return exactly the first response, even if the resource changed
  since (standard idempotency-key semantics).
- A request that fails after its side effects (for example the invite row
  committed, then queueing the email failed) releases the key, so a retry
  can create a second invite. Accepted: the first one is never emailed and
  simply expires.
- Redis memory: one small JSON value per creation request for 24 hours.
