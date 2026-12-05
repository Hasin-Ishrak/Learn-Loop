import { Injectable, Logger } from "@nestjs/common";
import { sql, type Tx } from "@learnloop/db";
import type {
  CursorPage,
  Member,
  MembershipStatus,
  UpdateMemberRequest,
} from "@learnloop/shared";

import { isUniqueViolation } from "../../common/errors/pg-code.js";
import { ProblemException } from "../../common/errors/problem.js";
import { decodeCursor, isUuid, toPage } from "../../common/http/cursor.js";
import { TenantDb } from "../../common/tenancy/tenant-db.service.js";
import { PermissionService } from "./permission.service.js";
import { canGrantRole } from "./role-tiers.js";

interface MemberRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  role_id: string;
  role_key: string;
  role_name: string;
  role_is_system: boolean;
  branch_id: string | null;
  status: MembershipStatus;
  roll: string | null;
  created_at: Date;
}

const MEMBER_SELECT = sql`
  SELECT m.id, m.user_id, u.full_name, u.email, u.phone, m.role_id,
         r.key AS role_key, r.name AS role_name, r.is_system AS role_is_system,
         m.branch_id, m.status, m.roll, m.created_at
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  JOIN roles r ON r.id = m.role_id`;

const NOT_FOUND = () =>
  new ProblemException(404, { detail: "Member not found." });

const invalid = (path: string, message: string) =>
  new ProblemException(400, {
    title: "Validation failed",
    errors: [{ path, message }],
  });

/**
 * Members of the active institution (FR-1.6, spec 2.2). Changes follow the
 * role tiers (ADR 0012): the caller must be able to grant both the member's
 * current role and the new one, so an Admin cannot touch an Owner. The
 * institution always keeps at least one active Owner.
 */
@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly permissions: PermissionService,
  ) {}

  list(page: {
    cursor?: string | undefined;
    limit: number;
  }): Promise<CursorPage<Member>> {
    const after = decodeCursor(page.cursor);
    return this.tenantDb.run(async (tx) => {
      const rows = await tx.execute<MemberRow>(sql`
        ${MEMBER_SELECT}
        WHERE ${after ? sql`m.id > ${after}` : sql`true`}
        ORDER BY m.id LIMIT ${page.limit + 1}`);
      const { items, nextCursor } = toPage(rows.rows, page.limit);
      return { items: items.map(toMember), nextCursor };
    });
  }

  async update(
    ctx: { userId: string; institutionId: string },
    id: string,
    input: UpdateMemberRequest,
  ): Promise<Member> {
    if (!isUuid(id)) throw NOT_FOUND();
    const grantor = await this.permissions.grantorIn(
      ctx.userId,
      ctx.institutionId,
    );

    let updated: MemberRow;
    try {
      updated = await this.tenantDb.run(async (tx) => {
        // Lock the active Owners first, always in the same order, so
        // concurrent changes serialize on the "last Owner" check without
        // deadlocking on the target row.
        await tx.execute(sql`
          SELECT m.id FROM memberships m JOIN roles r ON r.id = m.role_id
          WHERE r.institution_id IS NULL AND r.key = 'owner'
            AND m.status = 'active'
          ORDER BY m.id FOR UPDATE OF m`);
        const found = await tx.execute<MemberRow>(
          sql`${MEMBER_SELECT} WHERE m.id = ${id} FOR UPDATE OF m`,
        );
        const current = found.rows[0];
        if (!current) throw NOT_FOUND();
        if (
          !canGrantRole(grantor, {
            key: current.role_key,
            isSystem: current.role_is_system,
          })
        ) {
          throw new ProblemException(403, {
            detail: "You cannot change this member.",
          });
        }

        const roleId = input.roleId ?? current.role_id;
        if (roleId !== current.role_id) {
          await this.assertGrantable(tx, grantor, ctx.institutionId, roleId);
        }
        const branchId =
          input.branchId === undefined ? current.branch_id : input.branchId;
        if (branchId && branchId !== current.branch_id) {
          const branches = await tx.execute(
            sql`SELECT 1 FROM branches WHERE id = ${branchId}`,
          );
          if (branches.rows.length === 0) {
            throw invalid("branchId", "Unknown branch");
          }
        }
        let status = current.status;
        if (input.status && input.status !== current.status) {
          if (current.status !== "active" && current.status !== "suspended") {
            throw new ProblemException(409, {
              detail: "This membership is waiting for an invite or consent.",
            });
          }
          status = input.status;
        }

        await tx.execute(sql`
          UPDATE memberships
          SET role_id = ${roleId}, branch_id = ${branchId},
              status = ${status}::membership_status, updated_at = now()
          WHERE id = ${id}`);

        const owners = await tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM memberships m
          JOIN roles r ON r.id = m.role_id
          WHERE r.institution_id IS NULL AND r.key = 'owner'
            AND m.status = 'active'`);
        if ((owners.rows[0]?.n ?? 0) === 0) {
          throw new ProblemException(409, {
            detail: "An institution needs at least one active Owner.",
          });
        }

        await this.permissions.invalidate(ctx.institutionId);
        const after = await tx.execute<MemberRow>(
          sql`${MEMBER_SELECT} WHERE m.id = ${id}`,
        );
        return after.rows[0]!;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ProblemException(409, {
          detail: "The member already has this role.",
        });
      }
      throw error;
    }
    await this.permissions.invalidateAfterCommit(ctx.institutionId);

    this.logger.log(
      {
        event: "member.updated",
        userId: ctx.userId,
        institutionId: ctx.institutionId,
        membershipId: id,
        changed: Object.keys(input),
      },
      "member updated",
    );
    return toMember(updated);
  }

  private async assertGrantable(
    tx: Tx,
    grantor: Awaited<ReturnType<PermissionService["grantorIn"]>>,
    institutionId: string,
    roleId: string,
  ): Promise<void> {
    // System roles or this institution's own roles only.
    const roles = await tx.execute<{ key: string; is_system: boolean }>(sql`
      SELECT key, is_system FROM roles
      WHERE id = ${roleId}
        AND (institution_id IS NULL OR institution_id = ${institutionId})`);
    const role = roles.rows[0];
    if (!role) throw invalid("roleId", "Unknown role");
    if (!canGrantRole(grantor, { key: role.key, isSystem: role.is_system })) {
      throw new ProblemException(403, {
        detail: "You cannot assign this role.",
      });
    }
  }
}

function toMember(row: MemberRow): Member {
  return {
    id: row.id,
    userId: row.user_id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    roleId: row.role_id,
    roleKey: row.role_key,
    roleName: row.role_name,
    branchId: row.branch_id,
    status: row.status,
    roll: row.roll,
    createdAt: new Date(row.created_at).toISOString(),
  };
}
