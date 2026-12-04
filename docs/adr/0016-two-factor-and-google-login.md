# ADR 0016 — TOTP 2FA and Google login

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

FR-1.3 asks for optional TOTP 2FA, which an institution can make mandatory
for Owner, Admin and Accountant, and for Google login "for staff and
students". Spec 14.1 requires TOTP secrets to be AES-GCM encrypted. Every
login path (password, phone OTP, Google) must respect 2FA, and a TOTP code
must not be usable twice.

## Decision

### TOTP

- **RFC 6238 on `node:crypto`**: HMAC-SHA1, 30 s steps, 6 digits, one step
  of drift either way. No dependency; unit tests use the published RFC 4226
  and RFC 6238 vectors.
- **Secrets** are 20 random bytes, stored in `users.totp_secret_enc` as
  AES-256-GCM (`ENCRYPTION_KEY`, fresh 12-byte IV, format
  `v1.<iv>.<tag>.<ciphertext>`). The user id is authenticated data, so a
  ciphertext copied to another user does not decrypt.
- **No replay.** `users.totp_last_step` keeps the last accepted step; a code
  is accepted only by a conditional `UPDATE ... WHERE totp_last_step < step`,
  so the same code (or an older one) never works twice, even concurrently.
  The code used to confirm enrolment counts too.
- **Enrolment** is two steps: `POST /auth/2fa/enroll` stores a pending secret
  and returns it once (base32 plus an `otpauth://` URI); `POST /auth/2fa/verify`
  with a first code turns 2FA on and returns 10 recovery codes once.
- **Recovery codes**: 10 characters from a 31-letter alphabet without
  0/1/i/l/o (about 49 bits), shown as `xxxxx-xxxxx`, stored as Argon2id
  hashes in the global table `totp_recovery_codes`, each usable once
  (conditional `UPDATE`).
- **Login with 2FA.** After the first factor, an account with 2FA gets
  `200 { mfaRequired: true, mfaTicket, expiresIn: 300 }` and no cookie. The
  ticket is an HS256 JWT with its own audience (`learnloop-mfa`), so it is
  never accepted as an access token and vice versa. `POST /auth/mfa/challenge`
  exchanges ticket + TOTP or recovery code for the normal tokens. Every
  failure answers the same 401.
- **Guessing** is limited to 10 second-factor attempts per user per 15
  minutes, shared by challenge, verify and disable.
- **Disable** (`POST /auth/2fa/disable`) needs a valid TOTP or recovery code
  and is refused (403) while an institution requires 2FA for one of the
  user's roles.

### Mandatory 2FA per institution

- `institutions.mfa_required_for_privileged`, set with
  `PATCH /institutions/current` (`institution:manage`, which also sets the
  timezone). Turning it on needs 2FA on the caller's own account (409
  otherwise), so an Owner cannot lock themselves out.
- It applies to active memberships whose role is the **system** Owner, Admin
  or Accountant role. A custom role with the same permissions is not forced
  (stated in the Module 1 plan).
- Enforced where the institution claim is granted: `switch-institution`
  answers 403, and `refresh` drops the claim (like an inactive membership).
  An access token issued before the rule was switched on keeps working until
  it expires (15 minutes at most).

### Google login

- `openid-client` (authorization code flow, PKCE S256, `state` and `nonce`).
  The three values live in a signed, httpOnly, `SameSite=Lax` cookie
  (`ll_oidc`, path `/auth/google`, 10 minutes). Lax is needed because the
  return from Google is a cross-site navigation. The cookie is cleared on
  every callback.
- **Accounts.** A known Google subject (`users.google_sub`, unique) logs in.
  Otherwise the email is used only when the ID token says
  `email_verified: true` (403 otherwise): an existing account with that email
  is linked; if none exists, an account is created (verified email, no
  password). An account already linked to a different Google subject gets 409.
- **Responses.** Both routes are browser navigations and redirect. Success:
  refresh cookie + `302 {WEB_ORIGIN}/auth/google/done` (the web app then
  calls `/auth/refresh`). With 2FA: no cookie, `302 {WEB_ORIGIN}/auth/mfa#ticket=...`
  (a fragment is not sent to servers or written to access logs). Errors are
  RFC 9457 problems like everywhere else.
- **Off unless configured**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and
  `GOOGLE_REDIRECT_URI` must be set together; without them both routes answer 404. Google's discovery document is fetched on first use and cached.
- Google login is open to any account; "staff and students" has no reliable
  signal before an institution is chosen (stated in the Module 1 plan).

## Consequences

- `ENCRYPTION_KEY` is a new required secret (API and worker share the env
  schema). Losing or rotating it makes stored TOTP secrets unreadable; there
  is no re-encryption tool yet.
- The web pages `/auth/google/done` and `/auth/mfa` do not exist yet (no web
  UI in Module 1); their paths are shared constants.
- Google login was tested against a local OpenID issuer, not Google itself.
- Recovery-code checks run up to 10 Argon2 verifications per attempt; this is
  bounded by the attempt limit.
