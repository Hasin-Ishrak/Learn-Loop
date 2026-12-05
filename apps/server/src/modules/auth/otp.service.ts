import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger } from "@nestjs/common";
import { sql } from "@learnloop/db";
import {
  NOTIFY_JOBS,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  QUEUE_NAMES,
  type OtpRequest,
  type OtpRequestResponse,
  type OtpVerify,
  type SmsOtpJob,
} from "@learnloop/shared";
import type { Queue } from "bullmq";

import { Clock } from "../../common/clock/clock.js";
import { ConfigService } from "../../common/config/config.module.js";
import { otpCodeMatches } from "../../common/crypto/otp-code.js";
import { DatabaseService } from "../../common/database/database.service.js";
import { ProblemException } from "../../common/errors/problem.js";
import { requireE164 } from "../../common/phone/phone.js";
import { RateLimitService } from "../../common/rate-limit/rate-limit.service.js";
import { AuthService, type LoginOutcome } from "./auth.service.js";
import { DuplicateUserError, UsersService } from "./users.service.js";

/** FR-1.12 limits for sending codes. */
const OTP_RATE_LIMITS = {
  requestPerIp: { name: "otp-ip", limit: 20, windowSeconds: 60 * 60 },
  requestPerPhone: { name: "otp-phone", limit: 5, windowSeconds: 60 * 60 },
} as const;

/** The single answer for every failed verification. */
const INVALID_CODE = "Invalid or expired code.";

/**
 * Phone OTP login and signup (FR-1.1, ADR 0015).
 *
 * `request` stores a challenge without a code and queues `sms.otp` with the
 * challenge id only; the worker mints the code and stores its HMAC. It does
 * the same work and gives the same answer whether or not the phone has an
 * account. `verify` counts the attempt atomically, compares in constant time
 * and consumes the challenge with a conditional UPDATE (single use).
 *
 * Off without SMS_PROVIDER (ADR 0017): the controller calls
 * `requireEnabled` first, so both routes answer 404 before any work.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
    private readonly clock: Clock,
    private readonly rateLimit: RateLimitService,
    private readonly users: UsersService,
    private readonly auth: AuthService,
    @InjectQueue(QUEUE_NAMES.notify) private readonly notify: Queue,
  ) {}

  /** True when an SMS provider is configured (env guarantees OTP_PEPPER). */
  get enabled(): boolean {
    return this.config.get("SMS_PROVIDER") !== undefined;
  }

  /** RFC 9457 404 when phone OTP is off, like Google login (ADR 0016). */
  requireEnabled(): void {
    if (!this.enabled) throw new ProblemException(404);
  }

  async request(input: OtpRequest, ip: string): Promise<OtpRequestResponse> {
    await this.rateLimit.consume(OTP_RATE_LIMITS.requestPerIp, ip);
    const phone = requireE164(input.phone);
    await this.rateLimit.consume(OTP_RATE_LIMITS.requestPerPhone, phone);

    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + OTP_TTL_SECONDS * 1000);
    const challengeId = await this.database.db.transaction(async (tx) => {
      // Serialize requests for one phone so only one challenge stays open.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${phone}))`);
      await tx.execute(sql`
        UPDATE otp_challenges SET invalidated_at = ${now}
        WHERE phone = ${phone}
          AND consumed_at IS NULL AND invalidated_at IS NULL`);
      const rows = await tx.execute<{ id: string }>(sql`
        INSERT INTO otp_challenges (phone, expires_at, created_at)
        VALUES (${phone}, ${expiresAt}, ${now})
        RETURNING id`);
      return rows.rows[0]!.id;
    });

    const job: SmsOtpJob = { challengeId };
    await this.notify.add(NOTIFY_JOBS.smsOtp, job, {
      jobId: `otp-${challengeId}`,
    });
    this.logger.log(
      { event: "auth.otp.requested", challengeId },
      "OTP requested",
    );
    return { expiresIn: OTP_TTL_SECONDS };
  }

  async verify(input: OtpVerify): Promise<LoginOutcome> {
    const phone = requireE164(input.phone);
    const now = this.clock.now();

    // One attempt is counted per call, on the newest open challenge only.
    const attempted = await this.database.db.execute<{
      id: string;
      code_hash: string;
    }>(sql`
      UPDATE otp_challenges SET attempts = attempts + 1
      WHERE id = (
          SELECT id FROM otp_challenges
          WHERE phone = ${phone}
            AND consumed_at IS NULL AND invalidated_at IS NULL
          ORDER BY created_at DESC LIMIT 1)
        AND consumed_at IS NULL AND invalidated_at IS NULL
        AND code_hash IS NOT NULL
        AND expires_at > ${now}
        AND attempts < ${OTP_MAX_ATTEMPTS}
      RETURNING id, code_hash`);
    const challenge = attempted.rows[0];
    if (
      !challenge ||
      !otpCodeMatches(
        this.pepper(),
        challenge.id,
        input.code,
        challenge.code_hash,
      )
    ) {
      this.logger.warn(
        { event: "auth.otp.failed", challengeId: challenge?.id },
        "OTP verification failed",
      );
      throw new ProblemException(401, { detail: INVALID_CODE });
    }

    let user = await this.users.findByPhone(phone);
    if (!user && !input.fullName) {
      // Only reachable with the right code, i.e. by the phone's owner. The
      // challenge stays open so the same code can be sent again with a name.
      throw new ProblemException(400, {
        title: "Validation failed",
        detail: "No account uses this phone yet. Send fullName to create one.",
        errors: [{ path: "fullName", message: "Required for a new account" }],
      });
    }

    const consumed = await this.database.db.execute(sql`
      UPDATE otp_challenges SET consumed_at = ${now}
      WHERE id = ${challenge.id}
        AND consumed_at IS NULL AND invalidated_at IS NULL
      RETURNING id`);
    if (consumed.rows.length === 0) {
      throw new ProblemException(401, { detail: INVALID_CODE });
    }

    let created = false;
    if (!user) {
      try {
        user = await this.users.createWithPhone({
          phone,
          fullName: input.fullName!,
        });
        created = true;
      } catch (error) {
        if (!(error instanceof DuplicateUserError)) throw error;
        user = await this.users.findByPhone(phone);
      }
    }
    if (!user || user.status !== "active") {
      this.logger.warn(
        { event: "auth.otp.failed", userId: user?.id, reason: "inactive" },
        "OTP login refused",
      );
      throw new ProblemException(401, { detail: INVALID_CODE });
    }

    this.logger.log(
      {
        event: created ? "auth.otp.signup" : "auth.otp.login",
        userId: user.id,
      },
      created ? "user signed up by phone" : "login by phone",
    );
    if (created) {
      return {
        kind: "session",
        session: await this.auth.startSession(user.id),
      };
    }
    return this.auth.completeLogin(user);
  }

  private pepper(): string {
    const pepper = this.config.get("OTP_PEPPER");
    if (!pepper) throw new Error("OTP_PEPPER is not configured");
    return pepper;
  }
}
