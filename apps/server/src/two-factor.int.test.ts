import "reflect-metadata";
import { randomInt, randomUUID } from "node:crypto";

import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  REFRESH_COOKIE,
} from "@learnloop/shared";
import { Logger } from "@nestjs/common";
import { decodeJwt } from "jose";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { Clock } from "./common/clock/clock.js";
import { ConfigService } from "./common/config/config.module.js";
import { hashOtpCode } from "./common/crypto/otp-code.js";
import { hotp, totpStep } from "./common/crypto/totp.js";
import { PasswordService } from "./modules/auth/password.service.js";
import { RefreshTokenService } from "./modules/auth/refresh-token.service.js";
import { TokenService } from "./modules/auth/token.service.js";
import {
  ORIGIN,
  addMember,
  bearer,
  createInstitution,
  startHarness,
  systemRoleId,
  type Harness,
} from "./test-support/int-harness.js";

/** A clock the tests move forward one TOTP step (30 s) at a time. */
class TestClock extends Clock {
  offsetMs = 0;
  override now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
  nextStep(): void {
    this.offsetMs += 30_000;
  }
}

const clock = new TestClock();
/** Every Nest log call while this file runs. */
const logged: string[] = [];
/** Secrets, recovery codes and tickets handed out; none may be logged. */
const secrets: string[] = [];
let h: Harness;

beforeAll(async () => {
  for (const level of ["log", "warn", "error", "debug", "verbose"] as const) {
    const original = Logger.prototype[level];
    vi.spyOn(Logger.prototype, level).mockImplementation(function (
      this: Logger,
      ...args: unknown[]
    ) {
      logged.push(JSON.stringify(args));
      return (original as (...a: unknown[]) => void).apply(this, args);
    });
  }
  h = await startHarness({
    override: (b) => b.overrideProvider(Clock).useValue(clock),
  });
});

afterAll(async () => {
  await h?.close();
  vi.restoreAllMocks();
});

beforeEach(async () => {
  const keys = await h.redis.keys("rl:*");
  if (keys.length > 0) await h.redis.del(...keys);
});

// ------------------------------------------------------------------ helpers

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    value = ((value << 5) | BASE32.indexOf(char)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

const codeNow = (secret: Buffer) => hotp(secret, totpStep(clock.now()));

interface PwUser {
  userId: string;
  email: string;
  password: string;
  token: string;
}

async function passwordUser(): Promise<PwUser> {
  const email = `2fa-${randomUUID()}@example.test`;
  const password = "correct horse battery staple";
  const hash = await h.app.get(PasswordService).hash(password);
  const res = await h.admin.query<{ id: string }>(
    `INSERT INTO users (email, full_name, password_hash)
     VALUES ($1, 'Two Factor', $2) RETURNING id`,
    [email, hash],
  );
  const userId = res.rows[0]!.id;
  const token = await h.app
    .get(TokenService)
    .signAccess({ userId, institutionId: null });
  return { userId, email, password, token };
}

/** Enrols and confirms 2FA; leaves the clock on a fresh step. */
async function enable2fa(user: {
  token: string;
}): Promise<{ secret: Buffer; recoveryCodes: string[] }> {
  const enroll = await h
    .http()
    .post("/auth/2fa/enroll")
    .set("authorization", bearer(user))
    .expect(200);
  secrets.push(enroll.body.secret as string);
  const secret = base32Decode(enroll.body.secret as string);
  const verify = await h
    .http()
    .post("/auth/2fa/verify")
    .set("authorization", bearer(user))
    .send({ code: codeNow(secret) })
    .expect(200);
  const recoveryCodes = verify.body.recoveryCodes as string[];
  secrets.push(...recoveryCodes);
  clock.nextStep();
  return { secret, recoveryCodes };
}

function login(user: PwUser) {
  return h
    .http()
    .post("/auth/login")
    .send({ email: user.email, password: user.password });
}

function challenge(ticket: string, code: string) {
  return h.http().post("/auth/mfa/challenge").send({ ticket, code });
}

async function ticketFor(user: PwUser): Promise<string> {
  const res = await login(user).expect(200);
  expect(res.body).toEqual({
    mfaRequired: true,
    mfaTicket: expect.any(String),
    expiresIn: 300,
  });
  secrets.push(res.body.mfaTicket as string);
  return res.body.mfaTicket as string;
}

function cookieOf(res: { headers: Record<string, unknown> }): string | null {
  const raw = res.headers["set-cookie"] as string[] | undefined;
  const line = raw?.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  const value = line?.split(";")[0]!.slice(REFRESH_COOKIE.length + 1);
  return value ? value : null;
}

// --------------------------------------------------------- enrol and login

describe("TOTP 2FA (FR-1.3)", () => {
  it("enrol, confirm, then login needs the second factor", async () => {
    const user = await passwordUser();
    // Before 2FA: login returns tokens directly.
    const plain = await login(user).expect(200);
    expect(plain.body.accessToken).toEqual(expect.any(String));

    const { secret } = await enable2fa(user);
    const me = await h
      .http()
      .get("/auth/me")
      .set("authorization", bearer(user))
      .expect(200);
    expect(me.body.twoFactorEnabled).toBe(true);

    const first = await login(user).expect(200);
    expect(first.body.accessToken).toBeUndefined();
    expect(cookieOf(first)).toBeNull();
    const ticket = first.body.mfaTicket as string;
    secrets.push(ticket);

    const ok = await challenge(ticket, codeNow(secret)).expect(200);
    expect(ok.body.tokenType).toBe("Bearer");
    expect(cookieOf(ok)).toEqual(expect.any(String));
  });

  it("stores the secret encrypted and the recovery codes as Argon2id hashes", async () => {
    const user = await passwordUser();
    const enroll = await h
      .http()
      .post("/auth/2fa/enroll")
      .set("authorization", bearer(user))
      .expect(200);
    secrets.push(enroll.body.secret as string);
    expect(enroll.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/LearnLoop%3A/);
    const secret = base32Decode(enroll.body.secret as string);
    const row = await h.admin.query<{ totp_secret_enc: string }>(
      `SELECT totp_secret_enc FROM users WHERE id = $1`,
      [user.userId],
    );
    const stored = row.rows[0]!.totp_secret_enc;
    expect(stored).toMatch(/^v1\./);
    expect(stored).not.toContain(enroll.body.secret);
    expect(stored).not.toContain(secret.toString("base64url"));

    const verify = await h
      .http()
      .post("/auth/2fa/verify")
      .set("authorization", bearer(user))
      .send({ code: codeNow(secret) })
      .expect(200);
    secrets.push(...(verify.body.recoveryCodes as string[]));
    expect(verify.body.recoveryCodes).toHaveLength(10);
    const hashes = await h.admin.query<{ code_hash: string }>(
      `SELECT code_hash FROM totp_recovery_codes WHERE user_id = $1`,
      [user.userId],
    );
    expect(hashes.rows).toHaveLength(10);
    for (const { code_hash } of hashes.rows) {
      expect(code_hash).toMatch(/^\$argon2id\$/);
    }
    clock.nextStep();
  });

  it("a wrong first code does not turn 2FA on; enrolment states give 409", async () => {
    const user = await passwordUser();
    await h
      .http()
      .post("/auth/2fa/verify")
      .set("authorization", bearer(user))
      .send({ code: "123456" })
      .expect(409); // nothing to confirm yet
    const enroll = await h
      .http()
      .post("/auth/2fa/enroll")
      .set("authorization", bearer(user))
      .expect(200);
    secrets.push(enroll.body.secret as string);
    const secret = base32Decode(enroll.body.secret as string);
    const wrong = String((Number(codeNow(secret)) + 1) % 1_000_000).padStart(
      6,
      "0",
    );
    await h
      .http()
      .post("/auth/2fa/verify")
      .set("authorization", bearer(user))
      .send({ code: wrong })
      .expect(400);
    // Still off: login gives tokens.
    expect((await login(user).expect(200)).body.accessToken).toBeDefined();

    await h
      .http()
      .post("/auth/2fa/verify")
      .set("authorization", bearer(user))
      .send({ code: codeNow(secret) })
      .expect(200);
    clock.nextStep();
    await h
      .http()
      .post("/auth/2fa/enroll")
      .set("authorization", bearer(user))
      .expect(409);
  });

  it("rejects a replayed code: each 30 s step works once", async () => {
    const user = await passwordUser();
    const { secret } = await enable2fa(user);
    const code = codeNow(secret);
    await challenge(await ticketFor(user), code).expect(200);
    // Same code (same step) on a new login: refused.
    await challenge(await ticketFor(user), code).expect(401);
    // The previous step is older than the last used one: refused too.
    const previous = hotp(secret, totpStep(clock.now()) - 1);
    await challenge(await ticketFor(user), previous).expect(401);
    clock.nextStep();
    await challenge(await ticketFor(user), codeNow(secret)).expect(200);
  });

  it("the code from enrolment cannot be replayed at login", async () => {
    const user = await passwordUser();
    const enroll = await h
      .http()
      .post("/auth/2fa/enroll")
      .set("authorization", bearer(user))
      .expect(200);
    secrets.push(enroll.body.secret as string);
    const secret = base32Decode(enroll.body.secret as string);
    const code = codeNow(secret);
    await h
      .http()
      .post("/auth/2fa/verify")
      .set("authorization", bearer(user))
      .send({ code })
      .expect(200);
    await challenge(await ticketFor(user), code).expect(401);
    clock.nextStep();
  });

  it("wrong codes, forged tickets and token mix-ups all get 401", async () => {
    const user = await passwordUser();
    const { secret } = await enable2fa(user);
    const ticket = await ticketFor(user);
    const wrong = String((Number(codeNow(secret)) + 1) % 1_000_000).padStart(
      6,
      "0",
    );
    const res = await challenge(ticket, wrong).expect(401);
    expect(res.body.detail).toBe("Invalid code.");
    // An access token is not a ticket.
    await challenge(user.token, codeNow(secret)).expect(401);
    // A tampered ticket fails.
    await challenge(`${ticket.slice(0, -2)}xx`, codeNow(secret)).expect(401);
    // A ticket is not an access token.
    await h
      .http()
      .get("/auth/me")
      .set("authorization", `Bearer ${ticket}`)
      .expect(401);
    // The right code still works on the same ticket afterwards.
    await challenge(ticket, codeNow(secret)).expect(200);
  });

  it("a ticket expires after 5 minutes", async () => {
    const user = await passwordUser();
    const { secret } = await enable2fa(user);
    const ticket = await ticketFor(user);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 301_000 });
    try {
      await challenge(ticket, codeNow(secret)).expect(401);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovery codes work once, in any case and with or without the dash", async () => {
    const user = await passwordUser();
    const { recoveryCodes } = await enable2fa(user);
    const [first, second] = recoveryCodes as [string, string];
    expect(first).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    await challenge(await ticketFor(user), first.toUpperCase()).expect(200);
    await challenge(await ticketFor(user), first).expect(401);
    await challenge(await ticketFor(user), second.replace("-", "")).expect(200);
    await challenge(await ticketFor(user), "abcde-fghjk").expect(401);
  });

  it("limits second-factor attempts per user (10 per 15 minutes)", async () => {
    const user = await passwordUser();
    const { secret } = await enable2fa(user);
    const ticket = await ticketFor(user);
    // Confirming the enrolment already counted one attempt.
    for (let i = 0; i < 9; i++) {
      await challenge(ticket, "000000").expect(401);
    }
    const blocked = await challenge(ticket, codeNow(secret)).expect(429);
    expect(blocked.headers["retry-after"]).toBeDefined();
  });

  it("disable needs a valid code; afterwards login gives tokens again", async () => {
    const user = await passwordUser();
    const { secret } = await enable2fa(user);
    await h
      .http()
      .post("/auth/2fa/disable")
      .set("authorization", bearer(user))
      .send({ code: "000000" })
      .expect(400);
    await h
      .http()
      .post("/auth/2fa/disable")
      .set("authorization", bearer(user))
      .send({ code: codeNow(secret) })
      .expect(204);
    const row = await h.admin.query(
      `SELECT totp_secret_enc, totp_enabled_at,
              (SELECT count(*)::int FROM totp_recovery_codes WHERE user_id = $1) AS codes
       FROM users WHERE id = $1`,
      [user.userId],
    );
    expect(row.rows[0]).toEqual({
      totp_secret_enc: null,
      totp_enabled_at: null,
      codes: 0,
    });
    expect((await login(user).expect(200)).body.accessToken).toBeDefined();
    await h
      .http()
      .post("/auth/2fa/disable")
      .set("authorization", bearer(user))
      .send({ code: "000000" })
      .expect(409);
  });

  it("phone OTP login also asks for the second factor", async () => {
    const user = await passwordUser();
    const { secret } = await enable2fa(user);
    const phone = `+88017${randomInt(10_000_000, 100_000_000)}`;
    await h.admin.query(`UPDATE users SET phone = $1 WHERE id = $2`, [
      phone,
      user.userId,
    ]);
    // A challenge as the worker would leave it (code minted and hashed).
    const challengeId = randomUUID();
    const code = "424242";
    const pepper = h.app.get(ConfigService).get("OTP_PEPPER");
    await h.admin.query(
      `INSERT INTO otp_challenges (id, phone, code_hash, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [
        challengeId,
        phone,
        hashOtpCode(pepper, challengeId, code),
        new Date(clock.now().getTime() + 5 * 60_000),
      ],
    );
    const res = await h
      .http()
      .post("/auth/otp/verify")
      .send({ phone, code })
      .expect(200);
    expect(res.body.mfaRequired).toBe(true);
    expect(cookieOf(res)).toBeNull();
    secrets.push(res.body.mfaTicket as string);
    await challenge(res.body.mfaTicket as string, codeNow(secret)).expect(200);
  });

  it("Google login is off without its settings (404)", async () => {
    await h.http().get("/auth/google/start").expect(404);
    await h.http().get("/auth/google/callback?code=x&state=y").expect(404);
  });
});

// ------------------------------------------------------- mandatory 2FA

async function sessionCookie(userId: string): Promise<string> {
  return h.app.get(RefreshTokenService).issue(userId, null);
}

function switchTo(
  actor: { token: string },
  cookie: string,
  institutionId: string,
) {
  return h
    .http()
    .post("/auth/switch-institution")
    .set("authorization", bearer(actor))
    .set(CSRF_HEADER, CSRF_HEADER_VALUE)
    .set("origin", ORIGIN)
    .set("cookie", `${REFRESH_COOKIE}=${cookie}`)
    .send({ institutionId });
}

describe("mandatory 2FA for Owner, Admin and Accountant (FR-1.3)", () => {
  it("is switched on per institution, only by an Owner/Admin who has 2FA", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const res = await h
      .http()
      .patch("/institutions/current")
      .set("authorization", bearer(owner))
      .send({ mfaRequiredForPrivileged: true })
      .expect(409);
    expect(res.body.detail).toMatch(/your own account first/);

    await enable2fa(owner);
    const on = await h
      .http()
      .patch("/institutions/current")
      .set("authorization", bearer(owner))
      .send({ mfaRequiredForPrivileged: true, timezone: "Asia/Kolkata" })
      .expect(200);
    expect(on.body).toMatchObject({
      id: institutionId,
      mfaRequiredForPrivileged: true,
      timezone: "Asia/Kolkata",
    });
    await h
      .http()
      .patch("/institutions/current")
      .set("authorization", bearer(owner))
      .send({ timezone: "Mars/Olympus" })
      .expect(400);
    await h
      .http()
      .patch("/institutions/current")
      .set("authorization", bearer(owner))
      .send({})
      .expect(400);

    const teacher = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "teacher"),
    );
    await h
      .http()
      .patch("/institutions/current")
      .set("authorization", bearer(teacher))
      .send({ mfaRequiredForPrivileged: false })
      .expect(403);
  });

  it("blocks switching for privileged roles without 2FA, not for others", async () => {
    const { institutionId, owner } = await createInstitution(h);
    await enable2fa(owner);
    await h
      .http()
      .patch("/institutions/current")
      .set("authorization", bearer(owner))
      .send({ mfaRequiredForPrivileged: true })
      .expect(200);

    for (const role of ["admin", "accountant"]) {
      const member = await addMember(
        h,
        institutionId,
        await systemRoleId(h, role),
      );
      const res = await switchTo(
        member,
        await sessionCookie(member.userId),
        institutionId,
      ).expect(403);
      expect(res.body.detail, role).toMatch(/requires two-factor/);
    }
    for (const role of ["teacher", "student"]) {
      const member = await addMember(
        h,
        institutionId,
        await systemRoleId(h, role),
      );
      await switchTo(
        member,
        await sessionCookie(member.userId),
        institutionId,
      ).expect(200);
    }

    // Once the Admin turns 2FA on, the switch works.
    const admin = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
    );
    await enable2fa(admin);
    await switchTo(
      admin,
      await sessionCookie(admin.userId),
      institutionId,
    ).expect(200);
    // The Owner has 2FA: allowed.
    await switchTo(
      owner,
      await sessionCookie(owner.userId),
      institutionId,
    ).expect(200);
  });

  it("a refresh drops the institution claim once the rule applies", async () => {
    const { institutionId, owner } = await createInstitution(h);
    const admin = await addMember(
      h,
      institutionId,
      await systemRoleId(h, "admin"),
    );
    const switched = await switchTo(
      admin,
      await sessionCookie(admin.userId),
      institutionId,
    ).expect(200);
    const cookie = cookieOf(switched)!;

    await enable2fa(owner);
    await h
      .http()
      .patch("/institutions/current")
      .set("authorization", bearer(owner))
      .send({ mfaRequiredForPrivileged: true })
      .expect(200);

    const refreshed = await h
      .http()
      .post("/auth/refresh")
      .set(CSRF_HEADER, CSRF_HEADER_VALUE)
      .set("origin", ORIGIN)
      .set("cookie", `${REFRESH_COOKIE}=${cookie}`)
      .expect(200);
    expect(decodeJwt(refreshed.body.accessToken as string).inst).toBeNull();
  });

  it("2FA cannot be turned off while an institution requires it", async () => {
    const { owner } = await createInstitution(h);
    const { secret } = await enable2fa(owner);
    await h
      .http()
      .patch("/institutions/current")
      .set("authorization", bearer(owner))
      .send({ mfaRequiredForPrivileged: true })
      .expect(200);
    const res = await h
      .http()
      .post("/auth/2fa/disable")
      .set("authorization", bearer(owner))
      .send({ code: codeNow(secret) })
      .expect(403);
    expect(res.body.detail).toMatch(/requires two-factor/);
  });
});

describe("logs", () => {
  it("never contain TOTP secrets, recovery codes or MFA tickets", () => {
    expect(secrets.length).toBeGreaterThan(20);
    const all = logged.join("\n");
    const leaked = secrets.filter(
      (s) => all.includes(s) || all.includes(s.replace("-", "")),
    );
    expect(leaked).toEqual([]);
  });
});
