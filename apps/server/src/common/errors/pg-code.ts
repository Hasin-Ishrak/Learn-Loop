/**
 * Postgres SQLSTATE of a failed statement, e.g. "23505" (unique violation).
 * Drizzle wraps driver errors, keeping the pg error in `cause`.
 */
export function pgCode(error: unknown): string | undefined {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    const code = (e as Error & { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

/** True when the statement hit a unique index (SQLSTATE 23505). */
export function isUniqueViolation(error: unknown): boolean {
  return pgCode(error) === "23505";
}
