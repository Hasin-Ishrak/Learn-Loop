import { startPostgres } from "./postgres.js";
import { startRedis } from "./redis.js";

export interface IntegrationEnvironmentOptions {
  postgres?: boolean;
  redis?: boolean;
}

export interface IntegrationEnvironment {
  /** Set these on process.env in a Vitest globalSetup file. */
  vars: Record<string, string>;
  stop(): Promise<void>;
}

/**
 * Framework-free helper used by each package's Vitest globalSetup.
 *
 * We use globalSetup (not per-file beforeAll) so containers start once per
 * test run instead of once per file. No Vitest imports live in this package,
 * so any test runner or package can use these helpers.
 */
export async function startIntegrationEnvironment(
  options: IntegrationEnvironmentOptions,
): Promise<IntegrationEnvironment> {
  const vars: Record<string, string> = {};
  const stops: Array<() => Promise<void>> = [];

  try {
    if (options.postgres) {
      const postgres = await startPostgres();
      vars.TEST_POSTGRES_ADMIN_URL = postgres.adminUrl;
      vars.TEST_POSTGRES_OWNER_URL = postgres.ownerUrl;
      vars.TEST_POSTGRES_APP_URL = postgres.appUrl;
      stops.push(postgres.stop);
    }
    if (options.redis) {
      const redis = await startRedis();
      vars.TEST_REDIS_URL = redis.url;
      stops.push(redis.stop);
    }
  } catch (error) {
    for (const stop of stops.reverse()) await stop();
    throw error;
  }

  return {
    vars,
    stop: async () => {
      for (const stop of stops.reverse()) await stop();
    },
  };
}
