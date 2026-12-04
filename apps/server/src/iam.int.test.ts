import "reflect-metadata";
import { randomUUID } from "node:crypto";

import { RequestMethod, type INestApplication } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { ModulesContainer, Reflector } from "@nestjs/core";
import {
  ROLE_PERMISSIONS,
  SYSTEM_ROLES,
  type PermissionKey,
} from "@learnloop/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DatabaseService } from "./common/database/database.service.js";
import { ProblemException } from "./common/errors/problem.js";
import { RedisService } from "./common/redis/redis.service.js";
import {
  ACCESS_POLICY_KEY,
  REQUIRED_PERMISSIONS_KEY,
  type AccessPolicy,
} from "./modules/auth/access-policy.js";
import {
  INVALIDATE_CHANNEL,
  PermissionService,
} from "./modules/iam/permission.service.js";
import {
  addMember,
  bearer,
  createInstitution,
  startHarness,
  systemRoleId,
  tokenFor,
  type Harness,
} from "./test-support/int-harness.js";

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => h.close());
beforeEach(async () => {
  const keys = await h.redis.keys("rl:*");
  if (keys.length > 0) await h.redis.del(...keys);
});

// ------------------------------------------------------------ route walk

interface RouteInfo {
  method: string;
  path: string;
  handler: string;
  policy: AccessPolicy | undefined;
  permissions: PermissionKey[];
}

/** Every HTTP handler Nest registered, with its access metadata. */
function discoverRoutes(app: INestApplication): RouteInfo[] {
  const reflector = new Reflector();
  const routes: RouteInfo[] = [];
  const seen = new Set<unknown>();
  for (const moduleRef of app.get(ModulesContainer).values()) {
    for (const wrapper of moduleRef.controllers.values()) {
      const controller = wrapper.metatype as
        (new (...args: never[]) => unknown) | null;
      if (!controller || seen.has(controller)) continue;
      seen.add(controller);
      const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? "");
      const proto = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === "constructor" || typeof handler !== "function") continue;
        const sub = Reflect.getMetadata(PATH_METADATA, handler) as
          string | undefined;
        if (sub === undefined) continue;
        const method = RequestMethod[
          Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod
        ] as string;
        const path = `/${base}/${sub}`.replace(/\/+/g, "/").replace(/\/$/, "");
        const targets = [handler, controller];
        routes.push({
          method,
          path: path || "/",
          handler: `${controller.name}.${name}`,
          policy: reflector.getAllAndOverride<AccessPolicy | undefined>(
            ACCESS_POLICY_KEY,
            targets,
          ),
          permissions:
            reflector.getAllAndOverride<PermissionKey[] | undefined>(
              REQUIRED_PERMISSIONS_KEY,
              targets,
            ) ?? [],
        });
      }
    }
  }
  return routes;
}

function call(route: RouteInfo, token?: string) {
  const path = route.path.replace(/:[A-Za-z]+/g, () => randomUUID());
  const verb = route.method.toLowerCase() as
    "get" | "post" | "patch" | "put" | "delete";
  const req = h.http()[verb](path);
  if (token) req.set("authorization", `Bearer ${token}`);
  return verb === "get" || verb === "delete" ? req : req.send({});
}

describe("route marking (FR-1.6, deny by default)", () => {
  it("every route declares @Public, @Authenticated, @PlatformAdmin or @RequirePermission", () => {
    const routes = discoverRoutes(h.app);
    // Guard against a vacuous pass: the walk must see the known routes.
    expect(routes.length).toBeGreaterThanOrEqual(25);
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual(
      expect.arrayContaining([
        "GET /health/ready",
        "POST /auth/login",
        "GET /members",
        "PATCH /roles/:id",
      ]),
    );
    const unmarked = routes.filter((r) => r.policy === undefined);
    expect(unmarked.map((r) => r.handler)).toEqual([]);
    const emptyPermission = routes.filter(
      (r) => r.policy === "permission" && r.permissions.length === 0,
    );
    expect(emptyPermission.map((r) => r.handler)).toEqual([]);
  });
});

// --------------------------------------------------- endpoint x role matrix

describe("endpoint x role matrix (generated from ROLE_PERMISSIONS)", () => {
  it("each system role reaches exactly the routes its keys allow", async () => {
    const routes = discoverRoutes(h.app).filter(
      (r) => r.policy === "permission",
    );
    expect(routes.length).toBeGreaterThanOrEqual(12);
    const { institutionId } = await createInstitution(h);

    const failures: string[] = [];
    for (const role of SYSTEM_ROLES) {
      const member = await addMember(
        h,
        institutionId,
        await systemRoleId(h, role),
      );
      const held = new Set<PermissionKey>(ROLE_PERMISSIONS[role]);
      for (const route of routes) {
        const allowed = route.permissions.every((k) => held.has(k));
        const res = await call(route, member.token);
        const denied = res.status === 403 || res.status === 401;
        if (allowed === denied) {
          failures.push(
            `${role} ${route.method} ${route.path}: got ${res.status}, expected ${allowed ? "allowed" : "403"}`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("permission routes need a token (401) and an active institution (403)", async () => {
    const routes = discoverRoutes(h.app).filter(
      (r) => r.policy === "permission",
    );
    const { owner } = await createInstitution(h);
    const noInstitution = await tokenFor(h, owner.userId, null);
    for (const route of routes) {
      expect((await call(route)).status, route.handler).toBe(401);
      expect((await call(route, noInstitution)).status, route.handler).toBe(
        403,
      );
    }
  });

  it("a suspended membership grants nothing", async () => {
    const { institutionId } = await createInstitution(h);
    const admin = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
      "suspended",
    );
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(admin))
      .expect(403);
  });
});

// ------------------------------------------------------- permission cache

async function suspendDirectly(membershipId: string): Promise<void> {
  // Bypasses the API, so no invalidation happens.
  await h.admin.query(
    `UPDATE memberships SET status = 'suspended' WHERE id = $1`,
    [membershipId],
  );
}

async function waitFor(check: () => Promise<boolean>, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("condition not met in time");
}

describe("permission cache (ADR 0014)", () => {
  it("serves cached permissions until the institution is invalidated", async () => {
    const { institutionId } = await createInstitution(h);
    const admin = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
    );
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(admin))
      .expect(200);
    expect(await h.redis.exists(`perm:${institutionId}:${admin.userId}`)).toBe(
      1,
    );

    await suspendDirectly(admin.membershipId);
    // Still cached: proves the check did not read the database.
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(admin))
      .expect(200);

    await h.app.get(PermissionService).invalidate(institutionId);
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(admin))
      .expect(403);
  });

  it("a Redis entry from an older version is ignored", async () => {
    const { institutionId } = await createInstitution(h);
    const admin = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
    );
    // A stale entry written under version "0" while the version is now "1".
    await h.redis.set(`perm:ver:${institutionId}`, "1");
    await h.redis.set(
      `perm:${institutionId}:${admin.userId}`,
      JSON.stringify({ v: "0", p: [], r: [] }),
    );
    const service = h.app.get(PermissionService);
    expect(
      await service.hasAll(admin.userId, institutionId, ["member:manage"]),
    ).toBe(true);
  });

  it("an invalidation reaches the in-process cache of another instance", async () => {
    const { institutionId } = await createInstitution(h);
    const admin = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
    );
    const before = Number(
      (
        (await h.redis.pubsub("NUMSUB", INVALIDATE_CHANNEL)) as [string, number]
      )[1],
    );
    const redisB = new RedisService(h.env.REDIS_URL);
    const b = new PermissionService(h.app.get(DatabaseService), redisB);
    b.onModuleInit();
    try {
      await waitFor(async () => {
        const [, n] = (await h.redis.pubsub("NUMSUB", INVALIDATE_CHANNEL)) as [
          string,
          number,
        ];
        return Number(n) > before;
      });
      await new Promise((r) => setTimeout(r, 100));
      const has = () =>
        b.hasAll(admin.userId, institutionId, ["member:manage"]);

      expect(await has()).toBe(true);
      await suspendDirectly(admin.membershipId);
      // Remove the shared entry: a "true" now can only come from B's memory.
      await h.redis.del(`perm:${institutionId}:${admin.userId}`);
      expect(await has()).toBe(true);

      // Instance A invalidates; B drops its entry via pub/sub.
      await h.app.get(PermissionService).invalidate(institutionId);
      await waitFor(async () => (await has()) === false);
    } finally {
      await b.onModuleDestroy();
      await redisB.onModuleDestroy();
    }
  });

  it("with Redis down it reads the database and never allows by default", async () => {
    const { institutionId } = await createInstitution(h);
    const active = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
    );
    const suspended = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
      "suspended",
    );
    const dead = new RedisService("redis://127.0.0.1:1");
    const c = new PermissionService(h.app.get(DatabaseService), dead);
    c.onModuleInit();
    try {
      const started = Date.now();
      expect(
        await c.hasAll(active.userId, institutionId, ["member:manage"]),
      ).toBe(true);
      expect(
        await c.hasAll(suspended.userId, institutionId, ["member:manage"]),
      ).toBe(false);
      await suspendDirectly(active.membershipId);
      expect(
        await c.hasAll(active.userId, institutionId, ["member:manage"]),
      ).toBe(false);
      expect(Date.now() - started).toBeLessThan(3000);

      // Changes are refused (503) rather than left un-invalidated.
      const error = await c.invalidate(institutionId).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ProblemException);
      expect((error as ProblemException).getStatus()).toBe(503);
    } finally {
      await c.onModuleDestroy();
      dead.redis.disconnect();
    }
  });
});

// ---------------------------------------------------------------- members

function patchMember(actor: { token: string }, id: string, body: object) {
  return h
    .http()
    .patch(`/members/${id}`)
    .set("authorization", bearer(actor))
    .send(body);
}

describe("members (FR-1.6)", () => {
  it("lists members with the shared cursor pagination", async () => {
    const { institutionId, owner } = await createInstitution(h);
    for (let i = 0; i < 2; i++) {
      await addMember(h, institutionId, await systemRoleId(h, "student"));
    }
    const first = await h
      .http()
      .get("/members?limit=2")
      .set("authorization", bearer(owner))
      .expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await h
      .http()
      .get(`/members?limit=2&cursor=${first.body.nextCursor}`)
      .set("authorization", bearer(owner))
      .expect(200);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    const all = [...first.body.items, ...second.body.items];
    expect(all.find((m) => m.userId === owner.userId)).toMatchObject({
      roleKey: "owner",
      status: "active",
    });
  });

  it("suspending through the API applies at once", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const admin = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
    );
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(admin))
      .expect(200);
    const res = await patchMember(owner, admin.membershipId, {
      status: "suspended",
    }).expect(200);
    expect(res.body.status).toBe("suspended");
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(admin))
      .expect(403);

    await patchMember(owner, admin.membershipId, { status: "active" }).expect(
      200,
    );
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(admin))
      .expect(200);
  });

  it("role tiers: an Admin cannot touch an Owner or make one", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const admin = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
    );
    const teacher = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "teacher"),
    );
    const ownerRole = await systemRoleId(h, "owner");

    await patchMember(admin, owner.membershipId, {
      status: "suspended",
    }).expect(403);
    await patchMember(admin, teacher.membershipId, {
      roleId: ownerRole,
    }).expect(403);
    // Admin may change other roles...
    const changed = await patchMember(admin, teacher.membershipId, {
      roleId: await systemRoleId(h, "teaching_assistant"),
    }).expect(200);
    expect(changed.body.roleKey).toBe("teaching_assistant");
    // ...and an Owner may make another Owner.
    await patchMember(owner, teacher.membershipId, {
      roleId: ownerRole,
    }).expect(200);
  });

  it("an institution always keeps one active Owner", async () => {
    const { institutionId, owner } = await createInstitution(h);
    await patchMember(owner, owner.membershipId, {
      status: "suspended",
    }).expect(409);
    await patchMember(owner, owner.membershipId, {
      roleId: await systemRoleId(h, "admin"),
    }).expect(409);

    const second = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "owner"),
    );
    // Two owners demoting each other at the same time: one must fail.
    const results = await Promise.all([
      patchMember(owner, second.membershipId, { status: "suspended" }),
      patchMember(second, owner.membershipId, { status: "suspended" }),
    ]);
    // The loser gets 409 (waited on the lock) or 403 (already suspended
    // when its request reached the guard).
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([403, 409]).toContain(statuses[1]);
    const active = await h.admin.query(
      `SELECT 1 FROM memberships m JOIN roles r ON r.id = m.role_id
       WHERE m.institution_id = $1 AND r.key = 'owner' AND m.status = 'active'`,
      [institutionId],
    );
    expect(active.rows).toHaveLength(1);
  });

  it("validates roles, branches, statuses and duplicates", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const other = await createInstitution(h);
    const teacher = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "teacher"),
    );
    const otherRole = await h.admin.query<{ id: string }>(
      `INSERT INTO roles (institution_id, key, name) VALUES ($1, 'foreign', 'Foreign')
       RETURNING id`,
      [other.institutionId],
    );
    const otherBranch = await h.admin.query<{ id: string }>(
      `INSERT INTO branches (institution_id, name) VALUES ($1, 'Far') RETURNING id`,
      [other.institutionId],
    );
    await patchMember(owner, teacher.membershipId, {
      roleId: otherRole.rows[0]!.id,
    }).expect(400);
    await patchMember(owner, teacher.membershipId, {
      branchId: otherBranch.rows[0]!.id,
    }).expect(400);
    await patchMember(owner, teacher.membershipId, {
      status: "invited",
    }).expect(400);
    // Another institution's member is not found.
    await patchMember(owner, other.owner.membershipId, {
      status: "suspended",
    }).expect(404);
    await patchMember(owner, "not-a-uuid", { status: "suspended" }).expect(404);

    // Pending consent is decided by the guardian flow, not here.
    const pending = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "student"),
      "pending_consent",
    );
    await patchMember(owner, pending.membershipId, { status: "active" }).expect(
      409,
    );

    // The same user cannot hold the same role twice.
    const studentRole = await systemRoleId(h, "student");
    await h.admin.query(
      `INSERT INTO memberships (institution_id, user_id, role_id) VALUES ($1, $2, $3)`,
      [institutionId, teacher.userId, studentRole],
    );
    await patchMember(owner, teacher.membershipId, {
      roleId: studentRole,
    }).expect(409);
  });

  it("a role change through the API overrides a cached denial at once", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const student = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "student"),
    );
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(student))
      .expect(403);
    await patchMember(owner, student.membershipId, {
      roleId: await systemRoleId(h, "admin"),
    }).expect(200);
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(student))
      .expect(200);
  });
});

// ------------------------------------------------------------------ roles

function createRole(actor: { token: string }, body: object) {
  return h.http().post("/roles").set("authorization", bearer(actor)).send(body);
}

describe("custom roles (spec 2.4)", () => {
  it("lists system roles and the institution's own roles only", async () => {
    const { owner } = await createInstitution(h);
    const other = await createInstitution(h);
    await createRole(other.owner, {
      key: "secret_role",
      name: "Secret",
      permissions: [],
    }).expect(201);
    await createRole(owner, {
      key: "librarian",
      name: "Librarian",
      permissions: ["content:view"],
    }).expect(201);

    const res = await h
      .http()
      .get("/roles?limit=100")
      .set("authorization", bearer(owner))
      .expect(200);
    const keys = res.body.items.map((r: { key: string }) => r.key).sort();
    expect(keys).toEqual([...SYSTEM_ROLES, "librarian"].sort());
    const teacher = res.body.items.find(
      (r: { key: string }) => r.key === "teacher",
    );
    expect(teacher.isSystem).toBe(true);
    expect(teacher.permissions).toEqual([...ROLE_PERMISSIONS.teacher].sort());
  });

  it("a custom role grants exactly its keys, and edits apply at once", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const created = await createRole(owner, {
      key: "branch_manager",
      name: "Branch manager",
      permissions: ["institution:manage"],
    }).expect(201);
    expect(created.body).toMatchObject({
      isSystem: false,
      permissions: ["institution:manage"],
    });
    const member = await addMember(h, institutionId, created.body.id);
    await h
      .http()
      .get("/branches")
      .set("authorization", bearer(member))
      .expect(200);
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(member))
      .expect(403);

    await h
      .http()
      .patch(`/roles/${created.body.id}`)
      .set("authorization", bearer(owner))
      .send({ permissions: ["member:manage"] })
      .expect(200);
    await h
      .http()
      .get("/branches")
      .set("authorization", bearer(member))
      .expect(403);
    await h
      .http()
      .get("/members")
      .set("authorization", bearer(member))
      .expect(200);
  });

  it("role:manage without member:manage cannot write roles (no self-escalation)", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const editor = await createRole(owner, {
      key: "role_editor",
      name: "Role editor",
      permissions: ["role:manage"],
    }).expect(201);
    const member = await addMember(h, institutionId, editor.body.id);
    await h
      .http()
      .get("/roles")
      .set("authorization", bearer(member))
      .expect(200);
    await h
      .http()
      .patch(`/roles/${editor.body.id}`)
      .set("authorization", bearer(member))
      .send({ permissions: ["role:manage", "member:manage"] })
      .expect(403);
    await createRole(member, {
      key: "super",
      name: "Super",
      permissions: ["member:manage"],
    }).expect(403);
  });

  it("system roles, foreign roles, reserved and duplicate keys are refused", async () => {
    const { owner } = await createInstitution(h);
    const other = await createInstitution(h);
    const foreign = await createRole(other.owner, {
      key: "foreign",
      name: "Foreign",
      permissions: [],
    }).expect(201);

    await h
      .http()
      .patch(`/roles/${await systemRoleId(h, "teacher")}`)
      .set("authorization", bearer(owner))
      .send({ name: "Renamed" })
      .expect(403);
    await h
      .http()
      .delete(`/roles/${await systemRoleId(h, "student")}`)
      .set("authorization", bearer(owner))
      .expect(403);
    await h
      .http()
      .patch(`/roles/${foreign.body.id}`)
      .set("authorization", bearer(owner))
      .send({ name: "Mine now" })
      .expect(404);
    await createRole(owner, {
      key: "owner",
      name: "Fake",
      permissions: [],
    }).expect(400);
    await createRole(owner, {
      key: "librarian",
      name: "Librarian",
      permissions: ["not:a-key"],
    }).expect(400);
    await createRole(owner, {
      key: "librarian",
      name: "A",
      permissions: [],
    }).expect(201);
    await createRole(owner, {
      key: "librarian",
      name: "B",
      permissions: [],
    }).expect(409);
  });

  it("a role in use cannot be deleted; an unused one can", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const used = await createRole(owner, {
      key: "used",
      name: "Used",
      permissions: ["content:view"],
    }).expect(201);
    await addMember(h, institutionId, used.body.id);
    await h
      .http()
      .delete(`/roles/${used.body.id}`)
      .set("authorization", bearer(owner))
      .expect(409);

    const unused = await createRole(owner, {
      key: "unused",
      name: "Unused",
      permissions: ["content:view"],
    }).expect(201);
    await h
      .http()
      .delete(`/roles/${unused.body.id}`)
      .set("authorization", bearer(owner))
      .expect(204);
    const left = await h.admin.query(
      `SELECT 1 FROM role_permissions WHERE role_id = $1`,
      [unused.body.id],
    );
    expect(left.rows).toHaveLength(0);
  });
});
