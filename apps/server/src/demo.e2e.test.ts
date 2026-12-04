import "reflect-metadata";
import { HttpStatus } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "./app.module.js";
import { DatabaseService } from "./common/database/database.service.js";
import { RedisService } from "./common/redis/redis.service.js";
import { getQueueToken } from "@nestjs/bullmq";
import { QUEUE_NAMES } from "@learnloop/shared";
import { parseEnv } from "./common/config/env.js";
import { configureApp } from "./common/http/configure-app.js";
import { TokenService } from "./modules/auth/token.service.js";
import { UsersService } from "./modules/auth/users.service.js";

const testEnv = parseEnv({
  // production disables Bull Board, which requires a real BullMQ queue;
  // this test fakes the queue, so Bull Board must stay off here.
  NODE_ENV: "production",
  LOG_LEVEL: "silent",
  DATABASE_URL:
    "postgresql://learnloop_app:learnloop_app_dev@localhost:5432/learnloop",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: "e2e-test-secret-e2e-test-secret-000001",
  OTP_PEPPER: "test-otp-pepper-test-otp-pepper-000001",
  ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
});

const ADMIN = "6f1c2a7e-2c1b-4b9e-9d55-1b0f8a3c2d10";
const MEMBER = "0b6c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";

describe("POST /demo/ping", () => {
  let app: INestApplication;
  let adminToken: string;
  let memberToken: string;
  const addMock = vi.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(testEnv)],
    })
      .overrideProvider(DatabaseService)
      .useValue({
        pool: { query: () => Promise.resolve(), end: () => Promise.resolve() },
      })
      .overrideProvider(RedisService)
      .useValue({
        ping: () => Promise.resolve("PONG"),
        quit: () => Promise.resolve(),
      })
      .overrideProvider(getQueueToken(QUEUE_NAMES.demo))
      .useValue({ add: addMock })
      .overrideProvider(UsersService)
      .useValue({ isActivePlatformAdmin: async (id: string) => id === ADMIN })
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app, testEnv);
    await app.init();
    const tokens = app.get(TokenService);
    adminToken = await tokens.signAccess({
      userId: ADMIN,
      institutionId: null,
    });
    memberToken = await tokens.signAccess({
      userId: MEMBER,
      institutionId: null,
    });
  });

  afterAll(async () => app.close());

  it("returns 202 and calls add with correct data + jobId", async () => {
    addMock.mockReset();
    addMock.mockResolvedValue({ id: "job-42" });

    const res = await request(app.getHttpServer())
      .post("/demo/ping")
      .set("authorization", `Bearer ${adminToken}`)
      .set("x-request-id", "corr-123")
      .send({ message: "hello", jobKey: "key-1" })
      .expect(HttpStatus.ACCEPTED);

    expect(res.body).toEqual({ jobId: "job-42", queue: "demo" });
    expect(addMock).toHaveBeenCalledWith(
      "ping",
      expect.objectContaining({ message: "hello", correlationId: "corr-123" }),
      { jobId: "key-1" },
    );
  });

  it("returns 400 problem details for empty message", async () => {
    const res = await request(app.getHttpServer())
      .post("/demo/ping")
      .set("authorization", `Bearer ${adminToken}`)
      .send({ message: "" })
      .expect(HttpStatus.BAD_REQUEST);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({
      type: "about:blank",
      title: "Validation failed",
      status: 400,
      errors: [{ path: "message" }],
    });
  });

  it("is locked to platform admins (401 without token, 403 for others)", async () => {
    addMock.mockReset();
    await request(app.getHttpServer())
      .post("/demo/ping")
      .send({ message: "hello" })
      .expect(HttpStatus.UNAUTHORIZED);
    await request(app.getHttpServer())
      .post("/demo/ping")
      .set("authorization", `Bearer ${memberToken}`)
      .send({ message: "hello" })
      .expect(HttpStatus.FORBIDDEN);
    expect(addMock).not.toHaveBeenCalled();
  });
});
