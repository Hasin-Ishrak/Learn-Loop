# LearnLoop

[![CI](https://github.com/Hasin-Ishrak/Learn-Loop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hasin-Ishrak/Learn-Loop/actions/workflows/ci.yml)

LearnLoop is a learning platform built as a pnpm + Turborepo monorepo. A NestJS
modular monolith serves the HTTP API, asynchronous jobs and scheduled work from
one codebase; a TanStack Start app renders the web UI; Postgres (with pgvector)
and Redis back both. Shared Zod contracts in `@learnloop/shared` keep the API
and the web app in agreement, and every persistence and queue behaviour is
covered by Testcontainers integration tests.

Phase 0 is complete: infrastructure, database roles and migrations, queue
plumbing, the web shell, testing and CI all work end to end. Product features
(auth, tenancy, courses) are not implemented yet.

## Tech stack

| Area           | Used now                                                                                                 | Planned (not implemented)       |
| -------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Runtime        | Node 22 (Docker image), pnpm 12.21 via corepack, Turborepo 2                                             | —                               |
| API            | NestJS 12 on Express, Zod 3 env/contract validation, pino + `nestjs-pino`, `nestjs-cls` correlation IDs  | Auth + ABAC guards (Module 1)   |
| Jobs           | BullMQ 6 + `@nestjs/bullmq`, Bull Board (development only), demo queue                                   | Real queues for email/ingestion |
| Database       | Postgres 16 + pgvector 0.8.7, Drizzle ORM 0.45 + drizzle-kit, two-role model (`learnloop_owner` / `app`) | Domain schema, RLS policies     |
| Cache / broker | Redis 7 (AOF persistence)                                                                                | Rate limiting, sessions         |
| Web            | TanStack Start 1.x (React 19, Router, Query), Vite, Tailwind CSS v4, Zod-validated `apiFetch`            | Login, app shell, domain pages  |
| Testing        | Vitest 3 + SWC, supertest, Testcontainers (real Postgres/Redis)                                          | e2e / load / chaos suites       |
| CI             | GitHub Actions: parallel `verify` and `integration` jobs, Turborepo cache                                | Deployment pipeline             |
| Local infra    | Docker Compose: `pgvector/pgvector:pg16`, `redis:7-alpine`, Mailpit                                      | App services in Compose         |

## Prerequisites

- **Node.js 22 or newer** — `node -v` (the repo requires `>=20.19.0`; CI and the
  Docker image use Node 22).
- **pnpm 12.21.0 via corepack** — `corepack enable`, then
  `corepack prepare pnpm@12.21.0 --activate`, then `pnpm -v`.
- **Docker Desktop** (Compose v2) — `docker info` must succeed. Required for
  local infrastructure and for `pnpm test:integration`.
- **Git** — `git --version`.

On Windows, run the commands below in PowerShell.

## Quick start

```powershell
pnpm install
Copy-Item infra/.env.example infra/.env; Copy-Item apps/server/.env.example apps/server/.env; Copy-Item apps/web/.env.example apps/web/.env; Copy-Item packages/db/.env.example packages/db/.env
pnpm infra:up
pnpm db:migrate
pnpm dev
```

That is the whole setup. `pnpm infra:up` waits until Postgres, Redis and
Mailpit report healthy, and `pnpm db:migrate` applies the Drizzle migrations as
the schema owner. `pnpm dev` then runs the web app, API, worker and scheduler
concurrently and keeps them running until you press `Ctrl+C`. The first start
compiles all four processes, so allow roughly 20-30 seconds before
<http://localhost:3000/health/live> responds; Vite is usually up sooner.

Notes:

- `infra/.env` must be copied **before** `pnpm infra:up`; the root scripts pass
  it to `docker compose` explicitly.
- `packages/db/.env` holds `DATABASE_MIGRATION_URL` and is required by
  `pnpm db:migrate`; the app itself only reads `apps/server/.env`.
- All four files are gitignored. Their contents are **development-only
  placeholders** — never reuse these credentials anywhere real.

## Ports and URLs

| Service              | URL / port                           | Notes                                               |
| -------------------- | ------------------------------------ | --------------------------------------------------- |
| Web (TanStack Start) | <http://localhost:5173>              | Vite dev server, `strictPort: true`                 |
| API                  | <http://localhost:3000>              | NestJS HTTP API                                     |
| Liveness             | <http://localhost:3000/health/live>  | `200 {"status":"ok"}` — no dependencies             |
| Readiness            | <http://localhost:3000/health/ready> | Checks Postgres + Redis, `503` when down            |
| Bull Board           | <http://localhost:3000/admin/queues> | Development only; absent when `NODE_ENV=production` |
| Mailpit UI           | <http://localhost:8025>              | Catches all outgoing mail locally                   |
| Mailpit SMTP         | `localhost:1025`                     | No auth, no TLS                                     |
| Postgres 16          | `localhost:5432`                     | Databases `learnloop` and `learnloop_test`          |
| Redis 7              | `localhost:6379`                     | AOF enabled                                         |

All infrastructure ports are bound to `127.0.0.1` only, so nothing is reachable
from other machines on your network.

## Scripts

Run these from the repository root.

| Command                 | What it does                                                          |
| ----------------------- | --------------------------------------------------------------------- |
| `pnpm dev`              | Runs `dev` in every workspace: web, API, worker, scheduler            |
| `pnpm build`            | Builds shared packages and apps through Turborepo (`^build` ordering) |
| `pnpm lint`             | ESLint in every workspace that defines it                             |
| `pnpm typecheck`        | `tsc --noEmit` in every workspace (depends on `^build`)               |
| `pnpm test`             | Unit tests only — no Docker required                                  |
| `pnpm test:integration` | Testcontainers integration tests — requires Docker Desktop            |
| `pnpm format`           | Prettier `--write` over the repo                                      |
| `pnpm format:check`     | Prettier `--check`; the same command CI runs                          |
| `pnpm infra:up`         | Starts local Postgres/Redis/Mailpit and waits for health              |
| `pnpm infra:down`       | Stops the containers, keeps volumes                                   |
| `pnpm infra:reset`      | **Destructive:** removes containers **and volumes** (`down -v`)       |
| `pnpm infra:logs`       | Follows logs from all infra services                                  |
| `pnpm infra:ps`         | Shows container status and health                                     |
| `pnpm db:migrate`       | Applies Drizzle migrations as `learnloop_owner`                       |
| `pnpm db:generate`      | Generates a migration from `packages/db/src/schema.ts`                |

`packages/db` also exposes `db:studio` (Drizzle Studio) and `db:check` (runtime
role smoke checks, after `pnpm --filter @learnloop/db build`).

## Repository structure

```
apps/
  server/            NestJS modular monolith: API, worker and scheduler entry points
  web/               TanStack Start web app (Vite, Tailwind, Zod-validated API client)
packages/
  shared/            Zod contracts, inferred types, queue names, permissions, errors
  db/                Drizzle schema, migrations, database client, db:check script
  config/            Shared TypeScript configs (base + Node/Nest with decorators)
  testing/           Testcontainers helpers (startPostgres, startRedis, environment)
infra/               Docker Compose stack + Postgres init scripts (roles, extensions)
docs/adr/            Architecture Decision Records (0001-0008) and their index
tests/               Reserved placeholders for e2e, load and chaos suites
.github/             CI workflow (verify + integration) and Dependabot config
```

Full layout, conventions and history live in [AGENTS.md](./AGENTS.md).

## Troubleshooting

**A port is already in use.** `pnpm dev` fails with `EADDRINUSE` on 3000 or
5173, or `pnpm infra:up` fails to bind 5432/6379. Find the owner with
`Get-NetTCPConnection -LocalPort 3000` (or `netstat -ano | findstr :3000`) and
stop that process, or stop stale containers with `pnpm infra:down`. The Vite
server uses `strictPort: true`, so it never silently moves to another port.

**Docker is not running.** `docker info` fails, and `pnpm infra:up` prints
"Cannot connect to the Docker daemon". Start Docker Desktop and retry; check
with `pnpm infra:ps`.

**`password authentication failed for user "learnloop_app"`.** The passwords in
`infra/.env`, `apps/server/.env` and `packages/db/.env` have diverged. Align
them with `infra/.env.example`. Postgres init scripts run **only on an empty
volume**, so after changing `infra/.env` you must run `pnpm infra:reset` (which
deletes local data) and then `pnpm infra:up`.

**`Cannot find module '@learnloop/shared'` (TS2307).** The shared package has
not been built yet. Run `pnpm build` once; afterwards Turbo rebuilds dependencies
automatically for `dev`, `build`, `typecheck` and `test`.

**`bad interpreter: /bin/sh^M` in a container.** A shell script was checked out
with CRLF line endings. `.gitattributes` pins `*.sh` to LF; re-checkout the
files (`git add --renormalize .` then `git checkout -- .`). Init scripts only
run on a fresh volume, so follow with `pnpm infra:reset` and `pnpm infra:up`.

**Integration tests fail to start containers.** `pnpm test:integration` needs a
running Docker Desktop; Testcontainers pulls `pgvector/pgvector:pg16` and
`redis:7-alpine` on first run.

**`pnpm install` logs a `gyp ERR!` for `ssh2` on Windows.** `ssh2` is an
optional native dependency of the Docker client used by Testcontainers. Its
crypto binding is optional, so the install still exits `0` and everything works;
only the fallback JavaScript implementation is used.

**`pnpm install` prints "Agent skills awaiting approval".** pnpm 12 lists
packages that ship agent-skill files (`@tanstack/react-router`,
`@tanstack/react-start` here). The message is informational and does not affect
install, `dev`, `build` or the tests.

## Documentation

- [Architecture Decision Records](./docs/adr/README.md) — every significant
  decision, with status and date, and the template for new ones.
- [AGENTS.md](./AGENTS.md) — architecture, conventions, file map and session log.
- [infra/README.md](./infra/README.md) — the Compose stack, database roles and
  infrastructure troubleshooting.
