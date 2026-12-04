import "reflect-metadata";
import { createHash, randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb } from "@learnloop/db";
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  QUEUE_NAMES,
  REFRESH_COOKIE,
} from "@learnloop/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AppModule } from "./app.module.js";
import { ConfigService } from "./common/config/config.module.js";
import { parseEnv } from "./common/config/env.js";
import { DatabaseService } from "./common/database/database.service.js";
import { configureApp } from "./common/http/configure-app.js";
import { InviteDeliveryService } from "./modules/notify/invite-delivery.service.js";
import type { Mailer, OutgoingMail } from "./modules/notify/mailer.service.js";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing — run pnpm test:integration`);
  return value;
}

const ORIGIN = "http://localhost:5173";
const env = parseEnv({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  DATABASE_URL: requireEnv("TEST_POSTGRES_APP_URL"),
  REDIS_URL: requireEnv("TEST_REDIS_URL"),
  WEB_ORIGIN: ORIGIN,
  JWT_SECRET: "int-test-secret-int-test-secret-000002",
  OTP_PEPPER: "test-otp-pepper-test-otp-pepper-000001",
  ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
});

let app: INestApplication;
let admin: ReturnType<typeof createDb>["pool"];
let redis: Redis;
let notifyQueue: Queue;
let delivery: InviteDeliveryService;
const outbox: OutgoingMail[] = [];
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
  notifyQueue = new Queue(QUEUE_NAMES.notify, {
    connection: new Redis(requireEnv("TEST_REDIS_URL"), {
      maxRetriesPerRequest: null,
    }),
  });
  // The worker's delivery service, with a capturing mailer instead of SMTP.
  const mailer: Mailer = {
    send: async (mail: OutgoingMail) => {
      outbox.push(mail);
    },
  };
  delivery = new InviteDeliveryService(
    app.get(DatabaseService),
    app.get(ConfigService),
    mailer,
  );
});

afterAll(async () => {
  await app.close();
  await notifyQueue.close();
  await admin.end();
  redis.disconnect();
});

beforeEach(async () => {
  const keys = await redis.keys("rl:*");
  if (keys.length > 0) await redis.del(...keys);
});

// ---------------------------------------------------------------- helpers

const PASSWORD = "correct horse battery staple";

interface Session {
  email: string;
  userId: string;
  access: string;
  refresh: string;
}

function refreshFrom(res: request.Response): string | undefined {
  const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  const match = cookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  const value = match?.split(";")[0]?.slice(REFRESH_COOKIE.length + 1);
  return value ? value : undefined;
}

async function signup(): Promise<Session> {
  const email = `user-${randomUUID()}@example.test`;
  const res = await http()
    .post("/auth/signup")
    .send({ email, password: PASSWORD, fullName: "Test User" })
    .expect(201);
  const access = res.body.accessToken as string;
  const me = await http()
    .get("/auth/me")
    .set("authorization", `Bearer ${access}`)
    .expect(200);
  return { email, userId: me.body.id, access, refresh: refreshFrom(res)! };
}

const bearer = (s: Session) => `Bearer ${s.access}`;

function createInstitution(s: Session, name: string, key = randomUUID()) {
  return http()
    .post("/institutions")
    .set("authorization", bearer(s))
    .set(IDEMPOTENCY_KEY_HEADER, key)
    .send({ name });
}

function switchRequest(s: Session, institutionId: string, cookie = s.refresh) {
  return http()
    .post("/auth/switch-institution")
    .set("authorization", bearer(s))
    .set("cookie", `${REFRESH_COOKIE}=${cookie}`)
    .set("x-csrf", "1")
    .set("origin", ORIGIN)
    .send({ institutionId });
}

/** Switches `s` into the institution in place. */
async function switchTo(s: Session, institutionId: string): Promise<void> {
  const res = await switchRequest(s, institutionId).expect(200);
  s.access = res.body.accessToken;
  s.refresh = refreshFrom(res)!;
}

async function refreshSession(s: Session): Promise<void> {
  const res = await http()
    .post("/auth/refresh")
    .set("cookie", `${REFRESH_COOKIE}=${s.refresh}`)
    .set("x-csrf", "1")
    .set("origin", ORIGIN)
    .expect(200);
  s.access = res.body.accessToken;
  s.refresh = refreshFrom(res)!;
}

async function activeInstitution(s: Session): Promise<string | null> {
  const me = await http()
    .get("/auth/me")
    .set("authorization", bearer(s))
    .expect(200);
  return me.body.activeInstitutionId;
}

/** Signs up a user, creates an institution and switches into it. */
async function newOwner(): Promise<Session & { institutionId: string }> {
  const owner = await signup();
  const created = await createInstitution(owner, `School ${randomUUID()}`);
  expect(created.status).toBe(201);
  await switchTo(owner, created.body.id);
  return { ...owner, institutionId: created.body.id };
}

async function systemRoleId(key: string): Promise<string> {
  const res = await admin.query<{ id: string }>(
    `SELECT id FROM roles WHERE institution_id IS NULL AND key = $1`,
    [key],
  );
  return res.rows[0]!.id;
}

function invite(
  s: Session,
  body: Record<string, unknown>,
  key: string = randomUUID(),
) {
  return http()
    .post("/invites")
    .set("authorization", bearer(s))
    .set(IDEMPOTENCY_KEY_HEADER, key)
    .send(body);
}

/** Runs the worker's delivery for the invite and returns the emailed token. */
async function deliverToken(inviteId: string): Promise<string> {
  const job = await notifyQueue.getJob(`invite-${inviteId}`);
  expect(job, "an email job was queued").toBeDefined();
  expect(await delivery.deliver(job!.data)).toBe(true);
  const mail = outbox.at(-1)!;
  const token = /#token=([A-Za-z0-9_-]+)/.exec(mail.text)?.[1];
  expect(token, "the email carries a token link").toBeDefined();
  return token!;
}

function accept(s: Session, token: string) {
  return http()
    .post("/invites/accept")
    .set("authorization", bearer(s))
    .send({ token });
}

/** Owner invites a fresh user with `roleKey`; the user accepts and switches in. */
async function joinAs(
  owner: Session & { institutionId: string },
  roleKey: string,
): Promise<Session> {
  const member = await signup();
  const created = await invite(owner, {
    email: member.email,
    roleId: await systemRoleId(roleKey),
  }).expect(201);
  await accept(member, await deliverToken(created.body.id)).expect(200);
  await switchTo(member, owner.institutionId);
  return member;
}

// ------------------------------------------------------------------ tests

describe("institutions (FR-1.4)", () => {
  it("the creator becomes the active Owner; others do not see it", async () => {
    const owner = await signup();
    const created = await createInstitution(owner, "Dhaka Model School");
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: "Dhaka Model School",
      timezone: "Asia/Dhaka",
    });

    const mine = await http()
      .get("/institutions/mine")
      .set("authorization", bearer(owner))
      .expect(200);
    expect(mine.body.items).toEqual([
      expect.objectContaining({
        id: created.body.id,
        memberships: [
          expect.objectContaining({ roleKey: "owner", status: "active" }),
        ],
      }),
    ]);

    const stranger = await signup();
    const theirs = await http()
      .get("/institutions/mine")
      .set("authorization", bearer(stranger))
      .expect(200);
    expect(theirs.body).toEqual({ items: [], nextCursor: null });
  });

  it("lists with the shared cursor pagination", async () => {
    const owner = await signup();
    const ids = [];
    for (const name of ["One", "Two", "Three"]) {
      ids.push((await createInstitution(owner, name).expect(201)).body.id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: request.Response = await http()
        .get("/institutions/mine")
        .query(cursor ? { limit: 2, cursor } : { limit: 2 })
        .set("authorization", bearer(owner))
        .expect(200);
      expect(page.body.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.body.items.map((i: { id: string }) => i.id));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(seen.sort()).toEqual(ids.sort());

    const bad = await http()
      .get("/institutions/mine")
      .query({ cursor: "not-a-cursor" })
      .set("authorization", bearer(owner))
      .expect(400);
    expect(bad.headers["content-type"]).toContain("application/problem+json");
  });
});

describe("Idempotency-Key on creation POSTs (spec 14.7)", () => {
  it("is required", async () => {
    const owner = await signup();
    const res = await http()
      .post("/institutions")
      .set("authorization", bearer(owner))
      .send({ name: "No key" })
      .expect(400);
    expect(res.body.detail).toMatch(/Idempotency-Key/);
  });

  it("replays the first response for the same key and body", async () => {
    const owner = await signup();
    const name = `Replay ${randomUUID()}`;
    const key = randomUUID();
    const first = await createInstitution(owner, name, key).expect(201);
    const second = await createInstitution(owner, name, key).expect(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers[IDEMPOTENT_REPLAYED_HEADER.toLowerCase()]).toBe(
      "true",
    );
    const count = await admin.query(
      `SELECT count(*)::int AS n FROM institutions WHERE name = $1`,
      [name],
    );
    expect(count.rows[0].n).toBe(1);
  });

  it("rejects the same key with a different body (422)", async () => {
    const owner = await signup();
    const key = randomUUID();
    await createInstitution(owner, "First body", key).expect(201);
    const res = await createInstitution(owner, "Other body", key).expect(422);
    expect(res.headers["content-type"]).toContain("application/problem+json");
  });

  it("keys are scoped per user", async () => {
    const key = randomUUID();
    const a = await createInstitution(await signup(), "Same", key).expect(201);
    const b = await createInstitution(await signup(), "Same", key).expect(201);
    expect(b.body.id).not.toBe(a.body.id);
  });

  it("replays POST /invites without a second invite or job", async () => {
    const owner = await newOwner();
    const body = {
      email: `x-${randomUUID()}@example.test`,
      roleId: await systemRoleId("student"),
    };
    const key = randomUUID();
    const first = await invite(owner, body, key).expect(201);
    const second = await invite(owner, body, key).expect(201);
    expect(second.body.id).toBe(first.body.id);
    const count = await admin.query(
      `SELECT count(*)::int AS n FROM invites WHERE email = $1`,
      [body.email],
    );
    expect(count.rows[0].n).toBe(1);
  });
});

describe("switching the active institution (FR-1.4)", () => {
  it("issues a token for the institution that survives refresh", async () => {
    const owner = await newOwner();
    expect(await activeInstitution(owner)).toBe(owner.institutionId);
    await refreshSession(owner);
    expect(await activeInstitution(owner)).toBe(owner.institutionId);
  });

  it("404 without a membership, 403 with an inactive one", async () => {
    const owner = await newOwner();
    const stranger = await signup();
    await switchRequest(stranger, owner.institutionId).expect(404);
    await switchRequest(stranger, randomUUID()).expect(404);

    const member = await joinAs(owner, "teacher");
    await admin.query(
      `UPDATE memberships SET status = 'suspended' WHERE user_id = $1`,
      [member.userId],
    );
    await switchRequest(member, owner.institutionId).expect(403);
  });

  it("needs the CSRF header and the caller's own refresh cookie", async () => {
    const owner = await newOwner();
    await http()
      .post("/auth/switch-institution")
      .set("authorization", bearer(owner))
      .set("cookie", `${REFRESH_COOKIE}=${owner.refresh}`)
      .set("origin", ORIGIN)
      .send({ institutionId: owner.institutionId })
      .expect(403);

    const other = await signup();
    // The owner's token with someone else's cookie: refused, and the other
    // user's session is untouched.
    await switchRequest(owner, owner.institutionId, other.refresh).expect(401);
    await refreshSession(other);
  });

  it("a suspended membership loses the institution on the next refresh", async () => {
    const owner = await newOwner();
    const member = await joinAs(owner, "admin");
    await http()
      .get("/branches")
      .set("authorization", bearer(member))
      .expect(200);

    // Suspended through the API (PATCH /members), which invalidates the
    // permission cache: denied at once, before any refresh.
    const membership = await admin.query<{ id: string }>(
      `SELECT id FROM memberships WHERE user_id = $1`,
      [member.userId],
    );
    await http()
      .patch(`/members/${membership.rows[0]!.id}`)
      .set("authorization", bearer(owner))
      .send({ status: "suspended" })
      .expect(200);
    await http()
      .get("/branches")
      .set("authorization", bearer(member))
      .expect(403);
    await refreshSession(member);
    expect(await activeInstitution(member)).toBeNull();
    // ...and the dropped claim is persisted in the refresh token too.
    await refreshSession(member);
    expect(await activeInstitution(member)).toBeNull();
  });
});

describe("branches (spec 2.2, institution:manage)", () => {
  it("needs a token, an active institution and the permission", async () => {
    await http().get("/branches").expect(401);
    const owner = await signup();
    await createInstitution(owner, "Not switched").expect(201);
    const noInstitution = await http()
      .get("/branches")
      .set("authorization", bearer(owner))
      .expect(403);
    expect(noInstitution.body.detail).toBe("Select an institution first.");

    const school = await newOwner();
    const student = await joinAs(school, "student");
    await http()
      .post("/branches")
      .set("authorization", bearer(student))
      .send({ name: "Sneaky" })
      .expect(403);
  });

  it("supports create, list, rename and delete", async () => {
    const owner = await newOwner();
    const created = await http()
      .post("/branches")
      .set("authorization", bearer(owner))
      .send({ name: "Mirpur" })
      .expect(201);
    await http()
      .post("/branches")
      .set("authorization", bearer(owner))
      .send({ name: "Mirpur" })
      .expect(409);

    const renamed = await http()
      .patch(`/branches/${created.body.id}`)
      .set("authorization", bearer(owner))
      .send({ name: "Mirpur DOHS" })
      .expect(200);
    expect(renamed.body.name).toBe("Mirpur DOHS");

    const list = await http()
      .get("/branches")
      .set("authorization", bearer(owner))
      .expect(200);
    expect(list.body.items.map((b: { id: string }) => b.id)).toEqual([
      created.body.id,
    ]);

    await http()
      .delete(`/branches/${created.body.id}`)
      .set("authorization", bearer(owner))
      .expect(204);
    await http()
      .delete(`/branches/${created.body.id}`)
      .set("authorization", bearer(owner))
      .expect(404);
    await http()
      .patch("/branches/not-a-uuid")
      .set("authorization", bearer(owner))
      .send({ name: "x" })
      .expect(404);
  });

  it("another institution's branch is not found (cross-tenant)", async () => {
    const a = await newOwner();
    const b = await newOwner();
    const branch = await http()
      .post("/branches")
      .set("authorization", bearer(a))
      .send({ name: "A only" })
      .expect(201);

    const listB = await http()
      .get("/branches")
      .set("authorization", bearer(b))
      .expect(200);
    expect(listB.body.items).toEqual([]);
    await http()
      .patch(`/branches/${branch.body.id}`)
      .set("authorization", bearer(b))
      .send({ name: "Taken over" })
      .expect(404);
    await http()
      .delete(`/branches/${branch.body.id}`)
      .set("authorization", bearer(b))
      .expect(404);
    const still = await admin.query(`SELECT name FROM branches WHERE id = $1`, [
      branch.body.id,
    ]);
    expect(still.rows[0].name).toBe("A only");
  });

  it("a branch used by an invite cannot be deleted (409)", async () => {
    const owner = await newOwner();
    const branch = await http()
      .post("/branches")
      .set("authorization", bearer(owner))
      .send({ name: "Used" })
      .expect(201);
    await invite(owner, {
      email: `b-${randomUUID()}@example.test`,
      roleId: await systemRoleId("teacher"),
      branchId: branch.body.id,
    }).expect(201);
    await http()
      .delete(`/branches/${branch.body.id}`)
      .set("authorization", bearer(owner))
      .expect(409);
  });
});

describe("email invites (FR-1.4)", () => {
  it("invite -> email with a one-time token -> accept -> active member", async () => {
    const owner = await newOwner();
    const invitee = await signup();
    const created = await invite(owner, {
      email: invitee.email.toUpperCase(),
      roleId: await systemRoleId("student"),
    }).expect(201);
    expect(created.body).toMatchObject({
      email: invitee.email,
      status: "pending",
    });

    // The queued job carries ids only: no token, no address.
    const job = await notifyQueue.getJob(`invite-${created.body.id}`);
    expect(Object.keys(job!.data).sort()).toEqual([
      "institutionId",
      "inviteId",
      "invitedBy",
    ]);
    expect(JSON.stringify(job!.data)).not.toContain(invitee.email);

    const token = await deliverToken(created.body.id);
    const mail = outbox.at(-1)!;
    expect(mail.to).toBe(invitee.email);
    expect(mail.text).toContain(`${ORIGIN}/invites/accept#token=`);
    // Only the hash is stored.
    const stored = await admin.query(
      `SELECT token_hash FROM invites WHERE id = $1`,
      [created.body.id],
    );
    expect(stored.rows[0].token_hash).toBe(
      createHash("sha256").update(token).digest("hex"),
    );

    const accepted = await accept(invitee, token).expect(200);
    expect(accepted.body).toEqual({
      institutionId: owner.institutionId,
      roleId: await systemRoleId("student"),
    });
    const mine = await http()
      .get("/institutions/mine")
      .set("authorization", bearer(invitee))
      .expect(200);
    expect(mine.body.items[0].memberships).toEqual([
      expect.objectContaining({ roleKey: "student", status: "active" }),
    ]);

    const list = await http()
      .get("/invites")
      .set("authorization", bearer(owner))
      .expect(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({ id: created.body.id, status: "accepted" }),
    ]);
    expect(JSON.stringify(list.body)).not.toMatch(/token/i);

    // Single use; and a later delivery has nothing to send.
    await accept(invitee, token).expect(410);
    expect(await delivery.deliver(job!.data)).toBe(false);
  });

  it("an expired invite is refused (410)", async () => {
    const owner = await newOwner();
    const invitee = await signup();
    const created = await invite(owner, {
      email: invitee.email,
      roleId: await systemRoleId("teacher"),
    }).expect(201);
    const token = await deliverToken(created.body.id);
    await admin.query(
      `UPDATE invites SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [created.body.id],
    );
    await accept(invitee, token).expect(410);
    const list = await http()
      .get("/invites")
      .set("authorization", bearer(owner))
      .expect(200);
    expect(list.body.items[0].status).toBe("expired");
  });

  it("the wrong account (403) or an unknown token (404) gets nothing", async () => {
    const owner = await newOwner();
    const invitee = await signup();
    const created = await invite(owner, {
      email: invitee.email,
      roleId: await systemRoleId("teacher"),
    }).expect(201);
    const token = await deliverToken(created.body.id);

    const intruder = await signup();
    await accept(intruder, token).expect(403);
    await accept(intruder, `${token}x`).expect(404);
    const mine = await http()
      .get("/institutions/mine")
      .set("authorization", bearer(intruder))
      .expect(200);
    expect(mine.body.items).toEqual([]);
    // The rightful invitee can still accept.
    await accept(invitee, token).expect(200);
  });

  it("a retried delivery invalidates the earlier email's link", async () => {
    const owner = await newOwner();
    const invitee = await signup();
    const created = await invite(owner, {
      email: invitee.email,
      roleId: await systemRoleId("student"),
    }).expect(201);
    const first = await deliverToken(created.body.id);
    const second = await deliverToken(created.body.id);
    await accept(invitee, first).expect(404);
    await accept(invitee, second).expect(200);
  });

  it("accepting is rate-limited per user (429)", async () => {
    const user = await signup();
    for (let i = 0; i < 10; i++) {
      await accept(user, `unknown-token-${randomUUID()}`).expect(404);
    }
    const res = await accept(user, `unknown-token-${randomUUID()}`).expect(429);
    expect(res.headers["retry-after"]).toBeDefined();
  });

  it("invites of another institution are invisible", async () => {
    const a = await newOwner();
    const b = await newOwner();
    await invite(a, {
      email: `a-${randomUUID()}@example.test`,
      roleId: await systemRoleId("student"),
    }).expect(201);
    const listB = await http()
      .get("/invites")
      .set("authorization", bearer(b))
      .expect(200);
    expect(listB.body.items).toEqual([]);
  });
});

describe("who may invite to which role (ADR 0012 role tiers)", () => {
  it("only an Owner grants Owner; Admin grants other roles", async () => {
    const owner = await newOwner();
    const adminMember = await joinAs(owner, "admin");
    const email = () => `t-${randomUUID()}@example.test`;

    await invite(adminMember, {
      email: email(),
      roleId: await systemRoleId("owner"),
    }).expect(403);
    await invite(adminMember, {
      email: email(),
      roleId: await systemRoleId("accountant"),
    }).expect(201);
    await invite(owner, {
      email: email(),
      roleId: await systemRoleId("owner"),
    }).expect(201);
  });

  it("a Teacher invites Students only; a Student cannot invite", async () => {
    const owner = await newOwner();
    const teacher = await joinAs(owner, "teacher");
    const email = () => `t-${randomUUID()}@example.test`;

    await invite(teacher, {
      email: email(),
      roleId: await systemRoleId("student"),
    }).expect(201);
    for (const role of ["admin", "teacher", "parent", "accountant"]) {
      await invite(teacher, {
        email: email(),
        roleId: await systemRoleId(role),
      }).expect(403);
    }
    // Listing invites needs member:manage, which a Teacher lacks.
    await http()
      .get("/invites")
      .set("authorization", bearer(teacher))
      .expect(403);

    const student = await joinAs(owner, "student");
    await invite(student, {
      email: email(),
      roleId: await systemRoleId("student"),
    }).expect(403);
  });

  it("a role or branch of another institution is rejected (400)", async () => {
    const a = await newOwner();
    const b = await newOwner();
    const foreignRole = randomUUID();
    await admin.query(
      `INSERT INTO roles (id, institution_id, key, name) VALUES ($1, $2, 'b_only', 'B only')`,
      [foreignRole, b.institutionId],
    );
    const foreignBranch = await http()
      .post("/branches")
      .set("authorization", bearer(b))
      .send({ name: "B branch" })
      .expect(201);

    const badRole = await invite(a, {
      email: `r-${randomUUID()}@example.test`,
      roleId: foreignRole,
    }).expect(400);
    expect(badRole.body.errors).toEqual([
      { path: "roleId", message: "Unknown role" },
    ]);
    await invite(a, {
      email: `r-${randomUUID()}@example.test`,
      roleId: await systemRoleId("student"),
      branchId: foreignBranch.body.id,
    }).expect(400);
  });
});
