# LearnLoop — Agent Handoff & Project State

> **Living document.** Read this before exploring the repository.
> Every agent that changes the project must update this file before finishing:
>
> 1. Refresh **Current status** and the **File map** if structure changed.
> 2. Append a dated entry to **Session log** describing what changed and what was verified.
> 3. Do not remove history from the session log unless the user asks.
>
> Last updated: **2026-12-06**

---

## 1. What this repository is

LearnLoop is a pnpm + Turborepo monorepo. Phase 0 is complete: the server,
database, queue, web shell, tests and CI all work end to end. Product features
(auth, tenancy, courses) are not implemented yet.

| Workspace          | Purpose                                                          | Status                           |
| ------------------ | ---------------------------------------------------------------- | -------------------------------- |
| `apps/server`      | NestJS modular monolith with API, worker, scheduler entry points | Implemented (Phase 0)            |
| `apps/web`         | TanStack Start web app with a live health/status page            | Implemented (shell)              |
| `packages/shared`  | Zod schemas + shared types (ESM, `tsc` → `dist/`)                | Health, queues, errors, RBAC map |
| `packages/config`  | Shared TypeScript configs                                        | Base + Node/Nest config          |
| `packages/db`      | Drizzle ORM schema, migrations, client, `db:check`               | Tenancy schema + forced RLS      |
| `packages/testing` | Testcontainers helpers (`startPostgres`, `startRedis`)           | Implemented                      |
| `infra`            | Local Docker Compose: Postgres 16 + pgvector, Redis 7, Mailpit   | Implemented                      |

Node target: **22**. Local Windows machine used for verification ran Node
**24.11.0**; everything used is available in Node 22 (notably
`process.loadEnvFile`, added in Node 20.12).

---

## 2. Current status

### Done

- `@learnloop/server` package: ESM, NodeNext, decorators enabled, `dist/` output.
- Three entry points:
  - `src/main.api.ts` → HTTP API on `API_PORT` (default 3000)
  - `src/main.worker.ts` → worker application context (BullMQ processor)
  - `src/main.scheduler.ts` → scheduler application context (no jobs yet)
- Health endpoints: `GET /health/live`; `GET /health/ready` runs real Postgres
  `SELECT 1` and Redis `PING` probes with a 2 s timeout and returns 503 when
  either is down.
- Zod env schema + fail-fast loader; `.env.example`; Node's built-in `.env` loading;
  `WEB_ORIGIN` drives a CORS allowlist (never `*`).
- Typed global `ConfigService` (`AppConfigModule`), no `@nestjs/config`.
- pino logging via `nestjs-pino`: pretty in development, JSON in production.
- Correlation ID: reuse incoming `x-request-id`, else UUID; response header; log field;
  stored in CLS (`nestjs-cls`) under `correlationId`.
- Redaction of `authorization` and `cookie` headers (and credential/PII body
  fields) in logs.
- Unit tests for env parsing, e2e tests for health (Vitest + supertest).
- Dockerfile for a production image (all three entry points share one image).
- Local infrastructure stack in `infra/`: Postgres 16 + pgvector, Redis 7
  (AOF), Mailpit, with a two-role Postgres model and init scripts.
- `@learnloop/db` package: Drizzle ORM + pg, `createDb`, migrations, `db:check`.
- **Module 1.1 (tenancy + RLS):** `users` (global), `institutions`, `branches`,
  `roles`, `role_permissions`, `memberships` with **forced RLS** (policies
  declared in the Drizzle schema), seeded permission keys / system roles /
  role permissions, `withTenant` / `withUser` / `withLookup` in `@learnloop/db`,
  `TenantContext` (CLS) + `TenantDb` in the server. ADR 0009.
- NestJS API connected to Postgres as `learnloop_app` via `DatabaseModule`.
- Drizzle migrations run as `learnloop_owner` (`DATABASE_MIGRATION_URL`).
- `RedisModule`/`RedisService` for the API; BullMQ `notify` queue end to end
  (API producer → worker processor, Zod-validated id-only payloads,
  deterministic `jobId`). The Phase 0 `demo` queue was removed 2026-12-06.
- Bull Board mounted at `/admin/queues`, development only, platform admins only.
- **Module 1.2 (auth core):** email signup/login (Argon2id), 15-min HS256
  access JWT, rotating hashed refresh token in the `ll_rt` cookie with family
  reuse detection, logout / logout-all / me, CSRF guard, Helmet, global RFC 9457
  filter, deny-by-default `AuthGuard` (`@Public` / `@Authenticated` /
  `@PlatformAdmin`), Redis rate limits. ADR 0010.
- **Module 1.3 (institutions, switching, branches, invites):**
  `POST /institutions` (creator = Owner), `GET /institutions/mine`,
  `POST /auth/switch-institution`, branches CRUD, email invites (create,
  list, accept) sent by the worker through the `notify` queue and
  nodemailer, `@RequirePermission` (DB read per request), `@Idempotent()`
  keys, role tiers. ADRs 0011, 0012, 0013.
- **Module 1.4 (RBAC):** permission cache (in-process 30 s + Redis 10 min,
  versioned per institution, pub/sub invalidation, DB fallback),
  `GET/PATCH /members`, custom roles `GET/POST/PATCH/DELETE /roles`, role
  tiers on membership changes, last-Owner guard, route-marking test and
  endpoint x role matrix. ADR 0014.
- **Module 1.5 (phone OTP):** `POST /auth/otp/request` and
  `/auth/otp/verify` (login, or phone-only signup with `fullName`), codes
  minted by the worker and stored as an HMAC, 5-minute expiry, 5
  attempts, single use, rate limits, console SMS provider. ADR 0015.
  Switched off (404) unless `SMS_PROVIDER` is set (ADR 0017).
- **Module 1.6 (2FA + Google):** TOTP 2FA (enrol/verify/disable,
  AES-GCM secrets, replay protection, recovery codes, MFA ticket for
  every login path), mandatory 2FA per institution for Owner/Admin/
  Accountant (`PATCH /institutions/current`), Google login with PKCE,
  state and nonce (off unless configured). ADR 0016.
- `apps/web`: TanStack Start + React 19 + Tailwind v4; SSR status page that
  fetches `/health/live` and `/health/ready` through `apiFetch`, validating every
  response with `HealthResponseSchema`.
- `@learnloop/shared`: health, queue names/payloads, errors and pagination
  schemas, permission keys, system roles and `ROLE_PERMISSIONS` (RBAC map;
  seeded into the database, not enforced by the API yet).
- `@learnloop/testing`: Testcontainers helpers with two-tier tests.
- ADRs 0001-0017 with an index (`docs/adr/README.md`); README quick start,
  ports, scripts, structure, troubleshooting.
- GitHub Actions CI (`.github/workflows/ci.yml`): parallel `verify` and
  `integration` jobs, least-privilege permissions, pnpm from `packageManager`,
  Node 22, Turborepo cache; Dependabot for npm + actions, CI badge in README.
- Prettier is enforced in CI via `format:check`; `.prettierignore` excludes
  generated files (`routeTree.gen.ts`, Drizzle snapshots) and the lockfile.
- All checks (`format:check`, `build`, `typecheck`, `lint`, `test`,
  `test:integration`) pass from a clean clone.

### Not done yet

- Module 1 is in progress (sub-steps 1.7-1.9 remain): no guardians,
  onboarding or impersonation. No real SMS provider, so phone OTP
  login is off by default (`SMS_PROVIDER` unset: both OTP routes answer
  404; `console` only prints in development). Google login is tested only against a
  local OpenID issuer. The plan is summarized in
  section 11.
- No academic tables (sessions, courses, sections, enrollments): Phase 2.
- `/health/ready` covers Postgres and Redis; there are no other dependency
  probes (e.g. object storage, mail).
- The scheduler does not connect to the database yet (the worker does,
  for invite emails).
- Scheduler has no jobs; it only keeps the event loop alive.
- `infra/docker-compose.yml` contains infrastructure only; the app image
  (`apps/server/Dockerfile`) is not part of that compose file.
- No deployment pipeline (CI only verifies).

---

## 3. Server architecture

```
apps/server/src/
  main.api.ts              HTTP app: env, pino, CORS, shutdown hooks, listen
  main.worker.ts           application context + BullMQ processors (they keep it alive)
  main.scheduler.ts        application context + keep-alive (no jobs yet)
  app.module.ts            API root: Config, Logger, CLS, DB, Redis, BullMQ, auth, IAM,
                           institutions, invites, health, Bull Board (dev)
  worker.module.ts         Config, Logger, DB, Redis, BullMQ, notify processor
  scheduler.module.ts      Config + Logger only
  common/
    config/env.ts          Zod schema + parseEnv() + loadEnv()
    config/config.module.ts  @Global module exposing typed ConfigService
    context/context.module.ts  global ClsModule setup
    cors/cors-options.ts   CORS allowlist from WEB_ORIGIN (never "*")
    database/              DatabaseModule + DatabaseService (pg Pool)
    redis/                 RedisModule + RedisService, BullMQ connection options
    logging/logger.module.ts nestjs-pino config
    logging/correlation-id.ts request ID helpers shared by pino + CLS
  modules/
    health/                live + ready (real Postgres/Redis probes)
    auth/, iam/, institutions/, invites/   Module 1 API features
    notify/                worker only: notify queue processor (email, SMS)
```

Boot order:

1. `main.*` calls `loadEnv()`.
2. `loadEnv()` loads `.env` (if present), parses `process.env` with Zod, and
   `process.exit(1)` with a readable problem list on failure.
3. The validated `Env` object is passed explicitly to
   `AppModule.forRoot(env)` / `WorkerModule.forRoot(env)` /
   `SchedulerModule.forRoot(env)`.

Why explicit `forRoot(env)`: env validation must happen **before** Nest is
constructed, and e2e tests can inject a test env without touching `process.env`.

### Entry point behaviour

- **API**: `NestFactory.create`, `bufferLogs: true`, `app.useLogger(app.get(Logger))`,
  `app.enableCors(getCorsOptions(env))`, `app.enableShutdownHooks()`, listens on
  `env.API_PORT`.
- **Worker / scheduler**: `NestFactory.createApplicationContext`,
  `enableShutdownHooks()`, logs the started message.
  The scheduler runs `setInterval(() => {}, 60_000)` to keep the Node event
  loop alive: an application context has no HTTP listener and would exit
  immediately. The worker no longer needs it: the BullMQ `notify` worker holds
  open Redis connections (verified 2026-12-06).

### Health

- `GET /health/live` → `200 {"status":"ok"}` (independent of dependencies)
- `GET /health/ready` →
  `200 {"status":"ok","checks":{"database":"up","redis":"up"}}`, or `503` with
  `"database":"down"` / `"redis":"down"` (and `"status":"unavailable"`) when a
  dependency fails. Each probe has a 2 s timeout.
- Responses are built and validated through `HealthResponseSchema` from
  `@learnloop/shared`; keep the response shape stable.
- The web status page polls both endpoints every 5 s through `apiFetch`, which
  validates the payload with the same schema.

---

## 4. Local development quickstart

```powershell
pnpm install
Copy-Item infra/.env.example infra/.env; Copy-Item apps/server/.env.example apps/server/.env; Copy-Item apps/web/.env.example apps/web/.env; Copy-Item packages/db/.env.example packages/db/.env
pnpm infra:up        # Postgres + Redis + Mailpit, waits until healthy
pnpm db:migrate      # Drizzle migrations as learnloop_owner
pnpm dev             # web + API + worker + scheduler, via Turbo
```

`pnpm dev` (root) runs Turbo, which starts `@learnloop/web` (Vite, 5173) and the
`@learnloop/server` `dev` script (`concurrently`: API, worker, scheduler). Turbo
builds `@learnloop/shared` and `@learnloop/db` first (`dependsOn: ^build`), so no
manual build step is needed. Stop with Ctrl+C. The first start takes ~20-30 s
before the API answers on port 3000.

The stack is required: `/health/ready` checks Postgres and Redis, and the worker
needs Redis. Run `pnpm infra:up` first (it needs Docker Desktop).

Single process:

```powershell
pnpm --filter @learnloop/server dev:api
pnpm --filter @learnloop/server dev:worker
pnpm --filter @learnloop/server dev:scheduler
```

Check the API:

```powershell
curl.exe -i http://localhost:3000/health/live
```

Expected: `200`, body `{"status":"ok"}`, and an `x-request-id` response header.
`/health/ready` additionally reports `database` and `redis`.

The four `.env` files exist locally on the current machine but are gitignored and
must never be committed. `apps/web/.env` is optional because `VITE_API_URL`
defaults to `http://localhost:3000`; `packages/db/.env` is mandatory for
`pnpm db:migrate`.

---

## 5. Environment variables

Schema is in `apps/server/src/common/config/env.ts`.

| Variable                    | Required | Default                                | Notes                                         |
| --------------------------- | -------- | -------------------------------------- | --------------------------------------------- |
| `NODE_ENV`                  | no       | `development`                          | `development` \| `test` \| `production`       |
| `API_PORT`                  | no       | `3000`                                 | coerced to int, 1–65535                       |
| `LOG_LEVEL`                 | no       | `info`                                 | pino levels incl. `silent`                    |
| `DATABASE_URL`              | **yes**  | —                                      | must be a valid URL (app role)                |
| `REDIS_URL`                 | **yes**  | —                                      | must be a valid URL                           |
| `WEB_ORIGIN`                | no       | `http://localhost:5173`                | CORS allowlist origin                         |
| `JWT_SECRET`                | **yes**  | —                                      | HS256 key, 32+ characters                     |
| `ACCESS_TOKEN_TTL_SECONDS`  | no       | `900`                                  | 60–3600                                       |
| `REFRESH_TOKEN_TTL_SECONDS` | no       | `2592000`                              | 30 days, sliding per rotation                 |
| `COOKIE_SECURE`             | no       | `true` in production                   | `true` \| `false`; refresh cookie Secure flag |
| `SMTP_URL`                  | no       | `smtp://localhost:1025`                | outbound email (Mailpit locally)              |
| `MAIL_FROM`                 | no       | `LearnLoop <no-reply@learnloop.local>` | sender of invite emails                       |
| `SMS_PROVIDER`              | no       | — (phone OTP off)                      | `console` prints SMS in development only      |
| `OTP_PEPPER`                | with SMS | —                                      | HMAC key for OTP codes, 32+ characters        |
| `ENCRYPTION_KEY`            | **yes**  | —                                      | AES-256-GCM key, base64 of 32 bytes           |
| `GOOGLE_CLIENT_ID`          | no       | —                                      | Google login; all three or none               |
| `GOOGLE_CLIENT_SECRET`      | no       | —                                      | Google login; all three or none               |
| `GOOGLE_REDIRECT_URI`       | no       | —                                      | `.../auth/google/callback`                    |

`DATABASE_URL` is used by the API (`DatabaseService` + `/health/ready`) and
`REDIS_URL` by the API (readiness, BullMQ producer) and the worker (BullMQ
consumer). Both are required so a missing value fails before Nest starts.

Invalid/missing config prints a list like:

```
Invalid environment variables:
  - DATABASE_URL: Required

See apps/server/.env.example for the full list of variables.
```

and exits with code `1` before Nest starts.

`DATABASE_URL` uses the least-privilege runtime role `learnloop_app`.
`apps/server/.env.example` also documents a **commented**
`DATABASE_MIGRATION_URL` for the schema owner `learnloop_owner`; it is
intentionally **not** part of the Zod schema yet (that lands with
`packages/db` migrations).

### `infra/.env`

The compose stack reads its own file, `infra/.env` (gitignored, copy from
`infra/.env.example`):

| Variable                   | Purpose                                                               |
| -------------------------- | --------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`        | bootstrap superuser `postgres` password (init scripts + tooling only) |
| `POSTGRES_DB`              | maintenance database, default `postgres`                              |
| `LEARNLOOP_OWNER_PASSWORD` | password for `learnloop_owner` (migrations / DDL)                     |
| `LEARNLOOP_APP_PASSWORD`   | password for `learnloop_app` (runtime, least privilege)               |

Passwords in `apps/server/.env.example` must stay in sync with
`infra/.env.example`; the two files are the source of truth for local
credentials. `infra/.env` itself is dev-only and never committed.

---

## 6. Scripts

Root `package.json` (Turborepo):

| Command                 | Action                                                         |
| ----------------------- | -------------------------------------------------------------- |
| `pnpm dev`              | Runs `dev` in web + server (API, worker, scheduler)            |
| `pnpm build`            | Turbo `build`, dependency-aware (`^build`)                     |
| `pnpm lint`             | Turbo `lint`                                                   |
| `pnpm typecheck`        | Turbo `typecheck` (depends on `^build`)                        |
| `pnpm test`             | Turbo `test` — fast unit tests only, no Docker needed          |
| `pnpm test:integration` | Turbo `test:integration` — requires Docker Desktop running     |
| `pnpm format`           | `prettier --write .`                                           |
| `pnpm format:check`     | `prettier --check .` (same check CI runs)                      |
| `pnpm infra:up`         | Start local infra (Postgres/Redis/Mailpit) and wait for health |
| `pnpm infra:down`       | Stop/remove containers, keep volumes                           |
| `pnpm infra:reset`      | **Destructive:** `down -v`, deletes DB/Redis data              |
| `pnpm infra:logs`       | Follow logs from all infra services                            |
| `pnpm infra:ps`         | Show infra container status/health                             |
| `pnpm db:migrate`       | Run Drizzle migrations as `learnloop_owner`                    |
| `pnpm db:generate`      | Generate a new Drizzle migration from the schema               |

All `infra:*` and `db:*` scripts must be run from the repository root.
`packages/db` also has: `db:generate:custom`, `db:studio`, `db:check`,
`build`, `typecheck`.

`apps/web` scripts: `dev` (Vite on port 5173), `build`, `start` (preview),
`typecheck`, `lint`, `test`. The web app imports `@learnloop/shared`; Turbo
`dependsOn: ^build` builds it (and `@learnloop/db`) before `dev`, `build`,
`typecheck` and `test`, so a clean checkout needs no manual build.

`apps/server/package.json`:

| Command                                          | Action                                                  |
| ------------------------------------------------ | ------------------------------------------------------- |
| `build`                                          | Builds `@learnloop/shared`, `@learnloop/db`, then `tsc` |
| `typecheck`                                      | `tsc -p tsconfig.json --noEmit` (includes tests)        |
| `lint`                                           | `eslint src`                                            |
| `test`                                           | `vitest run`                                            |
| `dev:api` / `dev:worker` / `dev:scheduler`       | `nest start --watch --entryFile main.*`                 |
| `dev`                                            | `concurrently` all three dev scripts                    |
| `start:api` / `start:worker` / `start:scheduler` | `node --enable-source-maps dist/main.*.js`              |

`build` builds shared first so the exact command
`pnpm --filter @learnloop/server build` works from a clean checkout.

---

## 7. Docker

### App image

The Dockerfile is `apps/server/Dockerfile`. It is a multi-stage build:
install workspace → build server → `pnpm deploy --prod` → small Node 22 Alpine
runtime. The `.dockerignore` at the repo root excludes `node_modules`, `dist`,
`.env`, `.git`, etc.

Build from the repository root:

```powershell
docker build -f apps/server/Dockerfile -t learnloop-server .
```

Run the API:

```powershell
docker run --rm -p 3000:3000 --env-file apps/server/.env -e NODE_ENV=production learnloop-server
```

> **Important:** `apps/server/.env` may contain `NODE_ENV=development`, and the
> local dev value would disable JSON logging. Always pass
> `-e NODE_ENV=production` **after** `--env-file` so it overrides the file.
> The runtime image does not include `pino-pretty` (a devDependency).

Run the worker or scheduler from the same image:

```powershell
docker run --rm --env-file apps/server/.env -e NODE_ENV=production learnloop-server node dist/main.worker.js
docker run --rm --env-file apps/server/.env -e NODE_ENV=production learnloop-server node dist/main.scheduler.js
```

Only the API should publish `-p 3000:3000`.

Verified image size at creation: ~276 MB (`learnloop-server:local`).

### Local infrastructure stack (`infra/`)

```powershell
Copy-Item infra/.env.example infra/.env   # first time only
pnpm infra:up
pnpm infra:ps
```

Three services, all bound to `127.0.0.1`, on the `learnloop-net` network
(project name `learnloop`):

| Service              | Image                                 | Ports                  | Persistence           |
| -------------------- | ------------------------------------- | ---------------------- | --------------------- |
| `learnloop-postgres` | `pgvector/pgvector:pg16`              | 5432                   | `learnloop_pgdata`    |
| `learnloop-redis`    | `redis:7-alpine` (`--appendonly yes`) | 6379                   | `learnloop_redisdata` |
| `learnloop-mailpit`  | `axllent/mailpit`                     | 1025 (SMTP), 8025 (UI) | none (ephemeral)      |

Healthchecks: `pg_isready`, `redis-cli ping`, `wget --spider /livez`
(the Mailpit image is BusyBox-based and does ship `wget`). `pgvector/pgvector:pg16`
is Postgres 16 — do not "upgrade" it to 17, the volume is not compatible and
the project targets 16.

### Hosted database (Neon)

The main checkout's `.env` files point at a Neon project instead of the
local Docker Postgres (Redis and Mailpit still run locally):

- Project `LearnLoop` (`square-queen-89648687`), AWS ap-southeast-1, org
  `org-lingering-waterfall-64233368`, branch `main`, database `learnloop`.
- **Postgres 18** (Neon's default; `neon init` cannot pick a version). Kept
  on 18 by the user's choice on 2026-12-06. Local Docker and Testcontainers
  stay on 16, so features newer than 16 must not be used in migrations.
- Same two-role model, created by SQL (not the Neon console, whose roles
  join `neon_superuser`): `learnloop_owner` owns the database and schema,
  `learnloop_app` is `NOSUPERUSER NOBYPASSRLS`; extensions and default
  privileges mirror `infra/postgres/init/02`-`03`.
- `DATABASE_URL` = pooled host + `learnloop_app`; `DATABASE_MIGRATION_URL` =
  direct host + `learnloop_owner`; both `sslmode=verify-full`, no
  `channel_binding`. The old Docker URLs stay as comments.
- `neon init` also wrote Neon's admin URLs to the root `.env.local` and a
  `.neon` link file (both gitignored). No `neon.ts` (`--no-config`).

Postgres uses a **two-role** model created by the init scripts:

| Role              | Used by    | Rights                                                                                                      |
| ----------------- | ---------- | ----------------------------------------------------------------------------------------------------------- |
| `learnloop_owner` | migrations | owns both databases + schema `public`; full DDL                                                             |
| `learnloop_app`   | runtime    | `CONNECT`, `USAGE` on `public`, DML on owner-created tables/sequences; no DDL, `NOBYPASSRLS`, not superuser |

Init scripts in `infra/postgres/init/` (`01-roles.sh`, `02-extensions.sh`,
`03-privileges.sh`) run **only when the data volume is empty**. Editing them
requires `pnpm infra:reset` + `pnpm infra:up`. They use `set -euo pipefail` and
`psql -v ON_ERROR_STOP=1`; passwords come from `LEARNLOOP_OWNER_PASSWORD` /
`LEARNLOOP_APP_PASSWORD`, never from SQL literals. `.gitattributes` pins
`*.sh` to LF so the container never sees CRLF.

Databases: `learnloop` (dev) and `learnloop_test` (tests), both with
`vector`, `pg_trgm`, `pgcrypto`.

Details and troubleshooting: `infra/README.md`.

---

## 8. Testing

Two tiers:

| Tier        | Files                               | Command                 | Docker? |
| ----------- | ----------------------------------- | ----------------------- | ------- |
| Unit        | `*.test.ts` (never `*.int.test.ts`) | `pnpm test`             | No      |
| Integration | `*.int.test.ts` only                | `pnpm test:integration` | Yes     |

- **Unit tests** are fast and use fakes; `pnpm test` must pass with Docker
  stopped. Each package's `vitest.config.ts` excludes `**/*.int.test.ts`.
- **Integration tests** use real throwaway containers via the framework-free
  helpers in `@learnloop/testing` (`startPostgres`, `startRedis`,
  `startIntegrationEnvironment`). They are configured by a separate
  `vitest.int.config.ts` per package with `globalSetup`, `testTimeout` /
  `hookTimeout` of 120 s, and `fileParallelism: false`.
- Containers start **once per test run** via Vitest `globalSetup` (simpler
  than per-file `beforeAll`, which would create one container per file). The
  global setup copies connection URLs into `process.env` (`TEST_POSTGRES_*`,
  `TEST_REDIS_URL`) before workers start; teardown stops every container.
  Testcontainers' Ryuk reaper stays enabled — never disable it.
- If Docker is unavailable the helpers throw a clear error instead of hanging.
- `packages/db/src/database.int.test.ts`: migrations are idempotent, extensions
  exist, the app role is `NOSUPERUSER`/`NOBYPASSRLS` with DML but no DDL, and
  `vector` / `pg_trgm` smoke queries work.
- `apps/server/src/queue.int.test.ts`: BullMQ job idempotency and retry/backoff
  against a throwaway Redis, without booting Nest.
- `apps/server/src/common/config/env.test.ts` and `app.e2e.test.ts` are unit
  tests; Vitest there uses **SWC** (`unplugin-swc` + `@swc/core`) because the
  default esbuild transform drops decorator metadata. The server itself is
  compiled with `tsc`.

Run:

```powershell
pnpm test                # unit only; Docker not required
pnpm test:integration    # requires Docker Desktop
pnpm --filter @learnloop/db test:integration
pnpm --filter @learnloop/server test:integration
docker ps                # verify no test containers remain
```

> **Keep in sync:** `startPostgres()` in `packages/testing/src/postgres.ts`
> duplicates the extension and privilege SQL from
> `infra/postgres/init/02-extensions.sh` and `03-privileges.sh`. If either dev
> script changes, update the helper too (deliberately not shared, because
> changing the dev init scripts would require `pnpm infra:reset`). The helper
> also resolves `packages/db/migrations` locally rather than depending on
> `@learnloop/db`, to avoid a Turbo cycle. It throws
> `migrations folder not found at <path>` if that folder is missing.
>
> **Dependency direction is one-way:** `@learnloop/db` dev-depends on
> `@learnloop/testing`; the reverse is forbidden (Turbo cycle).

CI (`.github/workflows/ci.yml`) runs `format:check`, `lint`, `typecheck`,
`test`, `build`, and `test:integration` in two parallel jobs. Run them locally
before pushing.

---

## 9. Conventions and decisions (do not regress)

1. **ESM + NodeNext.** `apps/server` is `"type": "module"`; relative imports in
   source must end in `.js`.
2. **No tsx/esbuild for the server.** They don't emit decorator metadata and
   Nest DI breaks. Use `tsc` or `nest start` (tsc-based) only.
3. **Legacy decorators + metadata** are enabled in
   `packages/config/tsconfig.node.json`.
4. **No `@nestjs/config`.** Env is validated with plain Zod and passed to
   modules through `forRoot(env)`.
5. **Fail fast on env** before Nest is created.
6. **Pino everywhere.** Development uses `pino-pretty`; production emits JSON.
   Keep authorization/cookie redaction and the `correlationId` log field.
7. **Correlation ID is shared** between pino (`req.id`) and CLS
   (`correlationId` key). `resolveCorrelationId` sets `req.id` and the response
   header; CLS mirrors it.
8. **Health response contract lives in `@learnloop/shared`.** Update the schema
   and rebuild shared when the contract changes.
9. **The scheduler needs a keep-alive** until it has real long-running work.
   The worker is kept alive by its BullMQ workers; a worker build without any
   processor would need the keep-alive back.
10. **Never commit `.env`.** Only `.env.example` is tracked.
11. `@learnloop/shared` must be built before server typecheck/test in a fresh
    checkout. `pnpm build` (Turbo) or the server `build` script handles this.
12. **Postgres has exactly two application roles.** The runtime uses
    `learnloop_app` (no DDL, `NOBYPASSRLS`); migrations use `learnloop_owner`.
    Never point the app at `learnloop_owner` and never grant DDL to the app role.
13. **New tables must be created by `learnloop_owner`** — the default-privilege
    grants in `03-privileges.sh` are scoped `FOR ROLE learnloop_owner`. Objects
    created by `postgres`/superuser get no grants.
14. **Init scripts only run on an empty data volume.** After editing anything in
    `infra/postgres/init/`, run `pnpm infra:reset` then `pnpm infra:up`.
15. **Shell scripts are LF.** `.gitattributes` enforces `*.sh text eol=lf`;
    CRLF breaks the container entrypoint (`bad interpreter`).
16. **Two connection strings.** The server uses `DATABASE_URL` (app role,
    `learnloop_app`); migrations and drizzle-kit use `DATABASE_MIGRATION_URL`
    (owner role, `learnloop_owner`). Never run migrations as the app role and
    never point the server at the owner role.
17. **Never edit a committed migration.** Add a new one instead. drizzle tracks
    applied migrations in `drizzle.__drizzle_migrations`.
18. **Queue names come from `QUEUE_NAMES`** in `@learnloop/shared`; never
    hardcode a queue name string.
19. **Deterministic job IDs for idempotency:** producers derive the BullMQ
    `jobId` from the entity id (e.g. `invite-<id>`, `otp-<challengeId>`);
    duplicate ids are ignored.
20. **Validate job data with Zod in the processor** (`EmailInviteJobSchema` /
    `SmsOtpJobSchema` in `NotifyProcessor`).
21. **Workers never hold sockets;** the API process never registers
    `@Processor` classes.
22. **Worker connections use `maxRetriesPerRequest: null`** (BullMQ requirement
    for blocking commands). Producer (API) connections keep the ioredis default.
23. **Do not reuse the general `RedisService` client for BullMQ workers** —
    BullMQ owns its connections.
24. **Bull Board is dev-only** (`NODE_ENV !== "production"`) and gated by
    `PlatformAdminMiddleware` (Bearer token of a platform admin). Formerly: replaced by real
    auth/ABAC in Module 1.
25. **Web validates every API response with a shared Zod schema** from
    `@learnloop/shared` (`HealthResponseSchema`). No unvalidated API data in
    components.
26. **Ports:** web dev server 5173, API 3000. Web uses `VITE_API_URL`.
27. **Two test tiers:** unit tests are `*.test.ts` and must pass without
    Docker; integration tests are `*.int.test.ts` and use the helpers in
    `@learnloop/testing`. Never put a container-backed test in a unit file.
28. **Integration containers start in Vitest `globalSetup`,** not per file;
    never disable the Testcontainers Ryuk reaper.
29. **Keep privilege/extension SQL in sync** between
    `infra/postgres/init/02-extensions.sh` + `03-privileges.sh` and
    `packages/testing/src/postgres.ts`.
30. `@learnloop/testing` does **not** depend on `@learnloop/db` (Turbo cycle);
    it resolves `packages/db/migrations` via a local path constant.
31. `packages/shared` contains only Zod schemas, types and constants — no
    Node-only or browser-only code. Single source of truth: derive types from
    Zod with `z.infer`, derive Zod enums from const arrays.
32. **Every tenant table** has `institution_id NOT NULL` + FK, an index that
    starts with `institution_id`, a policy declared in the Drizzle schema
    (`tenantIsolationPolicy` in `packages/db/src/schema/rls.ts`), and
    `FORCE ROW LEVEL SECURITY` added in a custom migration. The catalog-scan
    test in `rls.int.test.ts` fails otherwise. Only `roles` /
    `role_permissions` may have NULL (seeded system rows).
33. **Tenant data is reached only through `withTenant` (or `TenantDb` in the
    server).** Context is set with `set_config(..., true)` per transaction,
    never at session level. No `SECURITY DEFINER`, never `BYPASSRLS`.
34. **RBAC only in Module 1.** Permissions = union of keys from the user's
    active memberships in the active institution. `ROLE_PERMISSIONS` in
    `@learnloop/shared` mirrors spec 2.3; conditional cells are granted with a
    `cond:` comment and not evaluated (ABAC / FR-1.8 is out of scope). Changing
    the mapping needs a NEW seed migration; `rls.int.test.ts` detects drift.
35. Global tables (`users`, `permissions`, later tokens/OTP) have no RLS.
    `learnloop_app` has SELECT only on `permissions`.
36. **Own-membership policies apply only without a tenant.** Inside
    `withTenant`, a user never sees their memberships, institutions or
    roles of another institution (ADR 0013). Queries that join
    `memberships` still filter `institution_id` explicitly.
37. **Permission routes** use `@RequirePermission(...)` (typed keys); the
    guard needs an active institution and every key. Who may grant which
    role: `canGrantRole` in `modules/iam/role-tiers.ts` (ADR 0012).
38. **Creation POSTs that spec 14.7 names use `@Idempotent()`**; the
    `Idempotency-Key` header is required (ADR 0011).
39. **Secrets sent by email/SMS are minted by the worker** right before
    sending; jobs carry ids only, never tokens or addresses (ADR 0013).
40. **Anything that changes memberships or role permissions** calls
    `PermissionService.invalidate(inst)` inside its transaction and
    `invalidateAfterCommit(inst)` after it (ADR 0014). Never cache
    permissions anywhere else. Changing them with raw SQL outside the API
    leaves caches stale for up to 10 minutes.
41. **New routes need an access policy**; `iam.int.test.ts` walks every
    handler and checks the endpoint x role matrix against
    `ROLE_PERMISSIONS`. Writing roles needs `role:manage` + `member:manage`.
42. Integration tests that are not about signup/invites seed users,
    institutions and memberships with `src/test-support/int-harness.ts`
    (excluded from the build).
43. **Time-dependent logic uses the injectable `Clock`** and passes
    `clock.now()` into SQL instead of `now()` (tests move the clock).
44. **Phone numbers are stored in E.164** (`common/phone/phone.ts`,
    default region BD). Codes and phone numbers never go into logs or
    job payloads; SMS goes through `SmsSender` (ADR 0015).
45. **Every login path ends in `AuthService.completeLogin(user)`**, which
    returns an MFA ticket instead of tokens when the account has 2FA.
    Never call `startSession` directly for an existing account.
46. **Secrets at rest use `SecretBox`** (AES-256-GCM, `ENCRYPTION_KEY`)
    with the owning row's id as context. Anything that grants an
    institution claim checks `MfaPolicyService.blocks` (ADR 0016).

---

## 10. File map (current)

```
apps/server/
  .env.example
  Dockerfile
  package.json, tsconfig.json, tsconfig.build.json
  vitest.config.ts, vitest.int.config.ts, vitest.global-setup.ts
  src/
    main.api.ts / main.worker.ts / main.scheduler.ts
    app.module.ts / worker.module.ts / scheduler.module.ts
    app.e2e.test.ts / queue.int.test.ts
    auth.int.test.ts               # full auth flow vs real Postgres + Redis
    institutions.int.test.ts       # institutions, switching, branches, invites
    iam.int.test.ts                # route marking, role matrix, cache, members, roles
    otp.int.test.ts                # phone OTP signup/login, limits, logs
    two-factor.int.test.ts         # TOTP 2FA, MFA tickets, mandatory 2FA
    google.int.test.ts             # Google login vs a local OpenID issuer
    otp-disabled.int.test.ts       # phone OTP off without SMS_PROVIDER (404)
    test-support/int-harness.ts    # boots the API, seeds data (not built)
    test-support/helpers.ts        # requireEnv, TestClock, flushRateLimits,
                                   # cookieValue (not built)
    common/
      config/env.ts, env.test.ts, config.module.ts
      context/context.module.ts
      cors/cors-options.ts
      database/database.module.ts, database.service.ts
      redis/redis.module.ts, redis.service.ts
      logging/logger.module.ts, correlation-id.ts
      tenancy/tenant-context.ts, tenant-db.service.ts(+test), tenancy.module.ts
      errors/problem.ts, problem-details.filter.ts(+test)   # RFC 9457
      http/configure-app.ts      # Helmet, cookie-parser, CORS (main + tests)
      rate-limit/rate-limit.service.ts, rate-limit.module.ts
      idempotency/idempotency.interceptor.ts(+test)
      crypto/secret-token.ts     # random secrets + SHA-256
      errors/pg-code.ts          # SQLSTATE through Drizzle's cause
      http/cursor.ts             # keyset cursor helpers
      tenancy/require-context.ts
      clock/clock.ts             # injectable time (tests move it)
      crypto/otp-code.ts(+test)  # OTP codes + HMAC
      phone/phone.ts(+test)      # E.164 normalisation
      crypto/totp.ts(+test)      # RFC 6238 TOTP
      crypto/secret-box.ts(+test) # AES-256-GCM for secrets at rest
      crypto/recovery-code.ts    # 2FA recovery codes
    modules/
      health/health.module.ts, health.controller.ts, health.service.ts
      iam/iam.module.ts, permission.service.ts, role-tiers.ts(+test),
        members.{controller,service}.ts, roles.{controller,service}.ts
      institutions/institutions.{module,controller,service}.ts,
        branches.{controller,service}.ts
      invites/invites.{module,controller,service}.ts, notify-queue.ts
      notify/notify.processor(.module).ts, invite-delivery.service.ts,
        mailer.service.ts, otp-delivery.service.ts,
        sms.service.ts(+test)      # worker only
      auth/auth.module.ts, auth.controller.ts, auth.service.ts, auth.guard.ts,
        access-policy.ts, csrf.guard.ts, password.service.ts, token.service.ts,
        otp.service.ts, two-factor.service.ts, mfa-policy.service.ts,
        google-auth.{controller,service}.ts, refresh-cookie.ts,
        refresh-token.service.ts, users.service.ts, platform-admin.middleware.ts,
        token.service.test.ts, guards.test.ts

apps/web/
  .env.example
  package.json, tsconfig.json, vite.config.ts, vitest.config.ts, eslint.config.js
  src/
    router.tsx, routeTree.gen.ts (generated), styles.css, vite-env.d.ts
    env.ts, env.test.ts
    lib/api.ts, api.test.ts
    routes/__root.tsx, index.tsx

packages/config/
  tsconfig.base.json
  tsconfig.node.json

packages/db/
  package.json, tsconfig.json, tsconfig.build.json, drizzle.config.ts, .env.example
  vitest.config.ts, vitest.int.config.ts, vitest.global-setup.ts
  src/
    schema/index.ts, users.ts, tenancy.ts, auth.ts, invites.ts
    schema/rls.ts        # policy helpers (tenantIsolationPolicy, ...)
    client.ts, index.ts
    tenant.ts, tenant.test.ts   # withTenant / withUser / withLookup
    database.int.test.ts
    rls.int.test.ts      # isolation, fail-closed, seed drift, catalog scan
    scripts/check.ts
  migrations/
    0000_plain_talkback.sql
    0001_extensions.sql
    0002_tenancy.sql             # generated: tables, ENABLE RLS, policies
    0003_rls_force_seed.sql      # custom: seed, FORCE RLS, REVOKE on permissions
    0004_refresh_tokens.sql
    0005_invites.sql             # generated: invites, lookup + scoped self policies
    0006_invites_force_rls.sql   # custom: FORCE RLS on invites
    0007_otp_challenges.sql      # generated: otp_challenges (global)
    0008_two_factor_google.sql   # generated: 2FA/Google columns, recovery codes
    meta/_journal.json, meta/000N_snapshot.json

packages/testing/
  package.json, tsconfig.json, tsconfig.build.json
  src/
    index.ts
    credentials.ts            # test-only passwords
    paths.ts                  # local path to packages/db/migrations
    postgres.ts               # startPostgres() + duplicated privilege SQL
    redis.ts                  # startRedis()
    environment.ts            # startIntegrationEnvironment() (no Vitest imports)

packages/shared/
  package.json, tsconfig.json, tsconfig.build.json
  src/
    index.ts
    health/index.ts, health.test.ts
    queues/index.ts
    errors/index.ts, errors.test.ts
    permissions/index.ts, permissions.test.ts
    pagination/index.ts, pagination.test.ts
    auth/index.ts, auth.test.ts, otp.test.ts, two-factor.test.ts
    institutions/index.ts, institutions.test.ts
    iam/index.ts, iam.test.ts

docs/
  adr/
    README.md                 # index, template, supersede rule
    0001-modular-monolith-three-entrypoints.md
    0002-monorepo-tooling.md
    0003-two-database-roles.md
    0004-bullmq-queue-conventions.md
    0005-web-framework-and-api-access.md
    0006-shared-contracts-package.md
    0007-testing-strategy.md
    0008-ci-pipeline.md
    0009-tenancy-and-rls.md
    0010-token-strategy-and-csrf.md
    0011-idempotency-keys.md
    0012-rbac-model-and-role-tiers.md
    0013-invites-and-notify-worker.md
    0014-permission-caching.md
    0015-phone-otp-login.md
    0016-two-factor-and-google-login.md
    0017-phone-otp-off-without-sms-provider.md

infra/
  .env                        # gitignored local dev credentials
  .env.example                # tracked template (dev-only passwords)
  README.md                   # infra guide: up/down/reset, roles, troubleshooting
  docker-compose.yml          # postgres + redis + mailpit (project name: learnloop)
  postgres/init/
    01-roles.sh               # learnloop_owner, learnloop_app, both databases
    02-extensions.sh          # vector, pg_trgm, pgcrypto in both databases
    03-privileges.sh          # schema ownership, CONNECT/USAGE, default privileges

tests/
  e2e/.gitkeep                # reserved; no suites yet
  load/.gitkeep
  chaos/.gitkeep

.github/
  workflows/ci.yml            # verify + integration jobs (parallel)
  dependabot.yml              # weekly npm (grouped) + github-actions updates
.dockerignore
.gitattributes                # text=auto eol=lf, plus *.sh text eol=lf
.prettierignore               # generated files, lockfile, build output
AGENTS.md                     # this file
README.md                     # prerequisites, quick start, ports, scripts, structure
```

---

## 11. Suggested next steps

Module 1 (auth, multi-tenancy, RBAC) is being built one sub-step at a time,
each verified and approved before the next. Approved plan summary:

1. ~~**1.1 Tenancy schema + RLS**~~ — done 2026-12-05.
2. ~~**1.2 Auth core**~~ — done 2026-12-05: email signup/login, Argon2id, 15-min HS256 JWT access
   token (active institution claim), rotating hashed refresh token in an
   httpOnly cookie with family reuse detection (10 s grace for concurrent
   refresh), CSRF header + Origin check, Helmet, RFC 9457 filter, global
   deny-by-default guard, Redis rate limits. ADR 0010.
3. ~~**1.3 Institutions, switching, branches, email invites**~~ — done
   2026-12-05 (notify queue, worker gets DatabaseModule, idempotency keys,
   role tiers). ADRs 0011-0013.
4. ~~**1.4 RBAC**~~ — done 2026-12-05: permission cache + invalidation,
   members and custom roles endpoints, role tiers on membership changes,
   route-marking test, endpoint x role matrix. ADR 0014.
5. ~~**1.5** phone OTP login~~ — done 2026-12-05 (ADR 0015). ~~**1.6** TOTP
   2FA + Google OIDC~~ — done 2026-12-05 (ADR 0016), **1.7** guardian
   links + minors' consent + pseudonymize, **1.8** CSV/XLSX bulk onboarding,
   **1.9** super-admin impersonation.

Out of Module 1: ABAC (FR-1.8/1.9), academic tables, `audit_logs`, web UI,
storage. `TODO(openapi)`: spec 14.7 OpenAPI via @nestjs/swagger is deferred
until the Module 1 endpoints are stable.

Later: scheduler jobs (then delete the scheduler keep-alive interval),
optional app services in `infra/docker-compose.yml`. Keep this document and
`docs/adr/` updated; new decisions get a new ADR.

---

## 12. Session log

### 2026-11-21 — NestJS backend scaffold, shared health schema, Docker image

**Created**

- Server package, tsconfigs, three entry points, health module.
- Zod env schema/loader with fail-fast behaviour + `.env.example`.
- Typed global `ConfigService` module.
- pino logger module with dev-pretty/prod-JSON, correlation ID, redaction.
- Global CLS context storing `correlationId`.
- Shared `HealthResponseSchema` in `@learnloop/shared` and its build config.
- `tsconfig.node.json` in `@learnloop/config` (decorators + metadata).
- Vitest config using SWC; env unit tests; API e2e test.
- `apps/server/Dockerfile` and root `.dockerignore`.
- This handoff document.

**Decisions**

- Nest 12, nestjs-pino 5 (pino 10, pino-http 11), nestjs-cls 7, Zod 3.
- Server runtime compiled with `tsc`/Nest CLI, never tsx/esbuild.
- Tests use SWC for decorator metadata.
- `build` script builds `@learnloop/shared` first.
- Worker/scheduler use a 60-second interval as a temporary event-loop keep-alive.
- `.env` loaded with Node's built-in `process.loadEnvFile()` (no dotenv).
- Docker uses `pnpm deploy --prod` for a pruned production artifact.
- `infra/docker-compose.yml` intentionally left as Postgres/Redis only.

**Verified**

- `pnpm install` — up to date.
- `pnpm --filter @learnloop/server build` — passes.
- `pnpm --filter @learnloop/server typecheck` — passes.
- `pnpm --filter @learnloop/server lint` — passes.
- `pnpm --filter @learnloop/server test` — 2 files, 3 tests pass.
- `dev:api` starts; `/health/live` → 200 with `x-request-id`;
  `/health/ready` → 200 with `not_configured` checks.
- Incoming `x-request-id` is reused; generated UUIDs otherwise.
- Authorization and cookie values are `[REDACTED]` in logs.
- Missing `DATABASE_URL` prints the variable and exits `1` before Nest starts.
- `dev:worker` / `dev:scheduler` log their started message and stay running.
- Root `pnpm dev` starts all three via Turbo; API responds.
- Docker build succeeds (`learnloop-server:local`, ~276 MB).
- Container API returns 200; worker and scheduler containers log started and
  stop cleanly on `docker stop` (SIGTERM).
- Container without `DATABASE_URL` exits `1` with the expected message.

**Known limitations / notes**

- Signal handling is wired through `app.enableShutdownHooks()`; real Ctrl+C
  behaviour could not be automated in the Windows shell used for verification
  (process termination there used `taskkill`). Linux containers stop cleanly on
  `docker stop`.
- Local machine runs Node 24.11; the Docker image uses `node:22-alpine`.
- Nest CLI 12's schematics packages print engine warnings on Node 24.11; they
  do not affect build/watch/runtime.
- `pnpm-workspace.yaml` includes an auto-added `minimumReleaseAgeExclude` list
  for the Nest 12 packages and an `allowBuilds` entry for `@swc/core`.

### 2026-11-21 — Local dev infrastructure: Compose stack + two-role Postgres

**Created**

- `infra/docker-compose.yml` (rewritten): project `learnloop`, network
  `learnloop-net`, volumes `learnloop_pgdata` / `learnloop_redisdata`, three
  services — `pgvector/pgvector:pg16`, `redis:7-alpine` (AOF), `axllent/mailpit`.
  All ports bound to `127.0.0.1`; every service has a healthcheck and
  `restart: unless-stopped`.
- `infra/.env.example` (dev-only credentials) and a local (gitignored)
  `infra/.env`.
- `infra/postgres/init/01-roles.sh` — `learnloop_owner` + `learnloop_app` +
  `learnloop` / `learnloop_test` databases, passwords from env via psql
  variables and `format(%L)`.
- `infra/postgres/init/02-extensions.sh` — `vector`, `pg_trgm`, `pgcrypto` in
  both databases.
- `infra/postgres/init/03-privileges.sh` — `public` owned by `learnloop_owner`,
  `REVOKE CREATE` from `PUBLIC`, `REVOKE ALL ON DATABASE` from `PUBLIC`,
  `CONNECT`/`USAGE` for `learnloop_app`, and `ALTER DEFAULT PRIVILEGES` for
  tables and sequences.
- `infra/README.md` — start/stop/reset, `psql` access for both roles, endpoints,
  why two roles, why init scripts run once, troubleshooting.

**Changed**

- `.gitattributes`: added `*.sh text eol=lf` next to the existing
  `* text=auto eol=lf`.
- `package.json` (root): `infra:up`, `infra:down`, `infra:reset`, `infra:logs`,
  `infra:ps`.
- `apps/server/.env.example`: `DATABASE_URL` now uses `learnloop_app`; commented
  `DATABASE_MIGRATION_URL` for `learnloop_owner` (not in the Zod schema yet);
  `REDIS_URL` unchanged (`redis://localhost:6379`).

**Decisions**

- Postgres stays on 16 (`pgvector/pgvector:pg16`) as required; the previous
  `postgres:17-alpine` definition was replaced.
- Mailpit healthcheck uses the image's BusyBox `wget --spider /livez` (verified
  `wget` exists in `axllent/mailpit`); Redis uses `redis-cli ping`.
- Init scripts are idempotent-ish (`WHERE NOT EXISTS` + `\gexec`) but are only
  executed on an empty volume anyway.
- `ALTER SCHEMA public OWNER TO learnloop_owner` plus explicit
  `REVOKE CREATE ON SCHEMA public FROM PUBLIC` (PG 15+ default is not enough on
  its own, and migrations need the owner to hold CREATE).
- App role gets no DDL: verified both `permission denied for schema public` and
  `must be owner of table t`.
- App `.env` (user's gitignored file) was left untouched; it still has the old
  `learnloop:learnloop` URL until the DB-client step. Nothing reads it yet.

**Verified**

- `pnpm infra:up` → all three services `healthy`; `pnpm infra:ps` shows them.
- `SELECT current_user, rolsuper, rolbypassrls` as `learnloop_app` → `f` / `f`.
- `\dx` in `learnloop` **and** `learnloop_test` → `vector 0.8.7`, `pg_trgm 1.6`,
  `pgcrypto 1.3` (+ `plpgsql`).
- `CREATE TABLE x(id int)` as `learnloop_app` → `permission denied for schema public`.
- Owner `CREATE TABLE t`; app `INSERT` + `SELECT` worked (default privileges);
  app `DROP TABLE t` → `must be owner of table t`; owner dropped it.
- SCRAM password auth over TCP worked for both roles
  (`postgresql://learnloop_app:...@127.0.0.1:5432/learnloop`,
  `postgresql://learnloop_owner:...@127.0.0.1:5432/learnloop_test`).
- `redis-cli ping` → `PONG`; `redis-cli config get appendonly` → `yes`.
- `curl.exe -I http://localhost:8025` → `200`.
- `pnpm infra:reset` (volumes + network removed) then `pnpm infra:up` re-ran all
  three init scripts cleanly and all services became healthy again.
- Confirmed host listeners are `127.0.0.1` only on 1025/5432/6379/8025.
- Init scripts are LF-only (0 CRLF bytes) before first container start.

**Notes**

- `docker compose --env-file infra/.env` is required; without it the compose
  file falls back to its `${VAR:-default}` defaults.
- Changing a password in `infra/.env` after the volume exists has no effect
  (init scripts already ran) → `pnpm infra:reset`.
- Postgres version confirmed `16.16`.

### 2026-11-21 — Drizzle ORM, database package, real /health/ready

**Created**

- `packages/db`: package, tsconfigs, schema (`institutions` placeholder), client
  (`createDb`), index, drizzle config, `.env.example`, migrations (`0000` +
  custom `0001_extensions`), `db:check` script.
- `apps/server/src/common/database/database.module.ts` + `database.service.ts`.
- `docs/adr/0003-two-database-roles.md`.

**Changed**

- `packages/shared/src/schemas/health.ts`: `HealthCheckStateSchema` now
  `["up","down","not_configured"]`; `HealthStatusSchema` gained `"unavailable"`.
- `apps/server`: `@learnloop/db` dependency, `@nestjs/testing` devDep,
  `DatabaseModule` in `AppModule`, `HealthService`/`HealthController` now run a
  real `SELECT 1` with a 2s timeout and return 503 on failure.
- `apps/server/src/app.e2e.test.ts`: rewritten with `Test.createTestingModule`
  and a fake `DatabaseService` (up + down cases).
- Root `package.json`: `db:migrate`, `db:generate`, `typecheck`.
- `turbo.json`: `typecheck` task.
- `AGENTS.md`: scripts, conventions, file map, this entry.

**Decisions**

- `pool.on("error", ...)` in `createDb` to prevent unhandled 'error' events
  from crashing the process when Postgres restarts.
- Health check uses `pool.query("SELECT 1")` (not drizzle's `db.execute`) to
  avoid importing `drizzle-orm` into the server.
- `vector` is untrusted, so the custom migration wraps `CREATE EXTENSION vector`
  in a `DO $$ ... EXCEPTION WHEN insufficient_privilege` block (no-op + NOTICE
  where the role lacks privilege). `pg_trgm` and `pgcrypto` are trusted and
  create normally. Documented in the ADR.
- drizzle-kit internally uses tsx to load `schema.ts` (dev-tooling only).
- `packages/db/.env` holds both `DATABASE_URL` and `DATABASE_MIGRATION_URL`.

**Verified**

- `pnpm build`, `pnpm typecheck`, `pnpm lint` pass.
- `pnpm db:migrate`: creates `institutions` + `drizzle.__drizzle_migrations`;
  second run is a no-op.
- `pnpm --filter @learnloop/db db:check`: all 7 PASS.
- App role: INSERT/SELECT on `institutions` work; DROP fails with
  "must be owner of table institutions".
- `/health/ready`: 200 (database up) → 503 within ~90ms on `docker stop
learnloop-postgres` → `/health/live` stays 200 → 200 again after restart
  without restarting the API.
- `pnpm test`: 2 files / 6 tests pass.

### 2026-11-21 — Local `apps/server/.env` aligned with the two-role stack

**Changed**

- `apps/server/.env` (local, gitignored, user-owned): `DATABASE_URL` now uses
  `learnloop_app` (`postgresql://learnloop_app:learnloop_app_dev@localhost:5432/learnloop`),
  and a commented `DATABASE_MIGRATION_URL` for `learnloop_owner` was added.
  `REDIS_URL` unchanged.

**Verified**

- Password parsed from `apps/server/.env` equals `LEARNLOOP_APP_PASSWORD` in
  `infra/.env`; the commented migration URL equals `LEARNLOOP_OWNER_PASSWORD`.
- TCP (SCRAM) auth with those exact credentials works:
  `current_user = learnloop_app`, `current_database = learnloop`.
- `node dist/main.api.js` with cwd `apps/server` (so `process.loadEnvFile()`
  picks up the real `.env`) starts cleanly; `/health/live` and `/health/ready`
  return 200.
- `git check-ignore` still reports `apps/server/.env` as ignored.
- Stopped a stale `node dist/main.api.js` process from the earlier temp-deploy
  test that was still listening on `:3100`.

**Note**

- The env schema only validates `DATABASE_URL` as a URL, so a wrong role or
  password still boots. Failures will surface when the DB client lands; the
  `infra/.env` values are the source of truth for local credentials.

### 2026-11-21 — Integration testing foundation with Testcontainers

**Created**

- `packages/testing` (`@learnloop/testing`): ESM/NodeNext package with
  `startPostgres()`, `startRedis()`, `startIntegrationEnvironment()`, test-only
  credentials and a local migrations-path constant.
- `packages/db/src/database.int.test.ts`: migrations, extensions, two-role
  privileges, DML/DDL checks, pgvector and pg_trgm smoke tests.
- `apps/server/src/queue.int.test.ts`: BullMQ job-id idempotency and retry /
  backoff against a throwaway Redis (Nest not booted).
- Per-package `vitest.int.config.ts` and `vitest.global-setup.ts`;
  `packages/db/vitest.config.ts`.
- `docs/adr/0007-testing-strategy.md` (and restored the missing `0006`).

**Changed**

- Root `package.json` / `turbo.json`: `test:integration` task, uncached.
- `packages/db`, `apps/server`: `test:integration` script and `@learnloop/testing`
  devDep; unit Vitest configs now exclude `*.int.test.ts`.
- `packages/shared/src/queues/index.ts`: added a test-only queue name so the
  integration test never hardcodes a queue string.
- `pnpm-workspace.yaml`: `allowBuilds` for `cpu-features`, `protobufjs`, `ssh2`
  (transitive from Testcontainers).
- `AGENTS.md`: test tiers, SQL-sync rule, conventions, file map, this entry.

**Decisions**

- Turbo cycle (`@learnloop/db` <-> `@learnloop/testing`) broken by dropping the
  `@learnloop/db` dependency from the testing package; the migrations folder is
  resolved by a local path constant instead.
- Extension/privilege SQL duplicated from `infra/postgres/init/02-extensions.sh`
  and `03-privileges.sh`; the dev infra is untouched. Both copies must stay in
  sync.
- Global setup (not per-file setup) so containers start once per run; URLs are
  passed to workers via `process.env`. Ryuk reaper stays enabled.
- Integration tests require Docker; unit tests are Docker-free.

**Verified**

- `pnpm install && pnpm build` → 5 tasks successful.
- `pnpm typecheck`, `pnpm lint` → 5 tasks successful each.
- `pnpm test` (unit only, Docker untouched) → shared 12, web 8, server 16
  tests pass; db reports "No test files found, exiting with code 0".
- `pnpm test:integration` → db 6 tests (10.75 s) + server 2 tests (5.29 s),
  total 13.68 s; `docker ps -a` afterwards shows only the three dev infra
  containers, no test containers (the Ryuk reaper exits on its own within
  ~30 s — it must not be disabled).
- Deliberate break check: changing `NOSUPERUSER` to `SUPERUSER` in
  `packages/testing/src/postgres.ts` made 2 db integration tests fail
  (`rolsuper: true`, `CREATE TABLE` resolved instead of rejecting). Reverted
  and re-ran: 6/6 pass again.
- Testcontainers package names confirmed from the registry: `testcontainers`,
  `@testcontainers/postgresql`, `@testcontainers/redis` (all v12.2.2).
- `pnpm-workspace.yaml` needed `allowBuilds` entries for `cpu-features`,
  `protobufjs` and `ssh2` (transitive from Testcontainers).

### 2026-12-01 — Validate the local migrations path

**Changed**

- `packages/testing/src/paths.ts`: kept the `import.meta.url`-relative path
  (works from `src/`, `dist/`, and any working directory) and added an
  existence/directory check that throws
  `migrations folder not found at <path>`. Expanded the comment about the
  forbidden `@learnloop/testing -> @learnloop/db` dependency (Turbo cycle).
- `AGENTS.md`: explicit one-way dependency-direction note in the Testing
  section and this entry.

**Decisions**

- Fail fast at module load so both Vitest (`src/`) and the built package
  (`dist/`) report a missing migrations folder immediately.
- No dependency, lockfile, or migrations-folder changes; `@learnloop/db`
  remains a dev-dependent of `@learnloop/testing` only in the reverse direction.

**Verified**

- `pnpm build`, `pnpm typecheck`, `pnpm lint` → 5 tasks successful each;
  `pnpm test` → 7 tasks successful (no containers started).
- Built `dist/index.js` imported from `C:\` (different working directory)
  resolved `MIGRATIONS_FOLDER` to `D:\Webtech\LearnLoop\packages\db\migrations\`.
- Guard check: temporarily renaming `packages/db/migrations` produced
  `migrations folder not found at D:\Webtech\LearnLoop\packages\db\migrations\`;
  the folder was restored and is unchanged.
- `pnpm test:integration` → db 6 passed (9.74 s) + server 2 passed (6.61 s),
  total 11.374 s; after the run `docker ps -a` shows only the three dev infra
  containers (Ryuk exits on its own).
- Deliberate break check repeated: `NOSUPERUSER` → `SUPERUSER` made 2 db tests
  fail (`rolsuper: true`, `CREATE TABLE` resolved); reverted, rebuilt, 6/6 pass.

### 2026-12-01 — CI pipeline (GitHub Actions) + repo-wide Prettier formatting

**Created**

- `.github/workflows/ci.yml` — `verify` (15 min) and `integration` (20 min)
  jobs running in parallel (`verify` has no `needs:`), read-only token
  permissions, concurrency cancel-in-progress, Node 22, pnpm resolved from the
  root `packageManager` field, `.turbo` cache keyed by lockfile hash + SHA,
  actions pinned to current majors (`checkout@v7`, `setup-node@v7`,
  `pnpm/action-setup@v6`, `cache@v6`).
- `.github/dependabot.yml` — weekly npm (root, one grouped PR for minor+patch)
  and github-actions updates, `open-pull-requests-limit: 5`.
- `.prettierignore` — lockfile, `apps/web/src/routeTree.gen.ts`, Drizzle
  snapshots, build output, agent tooling.
- `docs/adr/0008-ci-pipeline.md`.

**Changed**

- Root `package.json`: added `format` (`prettier --write .`) and
  `format:check` (`prettier --check .`); neither existed before.
- `turbo.json`: `typecheck` now has `dependsOn: ["^build"]`. On a clean
  checkout (no `dist/`) `tsc` could not resolve `@learnloop/shared` /
  `@learnloop/testing` types, so `pnpm typecheck` failed unless `pnpm build`
  ran first. This was a real fresh-clone bug, not just a CI ordering issue.
- Repo-wide `prettier --write .` (formatting only, no behavior change; 30
  files reformatted).
- `README.md`: CI badge for `Hasin-Ishrak/Learn-Loop` and a "Running the checks
  locally" section.
- `AGENTS.md`: scripts table, CI notes, file map, this entry.

**Decisions**

- Format the repo once instead of narrowing `format:check`; generated files and
  the lockfile are excluded so CI never rewrites them.
- No service containers and Ryuk stays enabled: Testcontainers manages its own
  lifecycle on GitHub's Docker-enabled Ubuntu runner.
- Integration pre-pulls `pgvector/pgvector:pg16` and `redis:7-alpine` for
  predictable timing.
- No workflow env vars are needed: `apps/web` defaults `VITE_API_URL` and the
  server only reads env at runtime, not at build time.

**Verified**

- `actionlint` (Docker `rhysd/actionlint:latest`) → exit 0, no findings;
  `npx --yes yaml-lint` on both YAML files → "YAML Lint successful."
- Simulated CI clean state: deleted every `dist/` and `.turbo/`, temporarily
  moved `apps/server/.env` and `packages/db/.env` away (`apps/web/.env` does
  not exist) → `format:check`, `lint`, `typecheck` (8 tasks), `test` (shared 12,
  web 8, server 16), `build`, `test:integration` (db 6, server 2) all exit 0;
  `.env` files restored afterwards.
- `pnpm install --frozen-lockfile` → exit 0 (lockfile in sync; ssh2's optional
  native build fails on Windows but is non-fatal).
- `docker ps -a` after the runs shows only the three dev infra containers.

**Not verified locally**

- The actual GitHub Actions run (needs a push): both jobs, the `.turbo` cache
  hit on the second run, and Docker/Testcontainers availability on the hosted
  runner.

### 2026-12-02 — Phase 0 documentation: README rewrite, ADRs 0001-0002, ADR index

**Created**

- `docs/adr/0001-modular-monolith-three-entrypoints.md` — why one NestJS
  codebase ships three entry points, and the rules that keep them separated.
- `docs/adr/0002-monorepo-tooling.md` — pnpm workspaces + Turborepo, `^build`
  ordering, `tsc`-only server compilation, one-way dependency rules.
- `docs/adr/README.md` — index table (number, title, status, date), ADR template,
  and the "never edit an accepted decision; supersede it" rule.

**Changed**

- `README.md` rewritten: one-paragraph description, tech-stack table (current vs
  planned), prerequisites with check commands, a literal 5-command quick start
  covering all four `.env` files, ports/URLs table, root scripts table,
  repository structure, troubleshooting, and links to ADRs/AGENTS/infra docs.
- ADRs `0003`-`0008`: added the `Status` / `Date` metadata block (0003-0007
  dated 2026-11-21, 0008 dated 2026-12-01, from their original commits).
- Removed `docs/adr/.gitkeep` (folder now has real content).
- `AGENTS.md`: refreshed workspace table, Done / Not done, server tree, entry
  point behaviour, health contract, quick start, env table, scripts, file map and
  next steps (Module 1a-1d).

**Decisions**

- ADRs 0001/0002 are retrospective: they document Phase 0 choices and are dated
  when written (2026-12-02), not backdated.
- Fresh-clone verification requires the docs to exist in a commit, because
  `git clone` only sees commits. The docs were committed first, then cloned.
- Verification stayed non-destructive: no `pnpm infra:reset`. Fresh-database
  proof for migrations/extensions comes from the Testcontainers suite, which
  starts an empty Postgres container.

**Verified**

- Fresh clone of `fc0745c` into `%TEMP%\learnloop-fresh`, following only the
  README quick start:
  - `pnpm install` exit 0 in 2m46s. `ssh2`'s optional native build failed
    (`gyp ERR!`), non-fatal; pnpm 12 printed "Agent skills awaiting approval"
    for the two TanStack packages (informational, no effect).
  - Four `.env` files copied; `pnpm infra:up` brought Postgres, Redis and
    Mailpit to healthy; `pnpm db:migrate` reported success.
  - `pnpm dev` served web on 5173 and API on 3000; worker and scheduler logged
    their started messages (~20 s to first API response).
  - `/health/live` → 200 `{"status":"ok"}`; `/health/ready` → 200
    `{"database":"up","redis":"up"}`; web SSR returned 200 with the app shell.
  - `POST /demo/ping` with `jobKey=fresh-clone-001` → 202; worker logged
    "demo job processed" and "demo job completed"; Bull Board's API returned
    that job with `"status":"completed"`, and the completed count went 3 → 4.
  - `docker stop learnloop-postgres` → ready 503 (`database: down`) while live
    stayed 200; restart → ready 200. Same sequence for `learnloop-redis`
    (`redis: down` → 503 → 200).
  - Clone deleted and the dev stack restored to three healthy containers.
- Post-edit checks in the working tree: `format:check`, `lint`, `typecheck`,
  `test` (shared 12, web 8, server 16), `build` and `test:integration`
  (db 6, server 2) all exit 0.
- Boot with `DATABASE_URL`/`REDIS_URL` set to `not-a-url` prints
  "Invalid environment variables" and exits 1 before Nest starts.
- Dev database: `vector 0.8.7`, `pg_trgm 1.6`, `pgcrypto 1.3`; `learnloop_app`
  has `rolsuper=f`, `rolbypassrls=f`; `CREATE TABLE` as the app role fails with
  "permission denied for schema public".
- GitHub Actions: run `46697431661` on `9e51463` is green (verify 56 s,
  integration 72 s, started 1 s apart).

**Notes**

- The temp clone reused the existing `learnloop` Compose project and volumes
  (the compose file pins `name: learnloop`), so `db:migrate` was a no-op there.
  A truly empty local volume still requires `pnpm infra:reset` (destructive) or
  a project/port override, which the current compose file does not support.
- The docs commit was not pushed at the time of writing, so CI has not run on it.
- Windows PowerShell wraps native stderr in `NativeCommandError` for pnpm/docker
  commands; the text is cosmetic and exit codes are unaffected.
- **Pre-existing bug found while verifying the web page (not fixed — docs-only
  change):** `apps/web/src/styles.css` exists but is never imported by any
  module, so Tailwind never compiles it. TanStack Start still injects
  `/@tanstack-start/styles.css?...`, but the response is 0 bytes and the status
  page renders unstyled (data is correct: "All systems operational", API `ok`,
  Database/Redis `up`). A future code change should import the stylesheet from
  `src/routes/__root.tsx` (or add it to the root route's `head.links`).
  _Fixed 2026-12-05, see below._

### 2026-12-05 — Web: link the Tailwind stylesheet from the root route

**Changed**

- `apps/web/src/routes/__root.tsx`: `import appCss from "../styles.css?url"`
  and `{ rel: "stylesheet", href: appCss }` added to the root route's
  `head.links` (the standard TanStack Start pattern). Vite + `@tailwindcss/vite`
  now process `styles.css`, and the SSR HTML links it in `<head>`.

**Verified**

- `pnpm --filter @learnloop/web build` emits
  `dist/client/assets/styles-*.css` (12.4 kB) containing the utilities the
  page uses (e.g. `max-w-3xl`) and the `--color-*` tokens.
- `vite dev`: SSR HTML contains `<link rel="stylesheet" href="/src/styles.css">`;
  in the browser the body has background `rgb(250, 250, 249)` and the Manrope
  font, and the status page renders with its intended layout.
- `format:check` passes; `turbo run lint typecheck test build` → 19/19 tasks.

**Not verified**

- Status page with live API data (no API was running in that worktree); the
  data path is unchanged.

### 2026-12-05 — Module 1.1: tenancy schema + forced RLS

**Created**

- `packages/db/src/schema/` (`users.ts`, `tenancy.ts`, `rls.ts`, `index.ts`)
  replacing `src/schema.ts`: `users` (global), `institutions` (placeholder
  extended with `timezone` default `Asia/Dhaka` and `updated_at`), `branches`,
  `permissions`, `roles`, `role_permissions`, `memberships`; RLS policies
  declared with `pgPolicy`.
- `migrations/0002_tenancy.sql` (drizzle-kit generated) and
  `migrations/0003_rls_force_seed.sql` (custom: seed, FORCE RLS, REVOKE DML on
  `permissions` from `learnloop_app`). The seed SQL was printed from
  `ROLE_PERMISSIONS` by a throwaway script, not typed by hand.
- `packages/db/src/tenant.ts`: `withTenant`, `withUser`, `withLookup`
  (`set_config(..., true)` per transaction, UUID validation) + unit tests.
- `packages/db/src/rls.int.test.ts` (21 tests).
- `apps/server/src/common/tenancy/`: `TenantContext` (CLS key `tenant`),
  `TenantDb`, global `TenancyModule` + unit tests.
- `docs/adr/0009-tenancy-and-rls.md`.

**Changed**

- `@learnloop/shared` permissions: added `institution:manage`,
  `member:manage`, `role:manage` (not in spec matrix; approved 2026-12-05),
  `RoleKeySchema`, `SYSTEM_ROLE_NAMES`, `ROLE_PERMISSIONS`. A test checks the
  mapping against the spec matrix cell by cell.
- `packages/db`: `drizzle.config.ts` points at `src/schema/index.ts`;
  `@learnloop/shared` added as a devDependency (seed drift test).
- `packages/db/src/database.int.test.ts`: expects 4 migrations; the app-role
  DML check now uses the global `users` table (`institutions` is RLS-protected).
- `apps/server/src/app.module.ts`: imports `TenancyModule`.

**Decisions**

- Policies live in the Drizzle schema (user request); FORCE, seed and REVOKE
  are in one custom migration because drizzle-kit cannot express them.
- Fail closed via `nullif(current_setting(..., true), '')::uuid`.
- `institutions` SELECT also allows memberships of `app.user_id`;
  `memberships` SELECT also allows `user_id = app.user_id`.
- Composite FKs keep `role_permissions` and `memberships.branch_id` in the
  same tenant as their role/branch; a plain FK still checks that `role_id`
  exists for system rows (MATCH SIMPLE skips composites containing NULL).
- Spec matrix copied literally, including Owner "–" on `submission:grade` and
  `attendance:mark` (awaiting user confirmation).

**Verified**

- `pnpm format:check` clean; `turbo run lint typecheck test build` → 19/19.
- `pnpm test:integration`: db 27/27 (database 6, rls 21), server 2/2.
- Deliberate break: removing `FORCE` on `branches` from 0003 made 2 tests fail
  ("FORCE applies to the table owner too": expected 2 to be 0; catalog scan:
  "branches: RLS forced: expected false to be true"). Restored; 27/27 again.

**Not verified**

- `pnpm db:migrate` against the local dev database (this worktree has no
  `packages/db/.env`). Run it after pulling this change.
- CI on GitHub (nothing pushed).

### 2026-12-05 — Module 1.2: auth core (email, JWT, rotating refresh, CSRF)

**Created**

- `apps/server/src/modules/auth/`: `AuthController` (`POST /auth/signup`,
  `/login`, `/refresh`, `/logout`, `/logout-all`, `GET /auth/me`),
  `AuthService`, `PasswordService` (Argon2id m=19456 t=2 p=1),
  `TokenService` (HS256 via `jose`, pinned alg/iss/aud), `RefreshTokenService`
  (hashed tokens, conditional-UPDATE rotation, family revocation, 10 s race
  grace), `UsersService`, global `AuthGuard` (deny by default),
  `access-policy.ts` (`@Public`, `@Authenticated`, `@PlatformAdmin`),
  `CsrfGuard`, `PlatformAdminMiddleware` (Bull Board).
- `apps/server/src/common/errors/` (`ProblemException`, `parseOrThrow`,
  `sendProblem`, global `ProblemDetailsFilter`), `common/http/configure-app.ts`
  (Helmet, cookie-parser, CORS; used by `main.api.ts` and tests),
  `common/rate-limit/` (Redis fixed window, hashed keys, fails closed).
- `packages/db/src/schema/auth.ts` + `migrations/0004_refresh_tokens.sql`
  (global `refresh_tokens`; claim column `active_institution_id`).
- `packages/shared/src/auth/` (signup/login/token/me/claims schemas, cookie and
  CSRF header constants) + tests.
- Tests: `token.service.test.ts` (7), `guards.test.ts` (7),
  `problem-details.filter.test.ts` (3), `auth.int.test.ts` (18).
- `docs/adr/0010-token-strategy-and-csrf.md`.

**Changed**

- Env: `JWT_SECRET` (required, 32+), `ACCESS_TOKEN_TTL_SECONDS`,
  `REFRESH_TOKEN_TTL_SECONDS`, `COOKIE_SECURE`; `.env.example` updated.
- `app.module.ts`: `RateLimitModule`, `AuthModule`, global
  `ProblemDetailsFilter`, Bull Board `middleware: PlatformAdminMiddleware`.
- `/health/*` is `@Public`; `/health/ready` sets 503 via passthrough response
  (still returns the HealthResponse contract, not a problem).
- `/demo/*` is `@PlatformAdmin`, validates with `parseOrThrow`.
- CORS allows the `x-csrf` header. Logger redacts body credential/PII paths.
- `@learnloop/db` re-exports `and, eq, gt, isNull, sql` (server does not depend
  on drizzle-orm directly).
- Server deps: `@node-rs/argon2`, `jose`, `helmet`, `cookie-parser`; dev:
  `@types/cookie-parser`, `@types/express`.
- Server integration tests now use SWC and start Postgres + Redis.
- Existing e2e tests use `configureApp`, a test `JWT_SECRET`, and an admin
  token for `/demo`. `database.int.test.ts` expects 5 migrations.

**Decisions**

- `refresh_tokens.active_institution_id` (not `institution_id`) so the RLS
  catalog scan does not treat this global table as tenant data.
- Concurrent-refresh loser keeps the cookie (does not clear what the winner set).
- Rate limiter fails closed (503) when Redis is down.
- Signup with an existing email returns 409 (documented enumeration trade-off).
- `trust proxy` stays off; rate limits key on the socket address.

**Verified**

- `format:check` clean; `turbo run lint typecheck build` green; unit tests:
  shared 19, web 8, db 4, server 42; integration: db 27, server 20 (auth 18,
  queue 2).
- Deliberate break: removing `AND used_at IS NULL` from the rotation UPDATE
  made 2 integration tests fail (replayed token got 200; concurrent refresh
  gave [200, 200]). Restored; all pass again.

**Not verified**

- The local dev API with the user's own `apps/server/.env`: it has no
  `JWT_SECRET` yet, so the API will refuse to start until one is added (copy the
  new lines from `.env.example`). `pnpm db:migrate` still pending on the dev DB.
- Timing equality of login responses (only bodies/status are compared).
- CI on GitHub (nothing pushed).

### 2026-12-05 — Module 1.3: institutions, switching, branches, email invites

**Created**

- `packages/db/src/schema/invites.ts` + `migrations/0005_invites.sql`
  (generated: `invites`, `invites_lookup_select`, `roles_member_select`, own-
  membership policies limited to "no tenant set") and
  `migrations/0006_invites_force_rls.sql` (custom: FORCE RLS on `invites`).
  `lookupByHashPolicy` / `CURRENT_LOOKUP_HASH` in `schema/rls.ts`.
- `@learnloop/shared` `institutions/`: institution, membership, switch,
  branch and invite schemas, `Idempotency-Key` constants; `notify` queue,
  `NOTIFY_JOBS`, `EmailInviteJobSchema` (ids only).
- Server: `modules/iam` (`PermissionService`, `canGrantRole`, global
  `IamModule`), `modules/institutions` (institutions + branches),
  `modules/invites` (create/list/accept, `notify` queue registration),
  `modules/notify` (worker: `NotifyProcessor`, `InviteDeliveryService`,
  `SmtpMailer` via nodemailer), `common/idempotency`, `common/crypto`,
  `common/http/cursor.ts`, `common/errors/pg-code.ts`,
  `common/tenancy/require-context.ts`.
- `@RequirePermission(...)` policy in `access-policy.ts`, enforced by
  `AuthGuard` (active institution + every key, DB read per request).
- `POST /auth/switch-institution` (Bearer + refresh cookie + CSRF): rotates the
  refresh token in the same family with the new institution claim.
- Tests: `institutions.int.test.ts` (24), `role-tiers.test.ts` (4),
  `idempotency.interceptor.test.ts` (2), guard permission tests (5),
  `institutions.test.ts` in shared (3), 6 new `rls.int.test.ts` tests.
- ADRs 0011 (idempotency keys), 0012 (RBAC-only model, added keys, role
  tiers), 0013 (invites, worker-minted tokens, notify queue).

**Changed**

- `AuthService.refresh`: drops the institution claim (token and stored
  refresh row) when the membership is no longer ACTIVE (was `TODO(1.3)`).
- `RefreshTokenService.rotate(token, { userId, activeInstitutionId })`;
  `wrong_user` reason (another user's cookie is refused, its family untouched).
- Worker imports `DatabaseModule` and `NotifyProcessorModule`; ADR 0004 marked
  as extended by 0013.
- Env: `SMTP_URL`, `MAIL_FROM` (defaults for Mailpit); `.env.example`.
- CORS: allows `Idempotency-Key`, exposes `Idempotent-Replayed`.
- Bull Board (dev) also shows the `notify` queue.
- `database.int.test.ts` expects 7 migrations.
- Server deps: `nodemailer` ^10.6.3; dev: `@types/nodemailer` ^8.0.2.

**Decisions**

- Role tiers instead of a permission-subset rule (user's choice): only an
  Owner grants Owner; `member:manage` grants any other role; `user:invite`
  alone grants only the system Student role.
- `@RequirePermission` lands now with a plain DB read; caching is 1.4.
- `Idempotency-Key` is required (400 without it); 24 h replay, 409 while in
  flight, 422 on a different body, 503 when Redis is down.
- The worker mints invite tokens; jobs carry ids only; links use a URL
  fragment. Unknown token 404, expired/used 410, wrong account 403.
- Security fix found while building: own-membership policies applied inside a
  tenant transaction too, so memberships in institution B were visible (and
  would have counted towards permissions) inside A. They now require "no
  tenant set", as ADR 0009 described. `PermissionService` also filters
  `institution_id` explicitly.
- Invites take a `roleId`; system role ids are discoverable only via the DB
  until 1.4 adds `GET /roles`.

**Verified**

- `format:check` clean; `turbo run lint typecheck test build` → 19/19 tasks;
  unit tests: shared 22, web 8, db 4, server 53.
- `test:integration`: db 33/33, server 44/44 (auth 18, institutions 24,
  queue 2).
- nodemailer (same `smtp://localhost:1025` URL) delivered a test message to the
  local Mailpit; Mailpit's search API found it.

**Not verified**

- The worker process end to end against the dev stack (needs
  `pnpm db:migrate` on the dev database, not run). The delivery service and
  processor logic are covered by integration tests with a capturing mailer.
- `@types/nodemailer` 8 describes nodemailer 8; only `createTransport(url)`,
  `sendMail` and `close` are used, which behave the same in 10.
- CI on GitHub (nothing pushed).

### 2026-12-05 — Module 1.4: RBAC cache, members, custom roles, route marking

**Created**

- `PermissionService` cache (rewrite): in-process map (30 s, only while
  subscribed to `perm:invalidate`) -> Redis `perm:<inst>:<user>` (10 min)
  -> database. Entries are tagged with `perm:ver:<inst>`, read before the
  database; `invalidate(inst)` (in the transaction, 503 if Redis is down) and
  `invalidateAfterCommit(inst)` bump the version and publish.
- `modules/iam`: `MembersController`/`MembersService` (`GET /members`,
  `PATCH /members/:id`), `RolesController`/`RolesService` (`GET/POST/PATCH/
DELETE /roles`).
- `@learnloop/shared` `iam/`: member and role schemas (custom role keys are
  slugs, never a system role key; permission sets deduplicated) + tests.
- `src/iam.int.test.ts` (19 tests) and `src/test-support/int-harness.ts`.
- ADR 0014 (permission caching, role-definition tier).

**Changed**

- Invite accept invalidates the institution's permission cache.
- `institutions.int.test.ts`: the "suspended membership" test suspends
  through `PATCH /members` instead of raw SQL (raw SQL now meets the cache).
- `tsconfig.build.json` excludes `src/test-support/**`.
- ADR 0012 marked as extended by 0014.

**Decisions**

- Invalidation is per institution (version counter), not per user: simple,
  and safe against readers that race a change.
- Writing roles needs `role:manage` AND `member:manage` (Admin tier), so a
  custom role holding `role:manage` cannot add keys to itself.
- Member changes need `canGrantRole` for the current and the new role;
  status only `active` <-> `suspended`; at least one active Owner always
  (active Owners locked in order, then the target row).
- `GET /roles` stays `role:manage` as planned. Open point: a Teacher cannot
  look up the Student role id to invite Students.

**Verified**

- `format:check` clean; `turbo run lint typecheck test build` -> 19/19;
  unit tests: shared 26, web 8, db 4, server 53.
- `test:integration`: db 33/33, server 63/63 (auth 18, institutions 24,
  iam 19, queue 2). `iam.int.test.ts` passed 3 runs in a row.
- Deliberate break: making the guard's permission check always pass made 7
  `iam.int.test.ts` tests fail (the matrix listed e.g. "teacher GET /members:
  got 200, expected 403"). Restored; all pass.

**Not verified**

- Behaviour with several real API processes (simulated with a second
  `PermissionService` instance on its own Redis connections).
- Cache hit rate / latency under load (no load tests yet).
- CI on GitHub (nothing pushed).

### 2026-12-05 — Module 1.5: phone OTP signup and login

**Created**

- `packages/db` `otp_challenges` (global, no RLS) +
  `migrations/0007_otp_challenges.sql` (generated).
- `POST /auth/otp/request` (always 202 `{expiresIn}`) and
  `POST /auth/otp/verify` (login, or signup with `fullName`) in
  `AuthController`; `OtpService` in `modules/auth`.
- Worker: `OtpDeliveryService` (mints the code, stores its HMAC, sends),
  `SmsSender` + `ConsoleSmsSender` (`modules/notify/sms.service.ts`),
  `sms.otp` job on the `notify` queue (`SmsOtpJobSchema`, ids only).
- `common/clock/clock.ts` (injectable time), `common/crypto/otp-code.ts`,
  `common/phone/phone.ts` (E.164 via `libphonenumber-js`, default BD).
- Shared: OTP request/verify schemas and constants (`OTP_TTL_SECONDS`,
  `OTP_MAX_ATTEMPTS`, `OTP_CODE_LENGTH`).
- Tests: `otp.int.test.ts` (12), `otp-code.test.ts` (3), `phone.test.ts`
  (3), `sms.service.test.ts` (4), an env test, shared `otp.test.ts` (2).
- ADR 0015.

**Changed**

- Env: `OTP_PEPPER` (required, 32+), `SMS_PROVIDER` (`console`); both in
  `.env.example`. Every test env sets `OTP_PEPPER`.
- `UsersService`: `findByPhone`, `createWithPhone`. `AuthService.startSession`
  is public (used by OTP login).
- `AuthModule` imports the notify queue; `startHarness({ override })` can
  replace providers (the OTP test replaces `Clock`).
- `database.int.test.ts` expects 8 migrations. Server dep:
  `libphonenumber-js` ^1.13.18.

**Decisions**

- The worker mints codes (as for invites); stored as
  HMAC(OTP_PEPPER, challengeId:code), never a plain hash.
- Attempts are counted in the same conditional UPDATE that reads the hash;
  consuming is a second conditional UPDATE.
- Identical 202 for every request and identical 401 for every failed
  verify; only the holder of the right code learns a phone is unregistered
  (400 asking for `fullName`).
- Signup and login both answer 200 (Nest's `@HttpCode` cannot vary).
- Request limits: 20/hour per IP (before parsing), 5/hour per phone.

**Verified**

- `format:check` clean; `turbo run lint typecheck test build` -> 19/19;
  unit tests: shared 28, web 8, db 4, server 64.
- `test:integration`: db 33/33, server 75/75 (auth 18, institutions 24,
  iam 19, otp 12, queue 2).
- Deliberate break: dropping `attempts < 5` from the verify UPDATE made the
  lockout test fail (6th attempt with the right code got 200). Restored.
- Dev database: `pnpm db:migrate` applied 0007. Live run with the built API
  and worker: request 202 `{"expiresIn":300}`; the worker printed
  `[dev SMS] Your LearnLoop code is ...` with the number masked
  (`+880*******750`); verify with `fullName` returned tokens; the same code
  again got 401; the API log never contained the code.

**Not verified**

- A real SMS provider (none exists yet).
- CI on GitHub for this change (not pushed).

### 2026-12-05 — Module 1.6: TOTP 2FA and Google login

**Created**

- `packages/db`: `users.totp_secret_enc`, `totp_enabled_at`,
  `totp_last_step`, `google_sub` (unique); global `totp_recovery_codes`;
  `institutions.mfa_required_for_privileged`.
  `migrations/0008_two_factor_google.sql` (generated).
- `POST /auth/2fa/enroll`, `/auth/2fa/verify`, `/auth/2fa/disable`,
  `POST /auth/mfa/challenge`, `GET /auth/google/start`,
  `GET /auth/google/callback`, `PATCH /institutions/current`.
- `modules/auth`: `TwoFactorService`, `MfaPolicyService`,
  `GoogleAuthService` + `GoogleOidcConfig`, `GoogleAuthController`,
  `refresh-cookie.ts` (cookie and client-IP helpers, moved out of the
  controller).
- `common/crypto`: `totp.ts` (RFC 6238 on node:crypto), `secret-box.ts`
  (AES-256-GCM), `recovery-code.ts`.
- Shared: 2FA/MFA schemas and constants, `LoginResponseSchema` (tokens or
  MFA ticket), `UpdateInstitutionRequestSchema`, `TimezoneSchema`,
  `MFA_PRIVILEGED_ROLE_KEYS`, `GOOGLE_DONE_PATH`, `MFA_PATH`;
  `MeResponse.twoFactorEnabled`, `Institution.mfaRequiredForPrivileged`.
- Tests: `two-factor.int.test.ts` (17), `google.int.test.ts` (8, local
  OpenID issuer), `totp.test.ts` (4, RFC vectors), `secret-box.test.ts` (2),
  2 env tests, shared `two-factor.test.ts` (4).
- ADR 0016.

**Changed**

- Password login and phone OTP login return `LoginResponse`: tokens, or
  `{ mfaRequired, mfaTicket, expiresIn }` when the account has 2FA
  (`AuthService.completeLogin`).
- `switch-institution` answers 403 and `refresh` drops the institution claim
  when the institution requires 2FA for the user's role and they have none.
- `TokenService` signs MFA tickets and the Google state cookie (own
  audiences). Logger redacts `req.body.ticket`.
- Env: `ENCRYPTION_KEY` (required, base64 of 32 bytes), optional
  `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` (all or
  none). `startHarness({ env })` passes extra env vars.
- `database.int.test.ts` expects 9 migrations. Server dep: `openid-client`
  ^6.9.1.

**Decisions**

- TOTP replay is blocked with `totp_last_step` in a conditional UPDATE; the
  enrolment code counts as used.
- One attempt limit (10 per user per 15 minutes) for challenge, verify and
  disable.
- Turning on mandatory 2FA needs 2FA on the caller's own account; disabling
  2FA is refused while an institution requires it.
- Mandatory 2FA is matched on the system Owner/Admin/Accountant roles only.
- Google: the email is used only when `email_verified` is true; unknown
  verified emails create an account. Callback redirects to the web app
  (`/auth/google/done`, or `/auth/mfa#ticket=...` with 2FA); errors are
  RFC 9457 problems.

**Verified**

- `format:check` clean; `turbo run lint typecheck test build` -> 19/19;
  unit tests: shared 32, web 8, db 4, server 72.
- `test:integration`: db 33/33, server 100/100 (auth 18, institutions 24,
  iam 19, otp 12, queue 2, two-factor 17, google 8).
- Deliberate breaks, each restored:
  - dropping `totp_last_step < step` from the accept UPDATE failed 2 tests
    (a replayed code got 200);
  - skipping the mandatory-2FA check in `switch-institution` failed 1 test;
  - `expectedState: skipStateCheck` failed the forged-state test (got 302).
  - Removing `expectedNonce` failed 6 Google tests, but only because
    openid-client then rejects every ID token with a nonce; the wrong-nonce
    case is refused by the library either way.
- Dev database: `pnpm db:migrate` applied 0008. Live run with the built API:
  signup 201, enrol 200, verify 200 (10 recovery codes), login 200 with
  `mfaRequired` and no cookie, the enrolment code again 401, a recovery code
  200 with cookie, `/auth/me` `twoFactorEnabled: true`, `/auth/google/start`
  404 (not configured). The API log contained no secret, recovery code or
  ticket.

**Not verified**

- Google login against real Google (needs a Google Cloud client).
- The web pages `/auth/google/done` and `/auth/mfa` (no web UI yet).
- CI on GitHub for this change (not pushed).

### 2026-12-06 — Phone OTP switched off without an SMS provider

**Created**

- `apps/server/src/otp-disabled.int.test.ts` (3): default harness env (no
  provider), both OTP routes answer an RFC 9457 404 and write no
  `otp_challenges` row or rate-limit key; the worker's delivery service
  completes a stray `sms.otp` job without minting a code or sending.
- `docs/adr/0017-phone-otp-off-without-sms-provider.md`; ADR 0015's status
  line says "extended by 0017" (decision text unchanged).

**Changed**

- Env: `SMS_PROVIDER` optional with no default (unset = phone OTP off);
  `OTP_PEPPER` required only when `SMS_PROVIDER` is set (refine, message
  "required when SMS_PROVIDER is set"); unit tests updated.
- `OtpService.enabled` / `requireEnabled()`; `AuthController` calls it first
  in both OTP handlers (before parsing, rate limits, DB or queue work).
  Routes stay `@Public()`.
- `OtpDeliveryService.deliver` returns false with a warning
  (`otp.sms.disabled`, challenge id only) when no provider is configured.
  The `SmsSender` wiring (`ConsoleSmsSender`) is unchanged.
- `.env.example`: `SMS_PROVIDER` and `OTP_PEPPER` commented out with a note.
- `otp.int.test.ts` and `two-factor.int.test.ts` pass
  `SMS_PROVIDER: "console"` to the harness; the harness default leaves it
  unset (it still sets `OTP_PEPPER`).

**Decisions**

- Same pattern as Google login: feature kept, switched off by configuration,
  404 problem from one check.
- A stray job completes instead of failing, so BullMQ never retries it.

**Verified**

- `format:check` clean; `turbo run lint typecheck test build` -> 19/19;
  unit tests: shared 32, web 8, db 4, server 73.
- `test:integration`: db 33/33, server 103/103 (auth 18, institutions 24,
  iam 19, otp 12, otp-disabled 3, queue 2, two-factor 17, google 8).
- Deliberate break: removing the 404 check in `requireEnabled` failed
  "both routes answer a 404 problem and write nothing" (expected 404, got
  202). Restored; 3/3 pass.

**Not verified**

- The dev API/worker with a real `.env` (not touched; an existing local
  `.env` with `SMS_PROVIDER=console` keeps phone OTP on).
- CI on GitHub for this change (not pushed).

### 2026-12-06 — Cleanup and refactor pass

Behaviour-preserving: no API response, status code, security rule, schema
or migration changed.

**Created**

- `apps/server/src/test-support/helpers.ts` (not built): `requireEnv`,
  `TestClock`, `flushRateLimits(redis)`, `cookieValue(res, name)`, shared by
  the server integration tests.
- `isUniqueViolation(error)` in `common/errors/pg-code.ts`.
- Dated notes (no decision change) at the end of ADR 0001 (worker
  keep-alive gone) and ADR 0004 (demo queue removed).

**Removed**

- The Phase 0 demo queue: `modules/demo/*` (`POST /demo/ping`,
  `DemoModule`, `DemoProcessorModule`, `DemoProcessor`), its imports in
  `app.module.ts` / `worker.module.ts`, its Bull Board registration, and
  `QUEUE_NAMES.demo`, `DemoPingJobSchema`, `DemoPingRequestSchema` and their
  types from `@learnloop/shared` (`testIntegration` queue kept). The
  `notify` processor is the real replacement (section 11 planned this).
- Tests that covered only the demo: `demo.e2e.test.ts` (3 tests),
  `schemas.test.ts` (5 tests, all on the demo schemas) and the
  "/demo is locked to platform admins" test in `auth.int.test.ts` (1 test).
  Platform-admin gating stays covered by "Bull Board requires a platform
  admin" and the `@PlatformAdmin` guard unit test.
- The worker keep-alive `setInterval` in `main.worker.ts` (the scheduler
  keeps its own).
- The private `isUniqueViolation` copy in `users.service.ts`.
- Duplicated `requireEnv`, rate-limit key flushing and Set-Cookie parsing in
  `auth`, `institutions`, `iam`, `two-factor` and `google` integration
  tests, and the duplicated `TestClock` in `two-factor.int.test.ts`.
- `export` from constants/functions used only inside their own file
  (`encodeCursor`, `IDEMPOTENCY_TTL_SECONDS`, `DEFAULT_PHONE_REGION`,
  `TENANT_CONTEXT_KEY`, `UNAUTHENTICATED`, `AUTH_RATE_LIMITS`,
  `INVALID_CREDENTIALS`, `INVALID_SESSION`, `MFA_REQUIRED_DETAIL`,
  `GOOGLE_CALLBACK_RATE_LIMIT`, `GOOGLE_ISSUER`, `GOOGLE_FAILED`,
  `refreshCookieOptions`, `REUSE_GRACE_SECONDS`, `hashRefreshToken`,
  `JWT_ALGORITHM`, `MFA_AUDIENCE`, `OIDC_STATE_AUDIENCE`,
  `SHARED_TTL_SECONDS`, `LOCAL_TTL_MS`, `ACCEPT_RATE_LIMIT`).

**Changed**

- `members`, `roles`, `branches` services use `isUniqueViolation` instead of
  `pgCode(error) === "23505"`.
- AGENTS.md: Done / Not done, server tree, entry point behaviour,
  conventions 9, 19, 20, file map, next steps. README tech-stack row.

**Decisions**

- The worker keep-alive was dropped only after checking it: the
  `NotifyProcessor` (`WorkerHost`) creates a BullMQ `Worker` whose blocking
  Redis connection keeps the event loop alive.
- `@PlatformAdmin` stays although no route uses it now (guard machinery,
  unit-tested, needed for 1.9 impersonation).
- Shared Zod contracts with no server consumer were kept: they are the
  public API contract for the web app.
- Done after merging with the SMS switch-off (both landed together):
  `otp.int.test.ts` uses `TestClock` / `flushRateLimits` from `helpers.ts`,
  and `OTP_RATE_LIMITS`, `INVALID_CODE` (`otp.service.ts`) and `envSchema`
  (`env.ts`) are no longer exported.
- `base32Decode` exists only in `two-factor.int.test.ts`, so it stays there.

**Verified**

- No stale `TODO` markers found; `tsc --noUnusedLocals --noUnusedParameters`
  on the server reports nothing.
- `pnpm format:check` clean; `pnpm turbo run lint typecheck test build` ->
  19/19 tasks; unit tests: shared 32, web 8, db 4, server 64 (was 72:
  -3 `demo.e2e.test.ts`, -5 `schemas.test.ts`).
- `pnpm test:integration`: db 33/33, server 99/99 (was 100: -1
  "/demo is locked to platform admins").
- Built worker (`node dist/main.worker.js`, no keep-alive) against the
  local Redis: logged "worker started" and was still running when
  `timeout 12` killed it (exit 124).
- Combined with the SMS switch-off in one tree: `format:check` clean;
  `turbo run lint typecheck test build` -> 19/19; unit tests: shared 32,
  web 8, db 4, server 65; `test:integration`: db 33/33, server 102/102.

**Not verified**

- CI on GitHub (not pushed).

### 2026-12-06 — Neon project for the dev database

**Changed (local, gitignored)**

- `neon init --no-config` created the Neon project `square-queen-89648687`
  (Singapore) and linked the main checkout. A setup script created
  `learnloop_owner` / `learnloop_app` with random passwords, the
  `learnloop` database, the extensions and the privileges, then wrote
  `apps/server/.env` and `packages/db/.env` (old values kept as comments).
- `neon init` added `.neon` to the main checkout's `.gitignore`
  (uncommitted there).
- AGENTS.md: "Hosted database (Neon)" in section 7.

**Decisions**

- Neon runs Postgres 18 while the repo targets 16; kept by the user.
- No `neon.ts` and no `@neon/*` packages (no new dependency).

**Verified**

- Both roles log in: `rolsuper=false`, `rolbypassrls=false`.
- `pnpm db:migrate` applied 9 migrations; `db:check` 7/7 PASS.
- As `learnloop_app`: 6 tables with forced RLS; `institutions` with no
  context returns 0 rows; 7 system roles readable.

**Not verified**

- The API and worker running against Neon.

### 2026-12-06 — Fix the server build order

**Changed**

- `apps/server/package.json` `build`: builds `@learnloop/shared` before
  `@learnloop/db` (it was the other way round since Phase 0).
- `packages/db/tsconfig.build.json` excludes `src/**/*.test.ts`: the
  build no longer compiles the db tests into `dist/`. Those tests were the
  only db files importing `@learnloop/shared` / `@learnloop/testing`.
  `typecheck` (`tsconfig.json`) still checks them.

**Verified**

- Before: with every `dist/` deleted, the old db build config failed with
  "Cannot find module '@learnloop/testing'" and "'@learnloop/shared'" (seen
  in the main checkout, where the shared `dist/` was stale).
- After: with every `dist/` deleted, `pnpm --filter @learnloop/server build`
  exits 0 and `packages/db/dist` has no test files.
- `format:check` clean; `turbo run lint typecheck test build --force` ->
  19/19; unit tests: shared 32, web 8, db 4, server 65;
  `test:integration`: db 33/33, server 102/102.
- Main checkout after the PR #7 merge (before this fix, built with
  `pnpm build`): API and worker boot against Neon + local Redis,
  `/health/ready` 200, OTP routes 404, `/demo/ping` 404.
