# ADR 0001 — Modular monolith with three entry points

- **Status:** Accepted
- **Date:** 2026-12-02 (retrospective; records a decision made during Phase 0)

## Context

LearnLoop needs three different runtime behaviours from one domain model:

- an HTTP API for the web app and future clients;
- asynchronous work (email, ingestion, notifications) that must survive process
  restarts and be retried;
- recurring work (cleanups, digests) that runs on a schedule.

Splitting these into separate services immediately would duplicate domain code,
configuration and deployment machinery before there is any scale pressure, and
would make transactions across modules impossible. Keeping everything in one
process would instead couple HTTP latency to background work and force every
replica to own every queue consumer.

The team is small, the domain is shared, and Phase 0 is about proving the
plumbing rather than scaling it.

## Decision

Use a **modular monolith**: one NestJS codebase in `apps/server`, one Docker
image, and three entry points that compose the same modules differently.

- `src/main.api.ts` — creates the Nest HTTP app (`NestFactory.create`), enables
  CORS from `WEB_ORIGIN`, shutdown hooks, and listens on `API_PORT`. The API root
  module imports `DatabaseModule`, `RedisModule`, the demo queue producer, health
  and (outside production) Bull Board.
- `src/main.worker.ts` — creates an application context
  (`NestFactory.createApplicationContext`) and imports BullMQ processors. It does
  **not** import `DatabaseModule` yet and never binds a socket.
- `src/main.scheduler.ts` — same application-context shape, reserved for
  scheduled jobs; it currently only logs that it started.

Rules that keep the split honest:

- Environment variables are validated by `loadEnv()` **before** Nest is
  constructed, in every entry point, so a misconfigured process exits with code
  `1` instead of half-starting.
- Processors are registered only in `WorkerModule`; the API never consumes jobs.
- Bull Board is mounted only when `NODE_ENV !== "production"` and only on the
  API.
- Worker and scheduler hold the event loop open with a temporary 60-second
  `setInterval` because an application context has no listener of its own. This
  is deleted once real long-running handles exist.
- `apps/server/Dockerfile` builds one production artifact; the command decides
  which entry point runs.

## Consequences

- One build, one lockfile and one dependency graph for all three processes.
- Modules can share configuration, logging, correlation IDs and (later) the
  database layer without cross-service contracts.
- The API scales independently of workers, and a slow job cannot block requests.
- In-memory state is **not** shared between processes: anything that must be
  shared (sessions, rate limits, locks) belongs in Postgres or Redis.
- The worker cannot use the database until `DatabaseModule` is added to
  `WorkerModule`; today it only talks to Redis.
- The three processes must be started together in development (`pnpm dev`) and
  separately in production; the keep-alive interval must be replaced by real job
  handles.
- Extracting a service later is a deployment change, not a rewrite, because the
  module boundaries already exist.

## Note (2026-12-06)

The worker entry point no longer runs a keep-alive interval: its BullMQ
`notify` worker holds open Redis connections. The scheduler keeps the
interval until it has jobs. The decision above is unchanged.
