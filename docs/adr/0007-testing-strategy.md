# ADR 0007 — Testing strategy

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

LearnLoop spans a NestJS API, a BullMQ worker, Drizzle migrations and a web
frontend. Some behaviour (env parsing, schema validation, controller logic
with injected fakes) is fast and deterministic, while other behaviour
(migration idempotency, Postgres role privileges, pgvector queries, BullMQ job
idempotency and retries) is only meaningful against real infrastructure.
Mocking the latter would test the mock, not the system.

## Decision

- **Unit tests** (`*.test.ts`) are fast, use fakes and run with `pnpm test`.
  They must pass with Docker stopped and with no network services.
- **Integration tests** (`*.int.test.ts`) run with `pnpm test:integration` and
  use real throwaway containers through the framework-free helpers in
  `@learnloop/testing` (`startPostgres`, `startRedis`). They apply the real
  Drizzle migrations and exercise the real two-role Postgres model and BullMQ.
- Containers start **once per test run** in Vitest `globalSetup`, not once per
  file. Connection URLs are passed to test workers through `process.env`.
  Teardown stops every container; Testcontainers' Ryuk reaper stays enabled.
- `packages/testing` deliberately does not depend on `@learnloop/db` (that
  would create a Turbo cycle, because the DB package's integration tests
  depend on the testing package). It resolves the migrations folder by path
  instead.
- The privilege/extension SQL in the helper is duplicated from the dev init
  scripts; both copies must stay in sync.
- **Later**, end-to-end tests with Playwright will drive the web app against a
  real stack; they are not part of this step.

## Consequences

- `pnpm test` stays quick and CI-friendly without Docker; `pnpm test:integration`
  is a separate, slower gate that needs Docker Desktop.
- The two tiers have separate Vitest configs so unit tests never accidentally
  start containers.
- Integration tests are slower (~container startup) but catch real SQL,
  privilege and queue semantics that unit tests cannot.
- Keeping test-only credentials separate from dev credentials means a mistake
  in a test can never point at the developer's local database.
