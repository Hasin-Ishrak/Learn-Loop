import { randomBytes } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { sql } from "@learnloop/db";
import {
  RECOVERY_CODE_COUNT,
  type TwoFactorEnrollResponse,
  type TwoFactorVerifyResponse,
} from "@learnloop/shared";

import { Clock } from "../../common/clock/clock.js";
import {
  formatRecoveryCode,
  newRecoveryCode,
} from "../../common/crypto/recovery-code.js";
import { SecretBox } from "../../common/crypto/secret-box.js";
import {
  base32Encode,
  matchTotp,
  otpauthUri,
} from "../../common/crypto/totp.js";
import { DatabaseService } from "../../common/database/database.service.js";
import { ProblemException } from "../../common/errors/problem.js";
import { RateLimitService } from "../../common/rate-limit/rate-limit.service.js";
import { MfaPolicyService } from "./mfa-policy.service.js";
import { PasswordService } from "./password.service.js";
import { UsersService, type UserRow } from "./users.service.js";

/** Second-factor guesses per user, across challenge, verify and disable. */
export const MFA_RATE_LIMIT = {
  name: "mfa",
  limit: 10,
  windowSeconds: 15 * 60,
} as const;

export const INVALID_SECOND_FACTOR = "Invalid code.";
const ISSUER = "LearnLoop";

/** AES-GCM authenticated data: a secret only decrypts for its own user. */
function secretContext(userId: string): string {
  return `totp:${userId}`;
}

/**
 * TOTP 2FA (FR-1.3, ADR 0016). Secrets are 20 random bytes, stored
 * AES-256-GCM encrypted. A code's 30 s step must be newer than the last
 * accepted one (no replay). Recovery codes are Argon2id hashed, single use.
 */
@Injectable()
export class TwoFactorService {
  private readonly logger = new Logger(TwoFactorService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly users: UsersService,
    private readonly box: SecretBox,
    private readonly passwords: PasswordService,
    private readonly clock: Clock,
    private readonly rateLimit: RateLimitService,
    private readonly mfaPolicy: MfaPolicyService,
  ) {}

  /** Starts (or restarts) enrolment; 2FA is on only after verify. */
  async enroll(userId: string): Promise<TwoFactorEnrollResponse> {
    const user = await this.requireUser(userId);
    if (user.totpEnabledAt) {
      throw new ProblemException(409, {
        detail: "Two-factor authentication is already on.",
      });
    }
    const secret = randomBytes(20);
    const updated = await this.database.db.execute(sql`
      UPDATE users
      SET totp_secret_enc = ${this.box.encrypt(secret, secretContext(userId))},
          totp_last_step = NULL, updated_at = ${this.clock.now()}
      WHERE id = ${userId} AND totp_enabled_at IS NULL
      RETURNING id`);
    if (updated.rows.length === 0) {
      throw new ProblemException(409, {
        detail: "Two-factor authentication is already on.",
      });
    }
    this.logger.log(
      { event: "auth.2fa.enroll_started", userId },
      "2FA enrolment started",
    );
    return {
      secret: base32Encode(secret),
      otpauthUri: otpauthUri({
        secret,
        account: user.email ?? user.phone ?? user.id,
        issuer: ISSUER,
      }),
    };
  }

  /** Confirms enrolment with a first code; returns the recovery codes once. */
  async confirm(
    userId: string,
    code: string,
  ): Promise<TwoFactorVerifyResponse> {
    await this.rateLimit.consume(MFA_RATE_LIMIT, userId);
    const user = await this.requireUser(userId);
    if (user.totpEnabledAt || !user.totpSecretEnc) {
      throw new ProblemException(409, {
        detail: user.totpEnabledAt
          ? "Two-factor authentication is already on."
          : "Start enrolment first.",
      });
    }
    const step = matchTotp(this.secretOf(user), code, this.clock.now());
    if (step === null) {
      this.logger.warn({ event: "auth.2fa.failed", userId }, "2FA code wrong");
      throw new ProblemException(400, { detail: INVALID_SECOND_FACTOR });
    }

    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const hashes = await Promise.all(codes.map((c) => this.passwords.hash(c)));
    const now = this.clock.now();
    const enabled = await this.database.db.transaction(async (tx) => {
      // Only the secret that was just checked, and only once (races).
      const updated = await tx.execute(sql`
        UPDATE users
        SET totp_enabled_at = ${now}, totp_last_step = ${step}, updated_at = ${now}
        WHERE id = ${userId} AND totp_enabled_at IS NULL
          AND totp_secret_enc = ${user.totpSecretEnc}
        RETURNING id`);
      if (updated.rows.length === 0) return false;
      await tx.execute(
        sql`DELETE FROM totp_recovery_codes WHERE user_id = ${userId}`,
      );
      await tx.execute(sql`
        INSERT INTO totp_recovery_codes (user_id, code_hash)
        VALUES ${sql.join(
          hashes.map((h) => sql`(${userId}, ${h})`),
          sql`, `,
        )}`);
      return true;
    });
    if (!enabled) {
      throw new ProblemException(409, { detail: "Start enrolment first." });
    }
    this.logger.log({ event: "auth.2fa.enabled", userId }, "2FA turned on");
    return { recoveryCodes: codes.map(formatRecoveryCode) };
  }

  /** Turns 2FA off with a TOTP or recovery code, unless an institution needs it. */
  async disable(userId: string, code: string): Promise<void> {
    await this.rateLimit.consume(MFA_RATE_LIMIT, userId);
    const user = await this.requireUser(userId);
    if (!user.totpEnabledAt) {
      throw new ProblemException(409, {
        detail: "Two-factor authentication is off.",
      });
    }
    if (await this.mfaPolicy.required(userId)) {
      throw new ProblemException(403, {
        detail:
          "An institution you belong to requires two-factor authentication for your role.",
      });
    }
    if (!(await this.checkSecondFactor(user, code))) {
      throw new ProblemException(400, { detail: INVALID_SECOND_FACTOR });
    }
    await this.database.db.transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE users
        SET totp_secret_enc = NULL, totp_enabled_at = NULL,
            totp_last_step = NULL, updated_at = ${this.clock.now()}
        WHERE id = ${userId}`);
      await tx.execute(
        sql`DELETE FROM totp_recovery_codes WHERE user_id = ${userId}`,
      );
    });
    this.logger.log({ event: "auth.2fa.disabled", userId }, "2FA turned off");
  }

  /**
   * True when `code` is a fresh TOTP code (its step newer than the last
   * accepted one, recorded atomically) or an unused recovery code (marked
   * used atomically). Callers apply MFA_RATE_LIMIT first.
   */
  async checkSecondFactor(user: UserRow, code: string): Promise<boolean> {
    if (!user.totpEnabledAt || !user.totpSecretEnc) return false;
    if (/^\d{6}$/.test(code)) {
      const step = matchTotp(this.secretOf(user), code, this.clock.now());
      if (step === null) return this.fail(user.id, "totp");
      const accepted = await this.database.db.execute(sql`
        UPDATE users SET totp_last_step = ${step}
        WHERE id = ${user.id} AND totp_enabled_at IS NOT NULL
          AND (totp_last_step IS NULL OR totp_last_step < ${step})
        RETURNING id`);
      if (accepted.rows.length === 0) return this.fail(user.id, "replay");
      return true;
    }

    // Recovery code, already normalised by RecoveryCodeSchema.
    const rows = await this.database.db.execute<{
      id: string;
      code_hash: string;
    }>(sql`
      SELECT id, code_hash FROM totp_recovery_codes
      WHERE user_id = ${user.id} AND used_at IS NULL`);
    for (const row of rows.rows) {
      if (!(await this.passwords.verify(row.code_hash, code))) continue;
      const used = await this.database.db.execute(sql`
        UPDATE totp_recovery_codes SET used_at = ${this.clock.now()}
        WHERE id = ${row.id} AND used_at IS NULL
        RETURNING id`);
      if (used.rows.length === 0) return this.fail(user.id, "recovery_reused");
      this.logger.log(
        { event: "auth.2fa.recovery_code_used", userId: user.id },
        "recovery code used",
      );
      return true;
    }
    return this.fail(user.id, "recovery");
  }

  private fail(userId: string, reason: string): false {
    this.logger.warn(
      { event: "auth.2fa.failed", userId, reason },
      "second factor rejected",
    );
    return false;
  }

  private secretOf(user: UserRow): Buffer {
    return this.box.decrypt(user.totpSecretEnc!, secretContext(user.id));
  }

  private async requireUser(userId: string): Promise<UserRow> {
    const user = await this.users.findById(userId);
    if (!user) throw new ProblemException(401);
    return user;
  }
}
