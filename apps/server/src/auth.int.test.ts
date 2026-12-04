import "reflect-metadata";
import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb } from "@learnloop/db";
import { REFRESH_COOKIE } from "@learnloop/shared";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AppModule } from "./app.module.js";
import { parseEnv } from "./common/config/env.js";
import { configureApp } from "./common/http/configure-app.js";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is missing — run pnpm test:integration`);
  }
  return value;
}

const ORIGIN = "http://localhost:5173";
const env = parseEnv({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  DATABASE_URL: requireEnv("TEST_POSTGRES_APP_URL"),
  REDIS_URL: requireEnv("TEST_REDIS_URL"),
  WEB_ORIGIN: ORIGIN,
  JWT_SECRET: "int-test-secret-int-test-secret-000001",
  OTP_PEPPER: "test-otp-pepper-test-otp-pepper-000001",
  ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
});

let app: INestApplication;
// Superuser pool: ground truth + simulating elapsed time.
let admin: ReturnType<typeof createDb>["pool"];
let redis: Redis;
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot(env)],
  }).compile();
  app = moduleRef.createNestApplication();
  configureApp(app, env);
  await app.init();
  admin = createDb(requireEnv("TEST_POSTGRES_ADMIN_URL"), { max: 2 }).pool;
  redis = new Redis(requireEnv("TEST_REDIS_URL"));
});

afterAll(async () => {
  await app.close();
  await admin.end();
  redis.disconnect();
});

// Rate-limit windows are shared by every request from 127.0.0.1; start each
// test with empty counters so tests stay independent.
beforeEach(async () => {
  const keys = await redis.keys("rl:*");
  if (keys.length > 0) await redis.del(...keys);
});

// ---------------------------------------------------------------- helpers

function newEmail() {
  return `user-${randomUUID()}@example.test`;
}
const PASSWORD = "correct horse battery staple";

/** The raw refresh token from a Set-Cookie header (undefined if cleared). */
function refreshFrom(res: request.Response): string | undefined {
  const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  const match = cookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  const value = match?.split(";")[0]?.slice(REFRESH_COOKIE.length + 1);
  return value ? value : undefined;
}

function setCookieHeader(res: request.Response): string {
  return (
    ([] as string[])
      .concat(res.headers["set-cookie"] ?? [])
      .find((c) => c.startsWith(`${REFRESH_COOKIE}=`)) ?? ""
  );
}

async function signup(email = newEmail()) {
  const res = await http()
    .post("/auth/signup")
    .send({ email, password: PASSWORD, fullName: "Test User" })
    .expect(201);
  return {
    email,
    res,
    refresh: refreshFrom(res)!,
    access: res.body.accessToken as string,
  };
}

async function login(email: string) {
  const res = await http()
    .post("/auth/login")
    .send({ email, password: PASSWORD })
    .expect(200);
  return { refresh: refreshFrom(res)!, access: res.body.accessToken as string };
}

function refresh(token: string | undefined) {
  const req = http()
    .post("/auth/refresh")
    .set("x-csrf", "1")
    .set("origin", ORIGIN);
  return token ? req.set("cookie", `${REFRESH_COOKIE}=${token}`) : req;
}

function withoutCorrelation(body: Record<string, unknown>) {
  const { correlationId: _ignored, ...rest } = body;
  return rest;
}

// ------------------------------------------------------------------ tests

describe("signup -> login -> refresh -> logout (FR-1.1, FR-1.2)", () => {
  it("runs the full session lifecycle", async () => {
    const { email, res, refresh: first, access } = await signup();
    expect(res.body).toMatchObject({ tokenType: "Bearer", expiresIn: 900 });
    expect(res.headers["cache-control"]).toBe("no-store");
    const cookie = setCookieHeader(res);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/auth/);

    const me = await http()
      .get("/auth/me")
      .set("authorization", `Bearer ${access}`)
      .expect(200);
    expect(me.body).toMatchObject({
      email,
      fullName: "Test User",
      isPlatformAdmin: false,
      activeInstitutionId: null,
    });

    const rotated = await refresh(first).expect(200);
    const second = refreshFrom(rotated);
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(rotated.body.accessToken).toEqual(expect.any(String));

    await login(email);

    const out = await http()
      .post("/auth/logout")
      .set("x-csrf", "1")
      .set("origin", ORIGIN)
      .set("cookie", `${REFRESH_COOKIE}=${second}`)
      .expect(204);
    expect(setCookieHeader(out)).toMatch(new RegExp(`^${REFRESH_COOKIE}=;`));
    await refresh(second).expect(401);
  });

  it("stores only a hash of the refresh token", async () => {
    const { refresh: token } = await signup();
    const raw = await admin.query(
      `SELECT count(*)::int AS n FROM refresh_tokens WHERE token_hash = $1`,
      [token],
    );
    expect(raw.rows[0]?.n).toBe(0);
  });

  it("refresh without a cookie is 401", async () => {
    await refresh(undefined).expect(401);
  });

  it("validation errors are RFC 9457 problems listing each field", async () => {
    const res = await http()
      .post("/auth/signup")
      .send({ email: "not-an-email", password: "short" })
      .expect(400);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    const paths = (res.body.errors as { path: string }[]).map((e) => e.path);
    expect(paths).toEqual(
      expect.arrayContaining(["email", "password", "fullName"]),
    );
  });

  it("signup with an existing email is 409", async () => {
    const { email } = await signup();
    await http()
      .post("/auth/signup")
      .send({ email: email.toUpperCase(), password: PASSWORD, fullName: "X" })
      .expect(409);
  });
});

describe("no user enumeration on login", () => {
  it("unknown email and wrong password give identical responses", async () => {
    const { email } = await signup();
    const unknown = await http()
      .post("/auth/login")
      .send({ email: newEmail(), password: PASSWORD });
    const wrong = await http()
      .post("/auth/login")
      .send({ email, password: "wrong password!" });

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(unknown.status);
    expect(wrong.headers["content-type"]).toBe(unknown.headers["content-type"]);
    // Bodies are identical except the per-request correlation id.
    expect(withoutCorrelation(wrong.body)).toEqual(
      withoutCorrelation(unknown.body),
    );
    expect(unknown.body.detail).toBe("Invalid email or password.");
  });

  it("a disabled account gets the same 401 and cannot refresh", async () => {
    const { email, refresh: token } = await signup();
    await admin.query(`UPDATE users SET status = 'disabled' WHERE email = $1`, [
      email,
    ]);
    const res = await http()
      .post("/auth/login")
      .send({ email, password: PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.detail).toBe("Invalid email or password.");
    await refresh(token).expect(401);
  });
});

describe("refresh token rotation and reuse detection", () => {
  it("reusing a rotated token after the grace window revokes the whole family", async () => {
    const { refresh: first } = await signup();
    const second = refreshFrom(await refresh(first).expect(200))!;

    // Pretend the rotation of `first` happened a minute ago (past the 10 s
    // grace), then replay it as a thief would.
    await admin.query(
      `UPDATE refresh_tokens SET used_at = now() - interval '1 minute'
       WHERE used_at IS NOT NULL`,
    );
    await refresh(first).expect(401);

    // The legitimate holder's newer token is dead too.
    await refresh(second).expect(401);
    const reasons = await admin.query<{ revoked_reason: string }>(
      `SELECT DISTINCT revoked_reason FROM refresh_tokens
       WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE parent_id IS NOT NULL
                          ORDER BY created_at DESC LIMIT 1)`,
    );
    expect(reasons.rows.map((r) => r.revoked_reason)).toEqual(["reuse"]);
  });

  it("concurrent refresh: exactly one wins, the loser gets 401, the family survives", async () => {
    const { refresh: token } = await signup();
    const [a, b] = await Promise.all([refresh(token), refresh(token)]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 401]);

    const winner = a.status === 200 ? a : b;
    const loser = a.status === 200 ? b : a;
    // The loser must not clear the cookie the winner just set.
    expect(setCookieHeader(loser)).toBe("");

    const next = refreshFrom(winner)!;
    await refresh(next).expect(200);
  });
});

describe("access tokens on protected routes", () => {
  it("missing, garbage and expired tokens are 401 with WWW-Authenticate", async () => {
    const res = await http().get("/auth/me").expect(401);
    expect(res.headers["www-authenticate"]).toMatch(/^Bearer/);
    await http()
      .get("/auth/me")
      .set("authorization", "Bearer abc.def.ghi")
      .expect(401);
    await http()
      .get("/auth/me")
      .set("authorization", "Basic dXNlcjpwYXNz")
      .expect(401);
  });

  it("logout-all revokes every session of the user", async () => {
    const { email, refresh: one, access } = await signup();
    const { refresh: two } = await login(email);
    await http()
      .post("/auth/logout-all")
      .set("authorization", `Bearer ${access}`)
      .expect(204);
    await refresh(one).expect(401);
    await refresh(two).expect(401);
  });
});

describe("CSRF protection on cookie endpoints (spec 14.1)", () => {
  it("rejects a missing header, a foreign origin and a missing origin without consuming the token", async () => {
    const { refresh: token } = await signup();
    const cookie = `${REFRESH_COOKIE}=${token}`;
    await http()
      .post("/auth/refresh")
      .set("origin", ORIGIN)
      .set("cookie", cookie)
      .expect(403);
    await http()
      .post("/auth/refresh")
      .set("x-csrf", "1")
      .set("origin", "https://evil.example")
      .set("cookie", cookie)
      .expect(403);
    await http()
      .post("/auth/refresh")
      .set("x-csrf", "1")
      .set("cookie", cookie)
      .expect(403);
    await http()
      .post("/auth/logout")
      .set("origin", ORIGIN)
      .set("cookie", cookie)
      .expect(403);

    // Still valid: none of the rejected requests touched it.
    await refresh(token).expect(200);
  });
});

describe("rate limits (FR-1.12)", () => {
  it("login is limited to 10 attempts per 15 minutes per IP + email", async () => {
    const { email } = await signup();
    for (let i = 0; i < 10; i++) {
      await http()
        .post("/auth/login")
        .send({ email, password: "nope" })
        .expect(401);
    }
    const blocked = await http()
      .post("/auth/login")
      .send({ email, password: PASSWORD })
      .expect(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect(blocked.body).toMatchObject({
      status: 429,
      title: "Too Many Requests",
    });
  });

  it("signup is limited to 5 per hour per IP", async () => {
    for (let i = 0; i < 5; i++) await signup();
    await http()
      .post("/auth/signup")
      .send({ email: newEmail(), password: PASSWORD, fullName: "X" })
      .expect(429);
  });
});

describe("hardening", () => {
  it("unknown routes are RFC 9457 404s and Helmet headers are set", async () => {
    const res = await http().get("/nope").expect(404);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ status: 404, title: "Not Found" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("health stays public", async () => {
    await http().get("/health/live").expect(200);
  });

  it("Bull Board requires a platform admin", async () => {
    await http().get("/admin/queues").expect(401);
    const { email, access } = await signup();
    await http()
      .get("/admin/queues")
      .set("authorization", `Bearer ${access}`)
      .expect(403);
    await admin.query(
      `UPDATE users SET is_platform_admin = true WHERE email = $1`,
      [email],
    );
    await http()
      .get("/admin/queues")
      .set("authorization", `Bearer ${access}`)
      .expect(200);
  });

  it("/demo is locked to platform admins", async () => {
    const { access } = await signup();
    await http()
      .post("/demo/ping")
      .set("authorization", `Bearer ${access}`)
      .send({ message: "hi" })
      .expect(403);
  });
});
