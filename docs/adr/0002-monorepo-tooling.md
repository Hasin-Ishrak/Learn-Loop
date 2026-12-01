# ADR 0002 — Monorepo tooling (pnpm workspaces + Turborepo)

- **Status:** Accepted
- **Date:** 2026-12-02 (retrospective; records a decision made during Phase 0)

## Context

The project ships a Node server (ESM, NodeNext, legacy decorators), a
browser/server-rendered web app (Vite/Bundler resolution), and libraries shared
by both. Some code is environment-agnostic (Zod contracts), some is Node-only
(Drizzle, NestJS). The build order matters: `@learnloop/shared` and
`@learnloop/db` must be compiled before the server or web app can typecheck, and
the server must be compiled with `tsc` because esbuild-based runners drop
decorator metadata and break NestJS dependency injection.

A single-package setup would duplicate configs and lockfiles; independent repos
would make atomic changes across API and web painful. Nx was considered but its
plugin/executor surface is larger than this project needs, while Turborepo's
task graph covers build ordering and caching with one small config file.

## Decision

Use **pnpm workspaces** for dependency management and **Turborepo** for task
orchestration.

- Workspaces: `apps/*` and `packages/*`, named `@learnloop/server`,
  `@learnloop/web`, `@learnloop/shared`, `@learnloop/db`, `@learnloop/config`,
  `@learnloop/testing`. Internal dependencies use `workspace:*`.
- One root `pnpm-lock.yaml`; the pnpm version is pinned with `packageManager`
  and provisioned through corepack.
- Shared TypeScript configuration in `@learnloop/config`: a base config plus
  `tsconfig.node.json` with `experimentalDecorators` and
  `emitDecoratorMetadata` for the NestJS packages.
- `turbo.json` declares `build` with `dependsOn: ["^build"]` and
  `outputs: ["dist/**", ".output/**"]`; `dev`, `typecheck`, `test` and
  `test:integration` also depend on `^build`, so a clean checkout works without
  a manual build step.
- **No esbuild/tsx for the server runtime.** `nest start` (tsc) in development
  and `tsc -p tsconfig.build.json` for production. `tsx`/esbuild are acceptable
  only for tools that do not need decorator metadata.
- Every package owns its own `tsconfig.json`, `tsconfig.build.json`,
  `vitest.config.ts`, and (where needed) `vitest.int.config.ts`; root scripts
  only fan out through Turbo.
- The dependency graph is acyclic by rule: `@learnloop/db` may dev-depend on
  `@learnloop/testing`, never the reverse.

## Consequences

- Atomic changes across API, web and contracts; one install, one lockfile.
- Turbo caches `build`, `lint`, `typecheck` and `test` outputs locally and in CI,
  so repeat runs are fast.
- `pnpm build` on a clean clone is always a valid first step, and CI mirrors the
  local commands exactly (`format:check`, `lint`, `typecheck`, `test`, `build`,
  `test:integration`).
- The ordering rule is load-bearing: skipping `^build` produces
  `TS2307: Cannot find module '@learnloop/shared'`. This is why `typecheck`
  gained `dependsOn: ["^build"]`.
- pnpm's strict `node_modules` layout surfaces undeclared dependencies at build
  time instead of at runtime.
- Turbo's remote cache is not configured; CI only benefits from the local
  `.turbo` cache restored by `actions/cache`.
- Adding a new workspace or task requires touching `pnpm-workspace.yaml`,
  `turbo.json` and the root scripts; the conventions are documented in
  `AGENTS.md` so this stays predictable.
