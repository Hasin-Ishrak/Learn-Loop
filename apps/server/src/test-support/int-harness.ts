import "reflect-metadata";
import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";
import { createDb } from "@learnloop/db";
import { Redis } from "ioredis";
import request from "supertest";

import { AppModule } from "../app.module.js";
import { parseEnv, type Env } from "../common/config/env.js";
import { configureApp } from "../common/http/configure-app.js";
import { TokenService } from "../modules/auth/token.service.js";

/**
 * Integration-test harness (never built: excluded in tsconfig.build.json).
 * Boots the real API against the Testcontainers Postgres + Redis and seeds
 * users, institutions and memberships directly as the superuser, so tests
 * that are not about signup or invites stay fast and free of rate limits.
 */

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing — run pnpm test:integration`);
  return value;
}

export const ORIGIN = "http://localhost:5173";

export function integrationEnv(extra: Record<string, string> = {}): Env {
  return parseEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: requireEnv("TEST_POSTGRES_APP_URL"),
    REDIS_URL: requireEnv("TEST_REDIS_URL"),
    WEB_ORIGIN: ORIGIN,
    JWT_SECRET: "int-test-secret-int-test-secret-000003",
    OTP_PEPPER: "test-otp-pepper-test-otp-pepper-000001",
    ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
    ...extra,
  });
}

export interface Harness {
  env: Env;
  app: INestApplication;
  admin: ReturnType<typeof createDb>["pool"];
  redis: Redis;
  http: () => ReturnType<typeof request>;
  close: () => Promise<void>;
}

export async function startHarness(
  options: {
    /** Replace providers, e.g. the Clock: `(b) => b.overrideProvider(...)`. */
    override?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
    /** Extra env vars, e.g. the Google settings. */
    env?: Record<string, string>;
  } = {},
): Promise<Harness> {
  const env = integrationEnv(options.env);
  const builder = Test.createTestingModule({
    imports: [AppModule.forRoot(env)],
  });
  const moduleRef = await (options.override?.(builder) ?? builder).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app, env);
  await app.init();
  const admin = createDb(requireEnv("TEST_POSTGRES_ADMIN_URL"), {
    max: 2,
  }).pool;
  const redis = new Redis(requireEnv("TEST_REDIS_URL"));
  return {
    env,
    app,
    admin,
    redis,
    http: () => request(app.getHttpServer()),
    close: async () => {
      await app.close();
      await admin.end();
      redis.disconnect();
    },
  };
}

export interface Actor {
  userId: string;
  institutionId: string | null;
  token: string;
}

export async function createUser(h: Harness): Promise<string> {
  const res = await h.admin.query<{ id: string }>(
    `INSERT INTO users (email, full_name) VALUES ($1, 'Test User') RETURNING id`,
    [`user-${randomUUID()}@example.test`],
  );
  return res.rows[0]!.id;
}

export async function systemRoleId(h: Harness, key: string): Promise<string> {
  const res = await h.admin.query<{ id: string }>(
    `SELECT id FROM roles WHERE institution_id IS NULL AND key = $1`,
    [key],
  );
  return res.rows[0]!.id;
}

export async function tokenFor(
  h: Harness,
  userId: string,
  institutionId: string | null,
): Promise<string> {
  return h.app.get(TokenService).signAccess({ userId, institutionId });
}

/** Adds a membership (by role id) and returns the member's actor + id. */
export async function addMember(
  h: Harness,
  institutionId: string,
  roleId: string,
  status = "active",
): Promise<Actor & { membershipId: string }> {
  const userId = await createUser(h);
  const res = await h.admin.query<{ id: string }>(
    `INSERT INTO memberships (institution_id, user_id, role_id, status)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [institutionId, userId, roleId, status],
  );
  return {
    userId,
    institutionId,
    token: await tokenFor(h, userId, institutionId),
    membershipId: res.rows[0]!.id,
  };
}

/** A new institution with an active Owner. */
export async function createInstitution(
  h: Harness,
): Promise<{ institutionId: string; owner: Actor & { membershipId: string } }> {
  const res = await h.admin.query<{ id: string }>(
    `INSERT INTO institutions (name) VALUES ($1) RETURNING id`,
    [`School ${randomUUID()}`],
  );
  const institutionId = res.rows[0]!.id;
  const owner = await addMember(
    h,
    institutionId,
    await systemRoleId(h, "owner"),
  );
  return { institutionId, owner };
}

export const bearer = (a: { token: string }) => `Bearer ${a.token}`;
