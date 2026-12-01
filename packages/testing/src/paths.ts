import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Absolute path to the real Drizzle migrations in `packages/db/migrations`.
 *
 * Resolved from this package's own location (dist/ at runtime, src/ under
 * Vitest) — both are one level below `packages/`, so `../../db/migrations`
 * lands in the same place in both cases. Never uses process.cwd(), so the
 * helper works from any working directory.
 *
 * Dependency direction is one-way: @learnloop/db dev-depends on
 * @learnloop/testing for its integration tests. @learnloop/testing must NOT
 * depend on @learnloop/db — that would create a Turbo cycle that breaks every
 * task, including `pnpm build`. If the migrations folder ever moves, update
 * this constant (do not add the dependency back).
 */
const folder = fileURLToPath(new URL("../../db/migrations/", import.meta.url));

if (!existsSync(folder) || !statSync(folder).isDirectory()) {
  throw new Error(`migrations folder not found at ${folder}`);
}

export const MIGRATIONS_FOLDER = folder;
