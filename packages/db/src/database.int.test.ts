import { MIGRATIONS_FOLDER } from "@learnloop/testing";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is missing — run integration tests with pnpm test:integration`,
    );
  }
  return value;
}

const adminUrl = requireEnv("TEST_POSTGRES_ADMIN_URL");
const ownerUrl = requireEnv("TEST_POSTGRES_OWNER_URL");
const appUrl = requireEnv("TEST_POSTGRES_APP_URL");

let admin: Pool;
let owner: Pool;
let app: Pool;

beforeAll(() => {
  admin = new Pool({ connectionString: adminUrl, max: 1 });
  owner = new Pool({ connectionString: ownerUrl, max: 1 });
  app = new Pool({ connectionString: appUrl, max: 1 });
});

afterAll(async () => {
  await Promise.all([admin.end(), owner.end(), app.end()]);
});

describe("Testcontainers Postgres: migrations and two-role model", () => {
  it("applies migrations on an empty database and is idempotent", async () => {
    const table = await owner.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM information_schema.tables ` +
        `WHERE table_schema = 'public' AND table_name = 'institutions'`,
    );
    expect(table.rows[0]?.count).toBe(1);

    const before = await owner.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`,
    );
    // 0000 placeholder, 0001 extensions, 0002 tenancy, 0003 RLS force + seed,
    // 0004 refresh tokens.
    expect(before.rows[0]?.count).toBe(9);

    await migrate(drizzle(owner), { migrationsFolder: MIGRATIONS_FOLDER });

    const after = await owner.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`,
    );
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
  });

  it("has vector, pg_trgm and pgcrypto installed", async () => {
    const result = await admin.query<{ name: string }>(
      `SELECT extname AS name FROM pg_extension ` +
        `WHERE extname IN ('vector', 'pg_trgm', 'pgcrypto') ORDER BY name`,
    );
    expect(result.rows.map((r) => r.name)).toEqual([
      "pg_trgm",
      "pgcrypto",
      "vector",
    ]);
  });

  it("app role is not superuser and cannot bypass RLS", async () => {
    const result = await admin.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'learnloop_app'`,
    );
    expect(result.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("app role can INSERT/SELECT but cannot CREATE or DROP tables", async () => {
    // users is a global table (no RLS); tenant tables are covered in
    // rls.int.test.ts.
    const inserted = await app.query<{ full_name: string }>(
      `INSERT INTO users (email, full_name) VALUES ('role-check@example.test', 'integration test') RETURNING full_name`,
    );
    expect(inserted.rows[0]?.full_name).toBe("integration test");

    const selected = await app.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM users`,
    );
    expect(selected.rows[0]?.count).toBeGreaterThanOrEqual(1);

    await expect(
      app.query(`CREATE TABLE public.nope (id int)`),
    ).rejects.toThrow(/permission denied/i);
    await expect(app.query(`DROP TABLE users`)).rejects.toThrow(
      /must be owner/i,
    );
  });

  it("runs a vector cosine-distance query as owner", async () => {
    await owner.query(
      `CREATE TEMP TABLE vec_smoke (id int, embedding vector(3))`,
    );
    await owner.query(
      `INSERT INTO vec_smoke (id, embedding) VALUES (1, '[1,2,3]'), (2, '[3,2,1]')`,
    );
    const result = await owner.query<{ id: number; distance: number }>(
      `SELECT id, embedding <=> '[1,2,3]'::vector AS distance ` +
        `FROM vec_smoke ORDER BY distance`,
    );
    expect(result.rows).toHaveLength(2);
    expect(Number(result.rows[0]?.distance)).toBe(0);
    expect(Number(result.rows[1]?.distance)).toBeGreaterThan(0);
    await owner.query(`DROP TABLE vec_smoke`);
  });

  it("computes trigram similarity with pg_trgm", async () => {
    const result = await admin.query<{ similarity: number }>(
      `SELECT similarity('hello', 'helo') AS similarity`,
    );
    expect(Number(result.rows[0]?.similarity)).toBeGreaterThan(0);
  });
});
