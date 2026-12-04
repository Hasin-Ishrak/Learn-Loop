import { ProblemException } from "../errors/problem.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Opaque cursors for the shared cursor pagination (CursorPageQuerySchema).
 * Lists in Module 1 are keyset-paginated by their UUID primary key; the
 * cursor is the last id of the previous page, base64url-encoded.
 */
export function encodeCursor(lastId: string): string {
  return Buffer.from(lastId, "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): string | undefined {
  if (cursor === undefined) return undefined;
  const value = Buffer.from(cursor, "base64url").toString("utf8");
  if (!UUID_RE.test(value)) {
    throw new ProblemException(400, {
      title: "Validation failed",
      errors: [{ path: "cursor", message: "Invalid cursor" }],
    });
  }
  return value;
}

/** Builds a page from `limit + 1` fetched rows. */
export function toPage<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor(last.id) : null,
  };
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
