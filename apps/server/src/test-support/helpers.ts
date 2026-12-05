import type { Redis } from "ioredis";

import { Clock } from "../common/clock/clock.js";

/**
 * Small helpers shared by the `*.int.test.ts` files (never built: excluded
 * in tsconfig.build.json).
 */

/** A Testcontainers URL copied into process.env by the global setup. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing — run pnpm test:integration`);
  return value;
}

/** A clock the tests can move forward by setting `offsetMs`. */
export class TestClock extends Clock {
  offsetMs = 0;
  override now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
}

/**
 * Rate-limit windows are shared by every request from 127.0.0.1; tests call
 * this in `beforeEach` so they start with empty counters.
 */
export async function flushRateLimits(redis: Redis): Promise<void> {
  const keys = await redis.keys("rl:*");
  if (keys.length > 0) await redis.del(...keys);
}

/** The value of cookie `name` from Set-Cookie (undefined if absent or cleared). */
export function cookieValue(
  res: { headers: Record<string, unknown> },
  name: string,
): string | undefined {
  const raw = res.headers["set-cookie"];
  const lines = ([] as string[]).concat((raw as string[] | undefined) ?? []);
  const line = lines.find((c) => c.startsWith(`${name}=`));
  const value = line?.split(";")[0]?.slice(name.length + 1);
  return value ? value : undefined;
}
