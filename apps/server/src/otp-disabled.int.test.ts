import "reflect-metadata";
import { randomInt, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Clock } from "./common/clock/clock.js";
import { ConfigService } from "./common/config/config.module.js";
import { DatabaseService } from "./common/database/database.service.js";
import { OtpDeliveryService } from "./modules/notify/otp-delivery.service.js";
import type { OutgoingSms, SmsSender } from "./modules/notify/sms.service.js";
import { startHarness, type Harness } from "./test-support/int-harness.js";

/** ADR 0017: without SMS_PROVIDER phone OTP login is switched off. */

let h: Harness;

beforeAll(async () => {
  // The harness sets no SMS_PROVIDER by default.
  h = await startHarness();
});

afterAll(async () => {
  await h?.close();
});

async function challengeCount(phone: string): Promise<number> {
  const res = await h.admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM otp_challenges WHERE phone = $1`,
    [phone],
  );
  return res.rows[0]!.n;
}

describe("phone OTP without an SMS provider", () => {
  it("is off in the parsed env", () => {
    expect(h.env.SMS_PROVIDER).toBeUndefined();
  });

  it("both routes answer a 404 problem and write nothing", async () => {
    const phone = `+88017${randomInt(10_000_000, 100_000_000)}`;
    const before = await h.redis.keys("rl:*");

    const requested = await h
      .http()
      .post("/auth/otp/request")
      .send({ phone })
      .expect(404);
    expect(requested.headers["content-type"]).toMatch(
      /application\/problem\+json/,
    );
    expect(requested.body.status).toBe(404);

    const verified = await h
      .http()
      .post("/auth/otp/verify")
      .send({ phone, code: "123456", fullName: "New User" })
      .expect(404);
    expect(verified.headers["content-type"]).toMatch(
      /application\/problem\+json/,
    );

    expect(await challengeCount(phone)).toBe(0);
    // No rate-limit counter was touched either.
    expect((await h.redis.keys("rl:*")).sort()).toEqual(before.sort());
  });

  it("the worker completes a stray sms.otp job without sending", async () => {
    const sent: OutgoingSms[] = [];
    const sender: SmsSender = {
      send: (sms) => {
        sent.push(sms);
        return Promise.resolve();
      },
    };
    const delivery = new OtpDeliveryService(
      h.app.get(DatabaseService),
      h.app.get(ConfigService),
      new Clock(),
      sender,
    );
    // An open challenge left from before the provider was removed.
    const challengeId = randomUUID();
    await h.admin.query(
      `INSERT INTO otp_challenges (id, phone, expires_at)
       VALUES ($1, $2, now() + interval '5 minutes')`,
      [challengeId, `+88017${randomInt(10_000_000, 100_000_000)}`],
    );
    await expect(delivery.deliver({ challengeId })).resolves.toBe(false);
    expect(sent).toEqual([]);
    const row = await h.admin.query<{ code_hash: string | null }>(
      `SELECT code_hash FROM otp_challenges WHERE id = $1`,
      [challengeId],
    );
    expect(row.rows[0]!.code_hash).toBeNull();
  });
});
