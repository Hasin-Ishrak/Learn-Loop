import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { Wait } from "testcontainers";

import { TEST_CREDENTIALS as C } from "./credentials.js";
import { MIGRATIONS_FOLDER } from "./paths.js";

export interface PostgresTestInstance {
  /** Superuser connection to learnloop_test (used only by test setup). */
  adminUrl: string;
  /** Schema-owner connection used to apply migrations. */
  ownerUrl: string;
  /** Least-privilege runtime connection. */
  appUrl: string;
  stop(): Promise<void>;
}

function dockerError(action: string, error: unknown): Error {
  return new Error(
    `${action} failed. Docker must be running for integration tests ` +
      `(Testcontainers could not start a container). ` +
      `Original error: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
}

function urlFor(
  base: string,
  user: string,
  password: string,
  database: string,
): string {
  const url = new URL(base);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * Starts a disposable pgvector/pgvector:pg16 database with the same two-role
 * model as infra/postgres/init/*.sql, then applies the real Drizzle migrations.
 *
 * The extension/privilege SQL below is DUPLICATED from the dev init scripts:
 *   - infra/postgres/init/02-extensions.sh
 *   - infra/postgres/init/03-privileges.sh
 * Keep both copies in sync (see AGENTS.md).
 */
export async function startPostgres(): Promise<PostgresTestInstance> {
  const container = new PostgreSqlContainer("pgvector/pgvector:pg16")
    .withDatabase("postgres")
    .withUsername(C.adminUser)
    .withPassword(C.adminPassword)
    // The pgvector image has no HEALTHCHECK, so use the classic ready log line.
    .withWaitStrategy(
      Wait.forAll([
        Wait.forLogMessage(/database system is ready to accept connections/, 2),
        Wait.forListeningPorts(),
      ]),
    );

  let started;
  try {
    started = await container.start();
  } catch (error) {
    throw dockerError("Starting the Postgres test container", error);
  }

  const bootstrapUrl = started.getConnectionUri();
  const adminUrl = urlFor(
    bootstrapUrl,
    C.adminUser,
    C.adminPassword,
    C.database,
  );
  const ownerUrl = urlFor(bootstrapUrl, C.owner, C.ownerPassword, C.database);
  const appUrl = urlFor(bootstrapUrl, C.app, C.appPassword, C.database);

  try {
    // (a) Roles. The app role mirrors the dev role: no DDL, no RLS bypass.
    const bootstrap = new Pool({ connectionString: bootstrapUrl, max: 1 });
    try {
      await bootstrap.query(
        `CREATE ROLE ${C.owner} LOGIN PASSWORD '${C.ownerPassword}'`,
      );
      await bootstrap.query(
        `CREATE ROLE ${C.app} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB ` +
          `NOCREATEROLE PASSWORD '${C.appPassword}'`,
      );
      // (b) Test database, owned by the migration role.
      await bootstrap.query(`CREATE DATABASE ${C.database} OWNER ${C.owner}`);
    } finally {
      await bootstrap.end();
    }

    // (c) Extensions + privileges. Superuser is required for `vector`.
    const admin = new Pool({ connectionString: adminUrl, max: 1 });
    try {
      await admin.query(`
        CREATE EXTENSION IF NOT EXISTS vector;
        CREATE EXTENSION IF NOT EXISTS pg_trgm;
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
      `);
      await admin.query(`
        ALTER SCHEMA public OWNER TO ${C.owner};
        REVOKE CREATE ON SCHEMA public FROM PUBLIC;
        REVOKE ALL ON DATABASE ${C.database} FROM PUBLIC;
        GRANT CONNECT ON DATABASE ${C.database} TO ${C.app};
        GRANT USAGE ON SCHEMA public TO ${C.app};
        ALTER DEFAULT PRIVILEGES FOR ROLE ${C.owner} IN SCHEMA public
          GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${C.app};
        ALTER DEFAULT PRIVILEGES FOR ROLE ${C.owner} IN SCHEMA public
          GRANT USAGE, SELECT ON SEQUENCES TO ${C.app};
      `);
    } finally {
      await admin.end();
    }

    // (d) Real Drizzle migrations as the owner (no drizzle-kit shell-out).
    const owner = new Pool({ connectionString: ownerUrl, max: 1 });
    try {
      await migrate(drizzle(owner), { migrationsFolder: MIGRATIONS_FOLDER });
    } finally {
      await owner.end();
    }
  } catch (error) {
    await started.stop();
    throw error;
  }

  // (e) Ryuk (Testcontainers' reaper) stays enabled — never disabled here.
  return {
    adminUrl,
    ownerUrl,
    appUrl,
    stop: async () => {
      await started.stop();
    },
  };
}
