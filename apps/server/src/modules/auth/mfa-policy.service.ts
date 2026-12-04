import { Injectable } from "@nestjs/common";
import { sql, withUser } from "@learnloop/db";
import { MFA_PRIVILEGED_ROLE_KEYS } from "@learnloop/shared";

import { DatabaseService } from "../../common/database/database.service.js";
import type { UserRow } from "./users.service.js";

/**
 * FR-1.3: an institution can make 2FA mandatory for Owner, Admin and
 * Accountant. Matched on the system role keys only (ADR 0016): a custom role
 * with the same permissions is not forced into 2FA.
 */
@Injectable()
export class MfaPolicyService {
  constructor(private readonly database: DatabaseService) {}

  /**
   * True when the user holds an active privileged membership in an
   * institution that requires 2FA: in `institutionId` when given, else in
   * any institution. Runs without a tenant (own memberships only).
   */
  async required(userId: string, institutionId?: string): Promise<boolean> {
    const keys = sql.join(
      MFA_PRIVILEGED_ROLE_KEYS.map((key) => sql`${key}`),
      sql`, `,
    );
    const rows = await withUser(this.database.db, userId, async (tx) => {
      const result = await tx.execute(sql`
        SELECT 1
        FROM memberships m
        JOIN roles r ON r.id = m.role_id
        JOIN institutions i ON i.id = m.institution_id
        WHERE m.user_id = ${userId}
          AND m.status = 'active'
          AND r.is_system AND r.key IN (${keys})
          AND i.mfa_required_for_privileged
          ${institutionId ? sql`AND m.institution_id = ${institutionId}` : sql``}
        LIMIT 1`);
      return result.rows;
    });
    return rows.length > 0;
  }

  /** The user may not act in this institution until they turn on 2FA. */
  async blocks(user: UserRow, institutionId: string): Promise<boolean> {
    return (
      user.totpEnabledAt === null &&
      (await this.required(user.id, institutionId))
    );
  }
}
