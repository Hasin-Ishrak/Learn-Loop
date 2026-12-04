# ADR 0013 — Email invites, worker-minted tokens and the notify queue

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

FR-1.4 needs email invites into an institution. An invite token is a bearer
secret: whoever holds it can join (if their account email matches). It must
not leak through the queue (Redis), the database, or logs. Accepting happens
before the invitee has chosen a tenant, but `invites` is a tenant table with
forced RLS (ADR 0009).

## Decision

- **Invite row:** `invites` holds email (lowercase), role, optional branch,
  inviter, `expires_at` (7 days), `accepted_at/by` and `token_hash`. The API
  inserts it with `token_hash` NULL and queues `email.invite` on the new
  `notify` queue with **ids only** (`institutionId`, `inviteId`, `invitedBy`)
  and `jobId = invite-<id>` (ADR 0004 idempotency).
- **The worker mints the token:** 32 random bytes (base64url). Its SHA-256 is
  written to `token_hash`, then the email is sent through nodemailer
  (`SMTP_URL`, Mailpit locally). The raw token exists only in the email. A
  retried job mints a new token, which invalidates the earlier link.
- **The link uses a fragment** (`/invites/accept#token=...`), so browsers
  never send the token to a server or a log.
- **Lookup by hash:** `invites_lookup_select` lets `withLookup(hash)` SELECT
  only the row whose `token_hash` equals the hash. Writes still need the
  tenant: accepting runs a conditional `UPDATE ... WHERE accepted_at IS NULL
AND expires_at > now()` inside `withTenant`, so an invite is single-use
  even under concurrency, then adds the membership (an existing membership
  with that role, even suspended, is left as it is).
- **Answers:** unknown token 404; expired or used 410; signed-in account
  whose email differs 403 (logged as `invite.wrong_recipient`). Accepting is
  rate-limited to 10 per 15 minutes per user.
- **The worker connects to Postgres** as `learnloop_app` (`DatabaseModule`)
  and reaches tenant data only through `withTenant`, like the API. This
  extends ADR 0004 (queue conventions unchanged).
- Own-membership policies (`memberships_self_select`,
  `institutions_member_select`, new `roles_member_select`) now apply **only
  while no tenant is set**, as ADR 0009 intended. Otherwise a query inside
  tenant A could see, and gain permissions from, the user's memberships in B.

## Consequences

- Invites are unusable until the worker has run; a stopped worker delays
  them but never leaks them.
- Resending an invite is not implemented; a retried job is the only resend.
- New secret-lookup tables (guardian link codes, 1.7) reuse
  `lookupByHashPolicy`.
- `SMTP_URL` and `MAIL_FROM` are validated env vars for API and worker.
