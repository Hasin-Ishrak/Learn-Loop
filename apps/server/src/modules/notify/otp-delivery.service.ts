import { Injectable, Logger } from "@nestjs/common";
import { sql } from "@learnloop/db";
import type { SmsOtpJob } from "@learnloop/shared";

import { Clock } from "../../common/clock/clock.js";
import { ConfigService } from "../../common/config/config.module.js";
import { hashOtpCode, newOtpCode } from "../../common/crypto/otp-code.js";
import { DatabaseService } from "../../common/database/database.service.js";
import { SmsSender } from "./sms.service.js";

/**
 * Worker side of a phone OTP (ADR 0015). The code is minted HERE, right
 * before sending; only its HMAC is stored. A retried job mints a new code,
 * which replaces the earlier one. Closed or expired challenges are skipped.
 * Without SMS_PROVIDER (ADR 0017) a job that still arrives is completed
 * without sending, so it never retries or crash-loops.
 */
@Injectable()
export class OtpDeliveryService {
  private readonly logger = new Logger(OtpDeliveryService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
    private readonly clock: Clock,
    private readonly sms: SmsSender,
  ) {}

  /** Returns false when there is nothing to send. */
  async deliver(job: SmsOtpJob): Promise<boolean> {
    const pepper = this.config.get("OTP_PEPPER");
    if (this.config.get("SMS_PROVIDER") === undefined || !pepper) {
      this.logger.warn(
        { event: "otp.sms.disabled", challengeId: job.challengeId },
        "No SMS provider configured; OTP job dropped",
      );
      return false;
    }
    const code = newOtpCode();
    const codeHash = hashOtpCode(pepper, job.challengeId, code);
    const rows = await this.database.db.execute<{
      phone: string;
      expires_at: Date;
    }>(sql`
      UPDATE otp_challenges SET code_hash = ${codeHash}
      WHERE id = ${job.challengeId}
        AND consumed_at IS NULL AND invalidated_at IS NULL
        AND expires_at > ${this.clock.now()}
      RETURNING phone, expires_at`);
    const challenge = rows.rows[0];
    if (!challenge) {
      this.logger.log(
        { event: "otp.sms.skipped", challengeId: job.challengeId },
        "OTP challenge closed or expired; nothing to send",
      );
      return false;
    }
    const minutes = Math.max(
      1,
      Math.round(
        (new Date(challenge.expires_at).getTime() -
          this.clock.now().getTime()) /
          60_000,
      ),
    );
    await this.sms.send({
      to: challenge.phone,
      text: `Your LearnLoop code is ${code}. It expires in ${minutes} minutes. Never share it with anyone.`,
    });
    this.logger.log(
      { event: "otp.sms.sent", challengeId: job.challengeId },
      "OTP SMS sent",
    );
    return true;
  }
}
