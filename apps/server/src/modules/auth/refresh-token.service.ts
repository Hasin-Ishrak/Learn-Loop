import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { refreshTokens, sql } from "@learnloop/db";

import { ConfigService } from "../../common/config/config.module.js";
import { DatabaseService } from "../../common/database/database.service.js";

/**
 * A second use of a token within this window after its rotation is treated
 * as a benign race (two tabs refreshing at once): the loser gets 401 but the
 * family survives. Any later reuse is theft and revokes the family (ADR 0010).
 */
export const REUSE_GRACE_SECONDS = 10;

export type RotateResult =
  | {
      ok: true;
      token: string;
      userId: string;
      activeInstitutionId: string | null;
    }
  | {
      ok: false;
      reason:
        "unknown" | "expired" | "revoked" | "race" | "reuse" | "wrong_user";
      userId?: string;
    };

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

interface TokenRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  family_id: string;
  active_institution_id: string | null;
  used_at: Date | null;
  revoked_at: Date | null;
  expires_at: Date;
  used_seconds_ago: number | null;
}

/**
 * Refresh tokens (FR-1.2): 256-bit random values, stored only as SHA-256
 * hashes, rotated on every use, grouped into families for reuse detection.
 */
@Injectable()
export class RefreshTokenService {
  private readonly logger = new Logger(RefreshTokenService.name);
  readonly ttlSeconds: number;

  constructor(
    private readonly database: DatabaseService,
    config: ConfigService,
  ) {
    this.ttlSeconds = config.get("REFRESH_TOKEN_TTL_SECONDS");
  }

  /** Starts a new family (a fresh login). Returns the raw token. */
  async issue(
    userId: string,
    activeInstitutionId: string | null,
  ): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await this.database.db.insert(refreshTokens).values({
      userId,
      familyId: randomUUID(),
      tokenHash: hashRefreshToken(token),
      activeInstitutionId,
      expiresAt: new Date(Date.now() + this.ttlSeconds * 1000),
    });
    return token;
  }

  /**
   * Rotates `token`. Options (institution switching, Module 1.3):
   * - `userId`: only rotate if the token belongs to this user;
   * - `activeInstitutionId`: the child carries this claim instead.
   *
   * Race-safe: the conditional UPDATE only succeeds while the
   * row is unused and unrevoked, and the row lock makes a concurrent second
   * UPDATE wait, then match zero rows. Claim + child insert share one
   * transaction, so a failed insert never burns the old token.
   */
  async rotate(
    token: string,
    options: { userId?: string; activeInstitutionId?: string | null } = {},
  ): Promise<RotateResult> {
    const tokenHash = hashRefreshToken(token);
    const userFilter = options.userId
      ? sql`AND user_id = ${options.userId}`
      : sql``;

    const rotated = await this.database.db.transaction(async (tx) => {
      const claimed = await tx.execute<TokenRow>(sql`
        UPDATE refresh_tokens SET used_at = now()
        WHERE token_hash = ${tokenHash}
          AND used_at IS NULL
          AND revoked_at IS NULL
          AND expires_at > now()
          ${userFilter}
        RETURNING id, user_id, family_id, active_institution_id`);
      const row = claimed.rows[0];
      if (!row) return undefined;

      const activeInstitutionId =
        options.activeInstitutionId !== undefined
          ? options.activeInstitutionId
          : row.active_institution_id;
      const next = randomBytes(32).toString("base64url");
      await tx.insert(refreshTokens).values({
        userId: row.user_id,
        familyId: row.family_id,
        parentId: row.id,
        tokenHash: hashRefreshToken(next),
        activeInstitutionId,
        expiresAt: new Date(Date.now() + this.ttlSeconds * 1000),
      });
      return {
        ok: true as const,
        token: next,
        userId: row.user_id,
        activeInstitutionId,
      };
    });
    if (rotated) return rotated;

    // Not rotatable: find out why.
    const found = await this.database.db.execute<TokenRow>(sql`
      SELECT id, user_id, family_id, used_at, revoked_at, expires_at,
             extract(epoch FROM now() - used_at)::float8 AS used_seconds_ago
      FROM refresh_tokens WHERE token_hash = ${tokenHash}`);
    const row = found.rows[0];
    if (!row) return { ok: false, reason: "unknown" };
    // Someone else's cookie next to this user's access token: refuse, and
    // do not touch that family (it is not this caller's to revoke).
    if (options.userId && row.user_id !== options.userId) {
      return { ok: false, reason: "wrong_user" };
    }
    if (row.revoked_at) {
      return { ok: false, reason: "revoked", userId: row.user_id };
    }
    if (row.used_at) {
      if ((row.used_seconds_ago ?? Infinity) <= REUSE_GRACE_SECONDS) {
        return { ok: false, reason: "race", userId: row.user_id };
      }
      await this.revokeFamily(row.family_id, "reuse");
      this.logger.warn(
        { event: "auth.refresh.reuse", userId: row.user_id },
        "refresh token reuse detected; family revoked",
      );
      return { ok: false, reason: "reuse", userId: row.user_id };
    }
    return { ok: false, reason: "expired", userId: row.user_id };
  }

  /** Drops the active-institution claim carried by a (fresh) token. */
  async clearActiveInstitution(token: string): Promise<void> {
    await this.database.db.execute(sql`
      UPDATE refresh_tokens SET active_institution_id = NULL
      WHERE token_hash = ${hashRefreshToken(token)}`);
  }

  /** Revokes the family of `token` (logout). Unknown tokens are ignored. */
  async revokeByToken(token: string, reason: string): Promise<void> {
    await this.database.db.execute(sql`
      UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = ${reason}
      WHERE revoked_at IS NULL AND family_id = (
        SELECT family_id FROM refresh_tokens
        WHERE token_hash = ${hashRefreshToken(token)})`);
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    await this.database.db.execute(sql`
      UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = ${reason}
      WHERE family_id = ${familyId} AND revoked_at IS NULL`);
  }

  /** Revokes every family of a user (logout-all). */
  async revokeAllForUser(userId: string, reason: string): Promise<void> {
    await this.database.db.execute(sql`
      UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = ${reason}
      WHERE user_id = ${userId} AND revoked_at IS NULL`);
  }
}
