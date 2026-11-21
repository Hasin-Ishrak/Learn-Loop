import { fileURLToPath } from "node:url";

/**
 * Absolute path to the real Drizzle migrations in `packages/db/migrations`.
 *
 * Resolved from this package's own location (dist/ at runtime, src/ under
 * Vitest) — both are one level below `packages/`, so `../../db/migrations`
 * lands in the same place in both cases.
 *
 * NOTE: this is intentionally NOT a dependency on @learnloop/db. That would
 * create a Turbo cycle (@learnloop/db dev-depends on @learnloop/testing for
 * its integration tests). If the migrations folder ever moves, update this.
 */
export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL("../../db/migrations/", import.meta.url),
);
