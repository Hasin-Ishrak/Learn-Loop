# ADR 0010 — Token strategy and CSRF protection

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

FR-1.2 requires 15-minute JWT access tokens and refresh tokens that rotate,
are stored hashed, live in httpOnly cookies, and use family-based reuse
detection. Spec 14.1 requires CSRF protection for cookie authentication,
Helmet and a CORS allowlist. The earlier AGENTS.md plan (an opaque session
cookie) predates the spec and is replaced by this ADR.

## Decision

- **Access token:** HS256 JWT signed with `JWT_SECRET` (Zod-validated, 32+
  characters) using `jose`. Claims: `sub`, `inst` (active institution, null
  until chosen), `typ: "access"`, `iss`, `aud`, `iat`, `exp`. Lifetime
  `ACCESS_TOKEN_TTL_SECONDS` (default 900, max 3600). Verification pins
  `algorithms: ["HS256"]`, issuer and audience, then validates claims with the
  shared Zod schema. `alg: none`, HS512 and foreign tokens are rejected. Sent as
  `Authorization: Bearer`; the web app keeps it in memory.
- **Refresh token:** 32 random bytes (base64url) in the `ll_rt` cookie:
  `HttpOnly`, `SameSite=Strict`, `Path=/auth`, `Secure` when `COOKIE_SECURE`
  (default true in production). Only its SHA-256 hash is stored in
  `refresh_tokens` (a global table; the active institution column is named
  `active_institution_id` because it is a claim, not tenant ownership).
- **Rotation:** every refresh claims the row with one conditional
  `UPDATE ... SET used_at = now() WHERE used_at IS NULL AND revoked_at IS NULL
AND expires_at > now() RETURNING`, then inserts the child in the same
  transaction. The row lock serialises concurrent claims; the second sees zero
  rows. Each refresh extends the expiry by `REFRESH_TOKEN_TTL_SECONDS`
  (sliding, default 30 days).
- **Reuse detection:** presenting a used token **within 10 s** of its rotation
  is treated as a benign race (two tabs): 401, family kept, and the cookie is
  not cleared (the winner just set a new one). Presenting it later revokes the
  whole family (`revoked_reason = 'reuse'`) and logs `auth.refresh.reuse`.
- **Logout** revokes the presented token's family; **logout-all** revokes every
  family of the user. Disabled users cannot log in or refresh.
- **CSRF:** only `/auth/refresh` and `/auth/logout` read the cookie. They
  require the `x-csrf: 1` header (cross-site forms cannot set it; cross-origin
  scripts trigger a CORS preflight that the allowlist refuses) **and** an
  `Origin` equal to `WEB_ORIGIN` (a missing Origin is rejected). Bearer-token
  endpoints are not CSRF-able because browsers never attach the header.
- **No enumeration:** login performs a dummy Argon2id verification when the
  account is missing, has no password, or is disabled, and returns the same
  401 problem body. Signup returns 409 for an existing email: this reveals
  registration, is rate-limited, and is accepted because the spec has no email
  verification step to hide behind.
- **Global guard, deny by default:** every route needs `@Public()`,
  `@Authenticated()` or `@PlatformAdmin()` (Module 1.4 adds
  `@RequirePermission`). A route without one returns 403 even with a valid
  token. `/demo/*` is platform-admin only. Bull Board is mounted as Express
  middleware, so `PlatformAdminMiddleware` gates it; browsers cannot add the
  Bearer header by themselves, so the dev-only UI needs a header-injecting
  tool.
- **Rate limits (FR-1.12):** Redis fixed windows with hashed keys: signup 5/h
  per IP, login 10/15 min per IP + email, refresh 30/min per IP. If Redis is
  down the limiter fails **closed** (503).
- **Errors:** a global filter returns RFC 9457 problems for everything; unknown
  errors become a bare 500 and are only logged.

## Consequences

- A stolen access token works until it expires (15 min); logout-all does not
  recall it. Module 1.4 permission checks read membership state, which limits
  what a stale token can do inside an institution.
- Rotating the JWT secret logs everybody out of access tokens (refresh tokens
  still work, so users recover silently).
- `trust proxy` is off: rate limits key on the socket address. A deployment
  behind a reverse proxy must enable `trust proxy` for that proxy only.
- When Redis is down, login, signup and refresh return 503.
- The 10 s grace means a thief replaying within 10 s of a rotation is not
  detected, but still receives nothing.
