# ADR 0017 — Phone OTP off without an SMS provider

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

Phone OTP signup and login (ADR 0015) need an SMS provider, and none is
chosen yet. The only provider, `console`, prints the code in development and
sends nothing anywhere. With `SMS_PROVIDER` defaulting to `console`, a
deployment exposed routes that accept phone numbers, write challenges and
queue jobs, yet can never deliver a code. The feature must stay in the code
base for when a provider exists.

## Decision

- `SMS_PROVIDER` is optional with no default. Unset means phone OTP is off.
- `OTP_PEPPER` (32+ characters) is required only when `SMS_PROVIDER` is set.
- When off, `POST /auth/otp/request` and `POST /auth/otp/verify` answer an
  RFC 9457 `404` problem before any work: no rate-limit counter, no database
  write, no queue job. The check lives in one place
  (`OtpService.requireEnabled`), called first by both controller handlers,
  the same pattern as Google login (ADR 0016). The routes stay `@Public()`.
- The worker completes an `sms.otp` job that arrives while no provider is
  configured without minting a code or sending, and logs a warning with the
  challenge id only. It never retries such a job.
- Integration tests that cover phone OTP pass `SMS_PROVIDER=console`
  explicitly; the default test environment has phone OTP off.

## Consequences

- A fresh `.env` from `.env.example` runs with phone OTP off; developers who
  want it set both commented lines.
- Turning phone OTP on later is a configuration change plus a real
  `SmsSender` implementation and a new enum value; ADR 0015 still applies
  unchanged once on.
- Clients must treat a `404` from the OTP routes as "phone login not
  available" and hide the option.
