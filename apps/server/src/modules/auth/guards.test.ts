import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ClsServiceManager } from "nestjs-cls";
import { describe, expect, it } from "vitest";

import { ConfigService } from "../../common/config/config.module.js";
import { parseEnv } from "../../common/config/env.js";
import { ProblemException } from "../../common/errors/problem.js";
import { getTenantContext } from "../../common/tenancy/tenant-context.js";
import type { PermissionKey } from "@learnloop/shared";

import type { PermissionService } from "../iam/permission.service.js";
import {
  ACCESS_POLICY_KEY,
  REQUIRED_PERMISSIONS_KEY,
  type AccessPolicy,
} from "./access-policy.js";
import { AuthGuard } from "./auth.guard.js";
import { CsrfGuard } from "./csrf.guard.js";
import { TokenService } from "./token.service.js";
import type { UsersService } from "./users.service.js";

const env = parseEnv({
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: "unit-test-secret-unit-test-secret-0001",
  OTP_PEPPER: "test-otp-pepper-test-otp-pepper-000001",
  ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
  WEB_ORIGIN: "http://localhost:5173",
});
const config = new ConfigService(env);
const tokens = new TokenService(config);
const cls = ClsServiceManager.getClsService();
const USER = "6f1c2a7e-2c1b-4b9e-9d55-1b0f8a3c2d10";
const INST = "0b6c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";

function contextFor(
  policy: AccessPolicy | undefined,
  headers: Record<string, string> = {},
  required?: PermissionKey[],
): ExecutionContext {
  const handler = () => undefined;
  if (policy) Reflect.defineMetadata(ACCESS_POLICY_KEY, policy, handler);
  if (required) {
    Reflect.defineMetadata(REQUIRED_PERMISSIONS_KEY, required, handler);
  }
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const req = {
    method: "GET",
    path: "/x",
    get: (name: string) => lower[name.toLowerCase()],
  };
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function guardWith(isAdmin: boolean, held: PermissionKey[] = []) {
  const users = {
    isActivePlatformAdmin: async () => isAdmin,
  } as unknown as UsersService;
  const permissions = {
    hasAll: async (
      _user: string,
      _inst: string,
      required: readonly PermissionKey[],
    ) => required.every((k) => held.includes(k)),
  } as unknown as PermissionService;
  return new AuthGuard(new Reflector(), tokens, users, cls, permissions);
}

async function statusOf(work: Promise<unknown>): Promise<number | "ok"> {
  try {
    await work;
    return "ok";
  } catch (error) {
    return (error as ProblemException).getStatus();
  }
}

describe("AuthGuard (deny by default)", () => {
  it("denies a route without an access policy, even with a valid token", async () => {
    const token = await tokens.signAccess({
      userId: USER,
      institutionId: null,
    });
    const result = await cls.run(() =>
      statusOf(
        guardWith(true).canActivate(
          contextFor(undefined, { authorization: `Bearer ${token}` }),
        ),
      ),
    );
    expect(result).toBe(403);
  });

  it("allows @Public without a token", async () => {
    await expect(
      guardWith(false).canActivate(contextFor("public")),
    ).resolves.toBe(true);
  });

  it("requires a valid Bearer token for @Authenticated", async () => {
    expect(
      await statusOf(guardWith(false).canActivate(contextFor("authenticated"))),
    ).toBe(401);
    expect(
      await statusOf(
        guardWith(false).canActivate(
          contextFor("authenticated", { authorization: "Bearer not-a-jwt" }),
        ),
      ),
    ).toBe(401);
  });

  it("sets the tenant context from the verified token", async () => {
    const token = await tokens.signAccess({
      userId: USER,
      institutionId: null,
    });
    await cls.run(async () => {
      await guardWith(false).canActivate(
        contextFor("authenticated", { authorization: `Bearer ${token}` }),
      );
      expect(getTenantContext(cls)).toEqual({
        userId: USER,
        institutionId: null,
        impersonatorId: null,
      });
    });
  });

  it("@PlatformAdmin refuses a non-admin and allows an admin", async () => {
    const token = await tokens.signAccess({
      userId: USER,
      institutionId: null,
    });
    const headers = { authorization: `Bearer ${token}` };
    await cls.run(async () => {
      expect(
        await statusOf(
          guardWith(false).canActivate(contextFor("platform-admin", headers)),
        ),
      ).toBe(403);
      expect(
        await statusOf(
          guardWith(true).canActivate(contextFor("platform-admin", headers)),
        ),
      ).toBe("ok");
    });
  });
});

describe("AuthGuard @RequirePermission (RBAC)", () => {
  async function run(
    institutionId: string | null,
    held: PermissionKey[],
    required: PermissionKey[],
  ) {
    const token = await tokens.signAccess({ userId: USER, institutionId });
    return cls.run(() =>
      statusOf(
        guardWith(false, held).canActivate(
          contextFor(
            "permission",
            { authorization: `Bearer ${token}` },
            required,
          ),
        ),
      ),
    );
  }

  it("allows when every required key is held in the active institution", async () => {
    expect(
      await run(INST, ["institution:manage"], ["institution:manage"]),
    ).toBe("ok");
  });

  it("denies when a required key is missing", async () => {
    expect(await run(INST, ["user:invite"], ["institution:manage"])).toBe(403);
    expect(
      await run(INST, ["user:invite"], ["user:invite", "member:manage"]),
    ).toBe(403);
  });

  it("denies without an active institution, even holding the key elsewhere", async () => {
    expect(
      await run(null, ["institution:manage"], ["institution:manage"]),
    ).toBe(403);
  });

  it("denies an empty requirement list (never an implicit allow)", async () => {
    expect(await run(INST, ["institution:manage"], [])).toBe(403);
  });

  it("still requires a valid token", async () => {
    expect(
      await statusOf(
        guardWith(false, ["institution:manage"]).canActivate(
          contextFor("permission", {}, ["institution:manage"]),
        ),
      ),
    ).toBe(401);
  });
});

describe("CsrfGuard (spec 14.1)", () => {
  const guard = new CsrfGuard(config);
  const check = (headers: Record<string, string>) =>
    statusOf(
      Promise.resolve().then(() =>
        guard.canActivate(contextFor("public", headers)),
      ),
    );

  it("accepts the custom header from the allowed origin", async () => {
    expect(
      await check({ "x-csrf": "1", origin: "http://localhost:5173" }),
    ).toBe("ok");
  });

  it("rejects a missing header, a wrong origin, or no origin", async () => {
    expect(await check({ origin: "http://localhost:5173" })).toBe(403);
    expect(await check({ "x-csrf": "1", origin: "https://evil.example" })).toBe(
      403,
    );
    expect(await check({ "x-csrf": "1" })).toBe(403);
  });
});
