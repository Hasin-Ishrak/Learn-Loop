# ADR 0015 — Phone OTP signup and login

- **Status:** Accepted (extended by
  [0017](./0017-phone-otp-off-without-sms-provider.md): off without an SMS
  provider)
- **Date:** 2026-12-05

## Context

FR-1.1 needs signup and login by phone with a one-time code sent by SMS.
A 6-digit code has only 10^6 values, so storage, guessing, reuse and
enumeration all need explicit limits. No SMS provider is chosen yet.

## Decision

- **Numbers** are normalised to E.164 with `libphonenumber-js`; numbers
  without a country code are read as Bangladeshi (`BD`). Invalid numbers get
  a 400 problem.
- **Challenges** live in the global table `otp_challenges` (no RLS: login
  comes before a tenant). `POST /auth/otp/request` takes an advisory lock per
  phone, invalidates the open challenge, inserts a new one (5-minute expiry)
  without a code and queues `sms.otp` with the challenge id only.
- **The worker mints the code** (`crypto.randomInt`, 6 digits) right before
  sending, like invite tokens (ADR 0013). Only
  `HMAC-SHA256(OTP_PEPPER, challengeId:code)` is stored: a plain hash of a
  6-digit code could be reversed by trying all 10^6 values. A retried job
  mints a new code. Closed or expired challenges are not sent.
- **Verify** counts the attempt and reads the hash in one conditional
  `UPDATE` on the newest open challenge (unexpired, fewer than 5 attempts,
  code already sent), compares in constant time, then consumes it with a
  second conditional `UPDATE` (single use, race-safe). After 5 wrong codes
  the challenge is dead; the user requests a new one.
- **No enumeration.** `request` always answers 202 `{expiresIn}` after the
  same work, whether or not the phone has an account. Every failed
  verification (no challenge, wrong, expired, used, locked, disabled
  account) answers the same 401. Only a caller holding the right code learns
  that the phone has no account: then 400 asks for `fullName`, and the code
  stays usable for that retry.
- **Signup** creates a phone-only user (no email, no password). Both signup
  and login answer 200 with the usual access token and refresh cookie
  (ADR 0010).
- **Rate limits** (fail closed, ADR 0010): 20 requests per hour per IP,
  checked before the number is parsed, and 5 per hour per phone.
- **SMS** goes through an `SmsSender` abstraction. `SMS_PROVIDER=console` is
  the only provider: it prints the message only when `NODE_ENV=development`
  (number masked), and otherwise logs that a message was suppressed. Codes
  and numbers never appear in logs.
- **Time** comes from an injectable `Clock`, passed into SQL, so expiry is
  tested without waiting.

## Consequences

- `OTP_PEPPER` (32+ characters) is a new required secret for the API and
  the worker. Rotating it invalidates open codes only.
- Production has no real SMS delivery until a provider is added behind
  `SmsSender` (a new `SMS_PROVIDER` value).
- Old `otp_challenges` rows are not cleaned up yet; a scheduler job should
  delete expired rows later.
- Verify has no separate rate limit; guessing is bounded by 5 attempts per
  challenge and 5 challenges per phone per hour.
