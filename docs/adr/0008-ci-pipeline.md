# ADR 0008 — CI pipeline

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

LearnLoop has two test tiers: fast unit tests that need no services, and
integration tests that start real Postgres (pgvector) and Redis containers via
Testcontainers. CI must catch formatting, lint, type and unit regressions
quickly, while still exercising the real database and queue semantics.

## Decision

- Use a single GitHub Actions workflow, `.github/workflows/ci.yml`, triggered on
  pushes to `main` and on every pull request.
- Run **two parallel jobs** with no `needs:` between them:
  - `verify` (15 min): `format:check`, `lint`, `typecheck`, unit `test`, `build`.
  - `integration` (20 min): `build`, pre-pull the two Docker images, then
    `test:integration`.
- Integration tests run on GitHub's Ubuntu runner because it provides a working
  Docker daemon. Testcontainers starts its own containers; no service
  containers are declared. The Ryuk reaper stays enabled.
- Pin third-party actions to current major tags (`actions/checkout@v7`,
  `actions/setup-node@v7`, `pnpm/action-setup@v6`, `actions/cache@v6`), use
  Node 22, and let `pnpm/action-setup` read the exact pnpm version from the
  root `packageManager` field.
- Cache Turborepo's `.turbo` directory keyed by OS + `pnpm-lock.yaml` hash +
  commit SHA, with a lockfile-only restore key so a new commit can reuse the
  previous run's cache.
- The `typecheck` task in `turbo.json` declares `dependsOn: ["^build"]`. Workspace
  packages resolve each other from `dist/`, so on a clean checkout (no `dist/`)
  `tsc` cannot resolve `@learnloop/shared` / `@learnloop/testing` types until
  those packages are built. CI runs `typecheck` before `build`, so the task
  graph — not step order — must build dependencies first.
- Use **least privilege**: top-level `permissions: contents: read` and no
  `pull_request_target`. Concurrency cancels superseded runs for the same ref.
- Dependabot opens weekly grouped npm minor/patch updates and github-actions
  updates, capped at five open pull requests.

## Consequences

- Unit feedback and integration feedback arrive in parallel, so a slow Docker
  run does not block lint/type/test results.
- The integration job depends on GitHub-hosted Docker; if the runner image
  changes or Docker is unavailable, that job fails with a clear Testcontainers
  error while `verify` still reports useful results.
- Caching `.turbo` shortens repeat runs but never skips tests: cache misses
  simply rebuild.
- Formatting is enforced in CI, so contributors should run
  `pnpm format:check` (or `pnpm format`) locally before pushing.
