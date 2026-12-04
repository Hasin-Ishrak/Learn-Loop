import "reflect-metadata";
import { randomInt } from "node:crypto";

import {
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  QUEUE_NAMES,
  REFRESH_COOKIE,
} from "@learnloop/shared";
import { Logger } from "@nestjs/common";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { Clock } from "./common/clock/clock.js";
import { ConfigService } from "./common/config/config.module.js";
import { DatabaseService } from "./common/database/database.service.js";
import { OtpDeliveryService } from "./modules/notify/otp-delivery.service.js";
import {
  ConsoleSmsSender,
  SmsSender,
  type OutgoingSms,
} from "./modules/notify/sms.service.js";
import { startHarness, type Harness } from "./test-support/int-harness.js";

/** A clock the tests can move forward. */
class TestClock extends Clock {
  offsetMs = 0;
  override now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
}

const clock = new TestClock();
const outbox: OutgoingSms[] = [];
/** Every Nest log call and stdout/stderr write while this file runs. */
const output: string[] = [];
const deliveredCodes: string[] = [];
const usedPhones: string[] = [];

let h: Harness;
let queue: Queue;
let delivery: OtpDeliveryService;
let restoreOutput: () => void;

beforeAll(async () => {
  const writes = [process.stdout, process.stderr].map((stream) => {
    const original = stream.write.bind(stream);
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      output.push(String(chunk));
      return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stream.write;
    return () => {
      stream.write = original as typeof stream.write;
    };
  });
  restoreOutput = () => writes.forEach((restore) => restore());
  // Every service logs through Nest's Logger; record each call's arguments
  // (whatever sink the app uses) and let it through.
  for (const level of ["log", "warn", "error", "debug", "verbose"] as const) {
    const original = Logger.prototype[level];
    vi.spyOn(Logger.prototype, level).mockImplementation(function (
      this: Logger,
      ...args: unknown[]
    ) {
      output.push(JSON.stringify(args));
      return (original as (...a: unknown[]) => void).apply(this, args);
    });
  }

  h = await startHarness({
    override: (b) => b.overrideProvider(Clock).useValue(clock),
  });
  queue = new Queue(QUEUE_NAMES.notify, {
    connection: new Redis(h.env.REDIS_URL, { maxRetriesPerRequest: null }),
  });
  // The worker's delivery service with the real console sender (NODE_ENV
  // test: it must not print the code), wrapped to capture the message.
  const config = h.app.get(ConfigService);
  const consoleSender = new ConsoleSmsSender(config);
  const sender: SmsSender = {
    send: async (sms) => {
      outbox.push(sms);
      await consoleSender.send(sms);
    },
  };
  delivery = new OtpDeliveryService(
    h.app.get(DatabaseService),
    config,
    clock,
    sender,
  );
});

afterAll(async () => {
  restoreOutput();
  vi.restoreAllMocks();
  await queue.close();
  await h.close();
});

beforeEach(async () => {
  const keys = await h.redis.keys("rl:*");
  if (keys.length > 0) await h.redis.del(...keys);
});
afterEach(() => {
  clock.offsetMs = 0;
});

// ---------------------------------------------------------------- helpers

/** A fresh valid Bangladeshi mobile number: [local input, E.164]. */
function newPhone(): [string, string] {
  const rest = String(randomInt(0, 100_000_000)).padStart(8, "0");
  const e164 = `+88017${rest}`;
  usedPhones.push(e164);
  return [`017${rest}`, e164];
}

function requestOtp(phone: string) {
  return h.http().post("/auth/otp/request").send({ phone });
}

function verifyOtp(phone: string, code: string, fullName?: string) {
  return h
    .http()
    .post("/auth/otp/verify")
    .send({ phone, code, ...(fullName ? { fullName } : {}) });
}

async function latestChallengeId(e164: string): Promise<string> {
  const res = await h.admin.query<{ id: string }>(
    `SELECT id FROM otp_challenges WHERE phone = $1 ORDER BY created_at DESC LIMIT 1`,
    [e164],
  );
  return res.rows[0]!.id;
}

/** Runs the worker's delivery for the newest challenge; returns the code. */
async function deliverCode(e164: string): Promise<string> {
  const id = await latestChallengeId(e164);
  const job = await queue.getJob(`otp-${id}`);
  expect(job?.data, "an SMS job was queued with the challenge id only").toEqual(
    { challengeId: id },
  );
  expect(await delivery.deliver(job!.data)).toBe(true);
  const sms = outbox.at(-1)!;
  expect(sms.to).toBe(e164);
  const code = /\b(\d{6})\b/.exec(sms.text)?.[1];
  expect(code).toBeDefined();
  deliveredCodes.push(code!);
  return code!;
}

const otherCode = (code: string) =>
  String((Number(code) + 1) % 1_000_000).padStart(6, "0");

async function insertPhoneUser(e164: string, status = "active") {
  const res = await h.admin.query<{ id: string }>(
    `INSERT INTO users (phone, full_name, status) VALUES ($1, 'Phone User', $2)
     RETURNING id`,
    [e164, status],
  );
  return res.rows[0]!.id;
}

// ------------------------------------------------------------------ tests

describe("phone OTP signup and login (FR-1.1)", () => {
  it("answers the same for registered and unknown phones", async () => {
    const [registered, registeredE164] = newPhone();
    await insertPhoneUser(registeredE164);
    const [unknown, unknownE164] = newPhone();

    const a = await requestOtp(registered).expect(202);
    const b = await requestOtp(unknown).expect(202);
    expect(a.body).toEqual({ expiresIn: OTP_TTL_SECONDS });
    expect(b.body).toEqual(a.body);
    // The same work too: both got a challenge and an SMS job.
    for (const e164 of [registeredE164, unknownE164]) {
      const id = await latestChallengeId(e164);
      expect(await queue.getJob(`otp-${id}`)).toBeDefined();
    }
  });

  it("signs a new phone up (fullName required), then logs it in", async () => {
    const [phone, e164] = newPhone();
    await requestOtp(phone).expect(202);
    const code = await deliverCode(e164);

    const noName = await verifyOtp(phone, code).expect(400);
    expect(noName.body.errors[0].path).toBe("fullName");
    // The code is still open: send it again with a name.
    const signedUp = await verifyOtp(phone, code, "Rahim Uddin").expect(200);
    expect(String(signedUp.headers["set-cookie"])).toContain(
      `${REFRESH_COOKIE}=`,
    );
    const me = await h
      .http()
      .get("/auth/me")
      .set("authorization", `Bearer ${signedUp.body.accessToken}`)
      .expect(200);
    expect(me.body).toMatchObject({
      phone: e164,
      email: null,
      fullName: "Rahim Uddin",
    });

    // Login with a new code, entered in international format.
    await requestOtp(e164).expect(202);
    const second = await deliverCode(e164);
    const loggedIn = await verifyOtp(`+880 ${phone.slice(1)}`, second).expect(
      200,
    );
    const again = await h
      .http()
      .get("/auth/me")
      .set("authorization", `Bearer ${loggedIn.body.accessToken}`)
      .expect(200);
    expect(again.body.id).toBe(me.body.id);
  });

  it(`locks a challenge after ${OTP_MAX_ATTEMPTS} wrong codes`, async () => {
    const [phone, e164] = newPhone();
    await insertPhoneUser(e164);
    await requestOtp(phone).expect(202);
    const code = await deliverCode(e164);
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) {
      const res = await verifyOtp(phone, otherCode(code)).expect(401);
      expect(res.body.detail).toBe("Invalid or expired code.");
    }
    await verifyOtp(phone, code).expect(401);
  });

  it("a code works once", async () => {
    const [phone, e164] = newPhone();
    await insertPhoneUser(e164);
    await requestOtp(phone).expect(202);
    const code = await deliverCode(e164);
    await verifyOtp(phone, code).expect(200);
    await verifyOtp(phone, code).expect(401);
  });

  it("a new request invalidates the previous code", async () => {
    const [phone, e164] = newPhone();
    await insertPhoneUser(e164);
    await requestOtp(phone).expect(202);
    const first = await deliverCode(e164);
    await requestOtp(phone).expect(202);
    const second = await deliverCode(e164);
    if (first !== second) await verifyOtp(phone, first).expect(401);
    await verifyOtp(phone, second).expect(200);
  });

  it("codes expire after 5 minutes", async () => {
    const [phone, e164] = newPhone();
    await insertPhoneUser(e164);
    await requestOtp(phone).expect(202);
    const code = await deliverCode(e164);
    clock.offsetMs = (OTP_TTL_SECONDS + 1) * 1000;
    await verifyOtp(phone, code).expect(401);

    // An expired challenge is not even sent.
    clock.offsetMs = 0;
    await requestOtp(phone).expect(202);
    clock.offsetMs = (OTP_TTL_SECONDS + 1) * 1000;
    const id = await latestChallengeId(e164);
    expect(await delivery.deliver({ challengeId: id })).toBe(false);
  });

  it("no code is accepted before the worker has sent one", async () => {
    const [phone, e164] = newPhone();
    await insertPhoneUser(e164);
    await requestOtp(phone).expect(202);
    await verifyOtp(phone, "000000").expect(401);
    await verifyOtp(phone, "123456").expect(401);
  });

  it("a disabled account cannot log in, with the same answer", async () => {
    const [phone, e164] = newPhone();
    await insertPhoneUser(e164, "disabled");
    await requestOtp(phone).expect(202);
    const code = await deliverCode(e164);
    const res = await verifyOtp(phone, code).expect(401);
    expect(res.body.detail).toBe("Invalid or expired code.");
  });

  it("rejects invalid phone numbers and malformed codes (400)", async () => {
    await requestOtp("12345").expect(400);
    const [phone] = newPhone();
    await verifyOtp(phone, "12ab56").expect(400);
  });
});

describe("OTP rate limits (FR-1.12)", () => {
  it("5 requests per hour per phone", async () => {
    const [phone] = newPhone();
    for (let i = 0; i < 5; i++) await requestOtp(phone).expect(202);
    const limited = await requestOtp(phone).expect(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("20 requests per hour per IP, across phones", async () => {
    for (let i = 0; i < 20; i++) await requestOtp(newPhone()[0]).expect(202);
    await requestOtp(newPhone()[0]).expect(429);
  });
});

describe("secrets stay out of logs", () => {
  it("no delivered code or phone number appears in this run's output", () => {
    expect(deliveredCodes.length).toBeGreaterThan(5);
    const all = output.join("");
    // The console sender ran (NODE_ENV=test) and logged a suppression only.
    expect(all).toContain("sms.console.suppressed");
    for (const code of deliveredCodes) {
      expect(all.includes(`code is ${code}`), code).toBe(false);
    }
    for (const phone of usedPhones) {
      expect(all.includes(phone.slice(4)), phone).toBe(false);
    }
  });
});
