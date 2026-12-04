import { createHash, randomUUID } from "node:crypto";

import { PERMISSIONS, ROLE_PERMISSIONS, SYSTEM_ROLES } from "@learnloop/shared";
import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDb, type Db } from "./client.js";
import * as schema from "./schema/index.js";
import { withLookup, withTenant, withUser, type Tx } from "./tenant.js";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is missing — run integration tests with pnpm test:integration`,
    );
  }
  return value;
}

type Row = Record<string, unknown>;
async function rows<T = Row>(tx: Tx | Db, query: ReturnType<typeof sql>) {
  const result = await tx.execute(query);
  return result.rows as T[];
}

// Every connection below is the least-privilege runtime role, except `admin`
// (superuser, bypasses RLS) which is used only to verify ground truth, and
// `owner`, used to prove FORCE applies to the table owner too.
let app: { db: Db; pool: Pool };
let admin: Pool;
let owner: Pool;

const A = { institutionId: randomUUID(), userId: randomUUID() };
const B = { institutionId: randomUUID(), userId: randomUUID() };
const shared = randomUUID(); // a user who belongs to both A and B
const branchA = randomUUID();
const branchB = randomUUID();

beforeAll(async () => {
  // max: 1 so every test reuses ONE pooled connection: this is what makes the
  // "no context leak between transactions" test meaningful.
  app = createDb(requireEnv("TEST_POSTGRES_APP_URL"), { max: 1 });
  admin = new Pool({
    connectionString: requireEnv("TEST_POSTGRES_ADMIN_URL"),
    max: 1,
  });
  owner = new Pool({
    connectionString: requireEnv("TEST_POSTGRES_OWNER_URL"),
    max: 1,
  });

  // users is a global table (no RLS).
  await app.pool.query(
    `INSERT INTO users (id, email, full_name) VALUES
       ($1, $4, 'Owner A'), ($2, $5, 'Owner B'), ($3, $6, 'Shared Teacher')`,
    [
      A.userId,
      B.userId,
      shared,
      `a-${A.userId}@example.test`,
      `b-${B.userId}@example.test`,
      `s-${shared}@example.test`,
    ],
  );

  // Each tenant creates itself the way the service will: generate the id, set
  // it as the context, then insert (passes WITH CHECK, no SECURITY DEFINER).
  for (const [t, name, branchId] of [
    [A, "Institution A", branchA],
    [B, "Institution B", branchB],
  ] as const) {
    await withTenant(app.db, t, async (tx) => {
      await tx.execute(
        sql`INSERT INTO institutions (id, name) VALUES (${t.institutionId}, ${name})`,
      );
      await tx.execute(
        sql`INSERT INTO branches (id, institution_id, name) VALUES (${branchId}, ${t.institutionId}, 'Main')`,
      );
      await tx.execute(sql`
        INSERT INTO memberships (institution_id, user_id, role_id)
        SELECT ${t.institutionId}, u.id, r.id
        FROM (VALUES (${t.userId}::uuid, 'owner'), (${shared}::uuid, 'teacher')) AS u(id, role_key)
        JOIN roles r ON r.institution_id IS NULL AND r.key = u.role_key`);
    });
  }
});

afterAll(async () => {
  await Promise.all([app.pool.end(), admin.end(), owner.end()]);
});

const RLS_ERROR = /new row violates row-level security policy/i;

/**
 * Drizzle wraps driver errors ("Failed query: ..."), keeping the Postgres
 * error as `cause`. Assert on the Postgres message so a test only passes when
 * the database itself rejected the statement for the expected reason.
 */
async function expectPgError(work: Promise<unknown>, pattern: RegExp) {
  const error = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, "statement should have failed").toBeInstanceOf(Error);
  const cause = (error as Error & { cause?: unknown }).cause;
  const message =
    cause instanceof Error ? cause.message : (error as Error).message;
  expect(message).toMatch(pattern);
}

describe("tenant isolation as learnloop_app (FR-1.10)", () => {
  it("SELECT only sees the active tenant", async () => {
    const seen = await withTenant(app.db, A, (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM branches`),
    );
    expect(seen.map((r) => r.id)).toEqual([branchA]);

    const direct = await withTenant(app.db, A, (tx) =>
      rows(tx, sql`SELECT id FROM branches WHERE id = ${branchB}`),
    );
    expect(direct).toEqual([]);

    const institutions = await withTenant(app.db, A, (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM institutions`),
    );
    expect(institutions.map((r) => r.id)).toEqual([A.institutionId]);
  });

  it("UPDATE and DELETE cannot touch another tenant's rows", async () => {
    const updated = await withTenant(app.db, A, (tx) =>
      tx.execute(
        sql`UPDATE branches SET name = 'hacked' WHERE id = ${branchB}`,
      ),
    );
    expect(updated.rowCount).toBe(0);

    const deleted = await withTenant(app.db, A, (tx) =>
      tx.execute(
        sql`DELETE FROM memberships WHERE institution_id = ${B.institutionId}`,
      ),
    );
    expect(deleted.rowCount).toBe(0);

    const truth = await admin.query(`SELECT name FROM branches WHERE id = $1`, [
      branchB,
    ]);
    expect(truth.rows[0]?.name).toBe("Main");
    const memberships = await admin.query(
      `SELECT count(*)::int AS n FROM memberships WHERE institution_id = $1`,
      [B.institutionId],
    );
    expect(memberships.rows[0]?.n).toBe(2);
  });

  it("INSERT into another tenant is rejected", async () => {
    await expectPgError(
      withTenant(app.db, A, (tx) =>
        tx.execute(
          sql`INSERT INTO branches (institution_id, name) VALUES (${B.institutionId}, 'sneaky')`,
        ),
      ),
      RLS_ERROR,
    );
  });

  it("UPDATE cannot move a row into another tenant", async () => {
    await expectPgError(
      withTenant(app.db, A, (tx) =>
        tx.execute(
          sql`UPDATE branches SET institution_id = ${B.institutionId} WHERE id = ${branchA}`,
        ),
      ),
      RLS_ERROR,
    );
  });

  it("a custom role in A is invisible to B", async () => {
    await withTenant(app.db, A, (tx) =>
      tx.execute(
        sql`INSERT INTO roles (institution_id, key, name) VALUES (${A.institutionId}, 'exam_controller', 'Exam Controller')`,
      ),
    );
    const inB = await withTenant(app.db, B, (tx) =>
      rows(tx, sql`SELECT id FROM roles WHERE key = 'exam_controller'`),
    );
    expect(inB).toEqual([]);
    const inA = await withTenant(app.db, A, (tx) =>
      rows(tx, sql`SELECT id FROM roles WHERE key = 'exam_controller'`),
    );
    expect(inA).toHaveLength(1);
  });
});

describe("fail closed without context", () => {
  it("no context sees zero tenant rows", async () => {
    for (const table of ["institutions", "branches", "memberships"]) {
      const result = await app.pool.query(
        `SELECT count(*)::int AS n FROM ${table}`,
      );
      expect(result.rows[0]?.n, table).toBe(0);
    }
    // Only the seeded system rows are visible.
    const roles = await app.pool.query(
      `SELECT count(*)::int AS n FROM roles WHERE institution_id IS NOT NULL`,
    );
    expect(roles.rows[0]?.n).toBe(0);
  });

  it("an empty context string is treated as no context", async () => {
    const client = await app.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.institution_id', '', true)`);
      const result = await client.query(
        `SELECT count(*)::int AS n FROM branches`,
      );
      expect(result.rows[0]?.n).toBe(0);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("no context rejects inserts", async () => {
    await expect(
      app.pool.query(
        `INSERT INTO branches (institution_id, name) VALUES ($1, 'x')`,
        [A.institutionId],
      ),
    ).rejects.toThrow(RLS_ERROR);
    await expect(
      app.pool.query(`INSERT INTO institutions (name) VALUES ('orphan')`),
    ).rejects.toThrow(RLS_ERROR);
  });

  it("context does not leak to the next use of a pooled connection", async () => {
    await withTenant(app.db, A, (tx) => rows(tx, sql`SELECT 1`));
    // Same single connection (max: 1), outside any transaction.
    const setting = await app.pool.query(
      `SELECT current_setting('app.institution_id', true) AS v`,
    );
    expect(setting.rows[0]?.v ?? "").toBe("");
    const after = await app.pool.query(
      `SELECT count(*)::int AS n FROM branches`,
    );
    expect(after.rows[0]?.n).toBe(0);

    // And the next transaction for B never sees A.
    const inB = await withTenant(app.db, B, (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM branches`),
    );
    expect(inB.map((r) => r.id)).toEqual([branchB]);
  });

  it("a failed transaction does not leak its context either", async () => {
    await expect(
      withTenant(app.db, A, async (tx) => {
        await tx.execute(sql`SELECT 1`);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const after = await app.pool.query(
      `SELECT count(*)::int AS n FROM branches`,
    );
    expect(after.rows[0]?.n).toBe(0);
  });

  it("FORCE applies to the table owner too", async () => {
    const result = await owner.query(`SELECT count(*)::int AS n FROM branches`);
    expect(result.rows[0]?.n).toBe(0);
  });
});

describe("own memberships before choosing a tenant (FR-1.4)", () => {
  it("a user sees only their own memberships and institutions", async () => {
    const memberships = await withUser(app.db, shared, (tx) =>
      rows<{ institution_id: string; user_id: string }>(
        tx,
        sql`SELECT institution_id, user_id FROM memberships ORDER BY institution_id`,
      ),
    );
    expect(memberships.map((m) => m.user_id)).toEqual([shared, shared]);
    expect(memberships.map((m) => m.institution_id).sort()).toEqual(
      [A.institutionId, B.institutionId].sort(),
    );

    const institutions = await withUser(app.db, shared, (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM institutions`),
    );
    expect(institutions.map((r) => r.id).sort()).toEqual(
      [A.institutionId, B.institutionId].sort(),
    );

    const ownerA = await withUser(app.db, A.userId, (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM institutions`),
    );
    expect(ownerA.map((r) => r.id)).toEqual([A.institutionId]);
  });

  it("inside a tenant, the user's other institutions are invisible", async () => {
    // memberships_self_select / institutions_member_select only apply while
    // no tenant is set; otherwise a membership in B could grant rights in A.
    const memberships = await withTenant(
      app.db,
      { institutionId: A.institutionId, userId: shared },
      (tx) =>
        rows<{ institution_id: string }>(
          tx,
          sql`SELECT institution_id FROM memberships WHERE user_id = ${shared}`,
        ),
    );
    expect(memberships.map((m) => m.institution_id)).toEqual([A.institutionId]);
    const institutions = await withTenant(
      app.db,
      { institutionId: A.institutionId, userId: shared },
      (tx) => rows<{ id: string }>(tx, sql`SELECT id FROM institutions`),
    );
    expect(institutions.map((r) => r.id)).toEqual([A.institutionId]);
  });

  it("a user sees the custom roles of their own memberships, nothing else", async () => {
    const customRole = randomUUID();
    const otherRole = randomUUID();
    await withTenant(app.db, B, async (tx) => {
      await tx.execute(sql`
        INSERT INTO roles (id, institution_id, key, name) VALUES
          (${customRole}, ${B.institutionId}, 'lab_head', 'Lab head'),
          (${otherRole}, ${B.institutionId}, 'librarian', 'Librarian')`);
      await tx.execute(sql`
        INSERT INTO memberships (institution_id, user_id, role_id)
        VALUES (${B.institutionId}, ${shared}, ${customRole})`);
    });
    const visible = await withUser(app.db, shared, (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM roles WHERE institution_id IS NOT NULL`,
      ),
    );
    expect(visible.map((r) => r.id)).toEqual([customRole]);
    const ownerA = await withUser(app.db, A.userId, (tx) =>
      rows(tx, sql`SELECT id FROM roles WHERE institution_id IS NOT NULL`),
    );
    expect(ownerA).toEqual([]);
    // Inside tenant A, B's custom role is invisible even to its member.
    const inA = await withTenant(
      app.db,
      { institutionId: A.institutionId, userId: shared },
      (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM roles WHERE institution_id IS NOT NULL`,
        ),
    );
    expect(inA.map((r) => r.id)).not.toContain(customRole);
  });

  it("user context alone cannot read tenant rows or write memberships", async () => {
    const branches = await withUser(app.db, shared, (tx) =>
      rows(tx, sql`SELECT id FROM branches`),
    );
    expect(branches).toEqual([]);

    await expectPgError(
      withUser(app.db, shared, (tx) =>
        tx.execute(sql`
          INSERT INTO memberships (institution_id, user_id, role_id)
          SELECT ${A.institutionId}, ${shared}, id FROM roles
          WHERE institution_id IS NULL AND key = 'owner'`),
      ),
      RLS_ERROR,
    );
  });
});

describe("invites: lookup by token hash (FR-1.4)", () => {
  const hashOf = (token: string) =>
    createHash("sha256").update(token).digest("hex");
  const inviteA = randomUUID();
  const inviteB = randomUUID();
  const tokenA = `token-a-${randomUUID()}`;
  const tokenB = `token-b-${randomUUID()}`;

  beforeAll(async () => {
    for (const [t, id, token] of [
      [A, inviteA, tokenA],
      [B, inviteB, tokenB],
    ] as const) {
      await withTenant(app.db, t, (tx) =>
        tx.execute(sql`
          INSERT INTO invites (id, institution_id, email, role_id, invited_by,
                               expires_at, token_hash)
          SELECT ${id}, ${t.institutionId}, ${`new-${id}@example.test`}, r.id,
                 ${t.userId}, now() + interval '7 days', ${hashOf(token)}
          FROM roles r WHERE r.institution_id IS NULL AND r.key = 'student'`),
      );
    }
  });

  it("the hash of a held token reveals exactly that invite", async () => {
    const found = await withLookup(app.db, hashOf(tokenA), (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM invites`),
    );
    expect(found.map((r) => r.id)).toEqual([inviteA]);
  });

  it("an unknown hash, a user context or no context reveals nothing", async () => {
    const unknown = await withLookup(app.db, hashOf("guess"), (tx) =>
      rows(tx, sql`SELECT id FROM invites`),
    );
    expect(unknown).toEqual([]);
    const asUser = await withUser(app.db, A.userId, (tx) =>
      rows(tx, sql`SELECT id FROM invites`),
    );
    expect(asUser).toEqual([]);
    const none = await app.db.transaction((tx) =>
      rows(tx, sql`SELECT id FROM invites`),
    );
    expect(none).toEqual([]);
  });

  it("a lookup cannot change the invite (writes need the tenant)", async () => {
    const updated = await withLookup(app.db, hashOf(tokenA), (tx) =>
      rows(
        tx,
        sql`UPDATE invites SET accepted_at = now() WHERE id = ${inviteA} RETURNING id`,
      ),
    );
    expect(updated).toEqual([]);
    const stillOpen = await admin.query(
      `SELECT accepted_at FROM invites WHERE id = $1`,
      [inviteA],
    );
    expect(stillOpen.rows[0]?.accepted_at).toBeNull();
  });

  it("tenants only see their own invites", async () => {
    const inA = await withTenant(app.db, A, (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM invites`),
    );
    expect(inA.map((r) => r.id)).toEqual([inviteA]);
    const fromB = await withTenant(app.db, B, (tx) =>
      rows(
        tx,
        sql`UPDATE invites SET email = 'x@example.test' WHERE id = ${inviteA} RETURNING id`,
      ),
    );
    expect(fromB).toEqual([]);
  });
});

describe("system roles and the permission catalog are read-only", () => {
  it("system roles cannot be updated or deleted from a tenant", async () => {
    const updated = await withTenant(app.db, A, (tx) =>
      tx.execute(sql`UPDATE roles SET name = 'x' WHERE institution_id IS NULL`),
    );
    expect(updated.rowCount).toBe(0);
    const deleted = await withTenant(app.db, A, (tx) =>
      tx.execute(
        sql`DELETE FROM role_permissions WHERE institution_id IS NULL`,
      ),
    );
    expect(deleted.rowCount).toBe(0);
  });

  it("new system rows cannot be inserted", async () => {
    await expectPgError(
      withTenant(app.db, A, (tx) =>
        tx.execute(
          sql`INSERT INTO roles (institution_id, key, name, is_system) VALUES (NULL, 'root', 'Root', true)`,
        ),
      ),
      RLS_ERROR,
    );
  });

  it("a tenant cannot attach a permission to a system role", async () => {
    await expectPgError(
      withTenant(app.db, A, (tx) =>
        tx.execute(sql`
          INSERT INTO role_permissions (role_id, permission_key, institution_id)
          SELECT id, 'audit:read', ${A.institutionId} FROM roles
          WHERE institution_id IS NULL AND key = 'student'`),
      ),
      /role_permissions_role_fk/,
    );
  });

  it("the app role cannot change the permission catalog or truncate", async () => {
    await expect(
      app.pool.query(`INSERT INTO permissions (key) VALUES ('root:all')`),
    ).rejects.toThrow(/permission denied/i);
    await expect(app.pool.query(`DELETE FROM permissions`)).rejects.toThrow(
      /permission denied/i,
    );
    await expect(app.pool.query(`TRUNCATE memberships`)).rejects.toThrow(
      /permission denied/i,
    );
  });
});

describe("seed matches @learnloop/shared", () => {
  it("permission catalog equals PERMISSIONS", async () => {
    const result = await admin.query<{ key: string }>(
      `SELECT key FROM permissions ORDER BY key`,
    );
    expect(result.rows.map((r) => r.key)).toEqual([...PERMISSIONS].sort());
  });

  it("system role permissions equal ROLE_PERMISSIONS", async () => {
    const result = await admin.query<{ role: string; key: string }>(
      `SELECT r.key AS role, rp.permission_key AS key
       FROM roles r JOIN role_permissions rp ON rp.role_id = r.id
       WHERE r.institution_id IS NULL`,
    );
    const actual: Record<string, string[]> = {};
    for (const row of result.rows) (actual[row.role] ??= []).push(row.key);

    const expected: Record<string, string[]> = {};
    for (const role of SYSTEM_ROLES) {
      expected[role] = [...ROLE_PERMISSIONS[role]].sort();
      actual[role] = (actual[role] ?? []).sort();
    }
    expect(actual).toEqual(expected);
  });
});

describe("catalog scan", () => {
  // Tenant tables whose institution_id may be NULL (seeded system rows).
  const NULLABLE_TENANT_COLUMN = new Set(["roles", "role_permissions"]);

  it("every table with institution_id (and institutions) has forced RLS, a policy and a leading index", async () => {
    const tables = await admin.query<{
      table: string;
      rls: boolean;
      forced: boolean;
      nullable: boolean;
      policies: number;
      leading_index: boolean;
    }>(`
      SELECT c.relname AS table,
             c.relrowsecurity AS rls,
             c.relforcerowsecurity AS forced,
             NOT a.attnotnull AS nullable,
             (SELECT count(*)::int FROM pg_policies p
               WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies,
             EXISTS (SELECT 1 FROM pg_index i
               WHERE i.indrelid = c.oid AND i.indkey[0] = a.attnum) AS leading_index
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND NOT a.attisdropped
        AND a.attname = CASE WHEN c.relname = 'institutions' THEN 'id' ELSE 'institution_id' END
      WHERE c.relkind IN ('r', 'p')
      ORDER BY c.relname`);

    expect(tables.rows.length).toBeGreaterThanOrEqual(5);
    for (const t of tables.rows) {
      expect(t.rls, `${t.table}: RLS enabled`).toBe(true);
      expect(t.forced, `${t.table}: RLS forced`).toBe(true);
      expect(t.policies, `${t.table}: has policies`).toBeGreaterThan(0);
      expect(t.leading_index, `${t.table}: index leads with tenant key`).toBe(
        true,
      );
      if (!NULLABLE_TENANT_COLUMN.has(t.table)) {
        expect(t.nullable, `${t.table}: institution_id NOT NULL`).toBe(false);
      }
    }
  });

  it("every policy declared in the Drizzle schema exists in the database", async () => {
    const declared: string[] = [];
    for (const value of Object.values(schema)) {
      if (!is(value, PgTable)) continue; // enums and SQL fragments
      const config = getTableConfig(value);
      for (const policy of config.policies ?? []) {
        declared.push(`${config.name}.${policy.name}`);
      }
    }
    expect(declared.length).toBeGreaterThan(0);

    const actual = await admin.query<{ name: string }>(
      `SELECT tablename || '.' || policyname AS name FROM pg_policies WHERE schemaname = 'public'`,
    );
    expect(actual.rows.map((r) => r.name).sort()).toEqual(declared.sort());
  });
});
