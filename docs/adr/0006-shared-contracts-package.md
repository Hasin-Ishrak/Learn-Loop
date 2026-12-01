# ADR 0006 — Shared contracts package

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

The API and the web app need to agree on response shapes, queue payloads and
error formats. Duplicating those definitions in each app lets them drift. The
shared package must also work in two different module systems: NodeNext for the
NestJS server and Vite/Bundler resolution for the browser app.

## Decision

- `@learnloop/shared` contains **only** Zod schemas, inferred types and
  constants. No Node-only (`node:*`, `fs`, `path`) or browser-only
  (`window`, `document`) code; an ESLint rule enforces this.
- Source is grouped by contract area: `health/`, `queues/`, `errors/`,
  `permissions/`, `pagination/`. `src/index.ts` re-exports everything from a
  single `@learnloop/shared` entry point, so consumer imports never change.
- **Single source of truth:** types are derived with `z.infer`, and Zod enums
  are derived from the same `as const` arrays used to define permissions and
  roles. No list is duplicated.
- `sideEffects: false` and `.js` relative imports keep the ESM/NodeNext build
  tree-shakeable and valid for both consumers.

## Consequences

- `@learnloop/shared` must be built before the server or web app is built;
  Turbo `dependsOn: ^build` handles this.
- Adding a contract requires rebuilding shared before consumers typecheck.
- The package stays small and environment-agnostic, so it can be imported by
  future workers, scripts and tests without pulling in runtime dependencies.
