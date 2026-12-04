import { randomUUID } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { sql, withTenant, withUser } from "@learnloop/db";
import type {
  CursorPage,
  Institution,
  MembershipStatus,
  MyInstitution,
  UpdateInstitutionRequest,
} from "@learnloop/shared";

import { DatabaseService } from "../../common/database/database.service.js";
import { ProblemException } from "../../common/errors/problem.js";
import { decodeCursor, toPage } from "../../common/http/cursor.js";
import { TenantDb } from "../../common/tenancy/tenant-db.service.js";
import { UsersService } from "../auth/users.service.js";

interface InstitutionRow extends Record<string, unknown> {
  id: string;
  name: string;
  timezone: string;
  mfa_required_for_privileged: boolean;
  created_at: Date;
}

interface MembershipRow extends Record<string, unknown> {
  id: string;
  institution_id: string;
  role_id: string;
  role_key: string;
  role_name: string;
  branch_id: string | null;
  status: MembershipStatus;
}

@Injectable()
export class InstitutionsService {
  private readonly logger = new Logger(InstitutionsService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly tenantDb: TenantDb,
    private readonly users: UsersService,
  ) {}

  /**
   * FR-1.4: any signed-in user may create an institution and becomes its
   * Owner. The id is generated here and set as the tenant context before
   * the insert, so the rows pass the RLS WITH CHECK (no SECURITY DEFINER).
   * System roles are shared rows (institution_id NULL): nothing to copy.
   */
  async create(userId: string, name: string): Promise<Institution> {
    const institutionId = randomUUID();
    const row = await withTenant(
      this.database.db,
      { institutionId, userId },
      async (tx) => {
        const inserted = await tx.execute<InstitutionRow>(sql`
          INSERT INTO institutions (id, name) VALUES (${institutionId}, ${name})
          RETURNING id, name, timezone, mfa_required_for_privileged, created_at`);
        await tx.execute(sql`
          INSERT INTO memberships (institution_id, user_id, role_id, status)
          SELECT ${institutionId}, ${userId}, r.id, 'active'
          FROM roles r WHERE r.institution_id IS NULL AND r.key = 'owner'`);
        return inserted.rows[0]!;
      },
    );
    this.logger.log(
      { event: "institution.created", userId, institutionId },
      "institution created",
    );
    return toInstitution(row);
  }

  /**
   * Updates the active institution. Turning on mandatory 2FA (FR-1.3) needs
   * 2FA on the caller's own account first, so they cannot lock themselves out.
   */
  async update(
    userId: string,
    institutionId: string,
    input: UpdateInstitutionRequest,
  ): Promise<Institution> {
    if (input.mfaRequiredForPrivileged === true) {
      const user = await this.users.findById(userId);
      if (!user?.totpEnabledAt) {
        throw new ProblemException(409, {
          detail:
            "Turn on two-factor authentication for your own account first.",
        });
      }
    }
    const row = await this.tenantDb.run(async (tx) => {
      const rows = await tx.execute<InstitutionRow>(sql`
        UPDATE institutions
        SET timezone = COALESCE(${input.timezone ?? null}, timezone),
            mfa_required_for_privileged = COALESCE(
              ${input.mfaRequiredForPrivileged ?? null}::boolean,
              mfa_required_for_privileged),
            updated_at = now()
        WHERE id = ${institutionId}
        RETURNING id, name, timezone, mfa_required_for_privileged, created_at`);
      return rows.rows[0];
    });
    if (!row)
      throw new ProblemException(404, { detail: "Institution not found." });
    this.logger.log(
      {
        event: "institution.updated",
        userId,
        institutionId,
        fields: Object.keys(input),
      },
      "institution settings changed",
    );
    return toInstitution(row);
  }

  /** FR-1.4: the institutions the user belongs to, with their memberships. */
  async mine(
    userId: string,
    page: { cursor?: string | undefined; limit: number },
  ): Promise<CursorPage<MyInstitution>> {
    const after = decodeCursor(page.cursor);
    return withUser(this.database.db, userId, async (tx) => {
      const institutions = await tx.execute<InstitutionRow>(sql`
        SELECT id, name, timezone, mfa_required_for_privileged, created_at
        FROM institutions
        WHERE ${after ? sql`id > ${after}` : sql`true`}
        ORDER BY id
        LIMIT ${page.limit + 1}`);
      const { items, nextCursor } = toPage(institutions.rows, page.limit);
      if (items.length === 0) return { items: [], nextCursor };

      const ids = items.map((i) => i.id);
      const memberships = await tx.execute<MembershipRow>(sql`
        SELECT m.id, m.institution_id, m.role_id, r.key AS role_key,
               r.name AS role_name, m.branch_id, m.status
        FROM memberships m
        JOIN roles r ON r.id = m.role_id
        WHERE m.user_id = ${userId}
          AND m.institution_id IN (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
        ORDER BY m.created_at, m.id`);

      return {
        items: items.map((i) => ({
          id: i.id,
          name: i.name,
          timezone: i.timezone,
          memberships: memberships.rows
            .filter((m) => m.institution_id === i.id)
            .map((m) => ({
              id: m.id,
              roleId: m.role_id,
              roleKey: m.role_key,
              roleName: m.role_name,
              branchId: m.branch_id,
              status: m.status,
            })),
        })),
        nextCursor,
      };
    });
  }
}

function toInstitution(row: InstitutionRow): Institution {
  return {
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    mfaRequiredForPrivileged: row.mfa_required_for_privileged,
    createdAt: new Date(row.created_at).toISOString(),
  };
}
