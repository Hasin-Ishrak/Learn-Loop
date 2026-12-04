import { ClsServiceManager } from "nestjs-cls";
import { beforeEach, describe, expect, it, vi } from "vitest";

const withTenant = vi.fn(async () => "tenant-result");
const withUser = vi.fn(async () => "user-result");
vi.mock("@learnloop/db", () => ({ withTenant, withUser }));

const { TenantDb, MissingTenantContextError } =
  await import("./tenant-db.service.js");
const { setTenantContext } = await import("./tenant-context.js");

const USER = "6f1c2a7e-2c1b-4b9e-9d55-1b0f8a3c2d10";
const INST = "0b6c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";

describe("TenantDb", () => {
  const cls = ClsServiceManager.getClsService();
  const database = { db: { marker: "db" } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tenantDb = new TenantDb(database as any, cls);
  const fn = async () => "unused";

  beforeEach(() => {
    withTenant.mockClear();
    withUser.mockClear();
  });

  it("refuses to run without any context", async () => {
    await cls.run(async () => {
      await expect(tenantDb.run(fn)).rejects.toThrow(MissingTenantContextError);
      await expect(tenantDb.runAsUser(fn)).rejects.toThrow(
        MissingTenantContextError,
      );
    });
    expect(withTenant).not.toHaveBeenCalled();
    expect(withUser).not.toHaveBeenCalled();
  });

  it("refuses tenant queries when no institution is active", async () => {
    await cls.run(async () => {
      setTenantContext(cls, {
        userId: USER,
        institutionId: null,
        impersonatorId: null,
      });
      await expect(tenantDb.run(fn)).rejects.toThrow(/active institution/);
      await expect(tenantDb.runAsUser(fn)).resolves.toBe("user-result");
    });
    expect(withTenant).not.toHaveBeenCalled();
    expect(withUser).toHaveBeenCalledWith(database.db, USER, fn);
  });

  it("passes the CLS context to withTenant", async () => {
    await cls.run(async () => {
      setTenantContext(cls, {
        userId: USER,
        institutionId: INST,
        impersonatorId: null,
      });
      await expect(tenantDb.run(fn)).resolves.toBe("tenant-result");
    });
    expect(withTenant).toHaveBeenCalledWith(
      database.db,
      { institutionId: INST, userId: USER },
      fn,
    );
  });

  it("outside a CLS scope behaves as no context", async () => {
    await expect(tenantDb.run(fn)).rejects.toThrow(MissingTenantContextError);
  });
});
