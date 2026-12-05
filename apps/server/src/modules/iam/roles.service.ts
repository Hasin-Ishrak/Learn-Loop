import { Injectable, Logger } from "@nestjs/common";
import { sql, type Tx } from "@learnloop/db";
import type {
  CreateRoleRequest,
  CursorPage,
  PermissionKey,
  Role,
  UpdateRoleRequest,
} from "@learnloop/shared";

import { isUniqueViolation, pgCode } from "../../common/errors/pg-code.js";
import { ProblemException } from "../../common/errors/problem.js";
import { decodeCursor, isUuid, toPage } from "../../common/http/cursor.js";
import { TenantDb } from "../../common/tenancy/tenant-db.service.js";
import { PermissionService } from "./permission.service.js";

interface RoleRow extends Record<string, unknown> {
  id: string;
  key: string;
  name: string;
  is_system: boolean;
  permissions: string[];
  created_at: Date;
}

const NOT_FOUND = () =>
  new ProblemException(404, { detail: "Role not found." });

/**
 * Roles visible in the active institution: the seeded system roles plus the
 * institution's custom roles (spec 2.4). Only custom roles can be written;
 * RLS rejects writes to system rows anyway (institution_id NULL).
 */
@Injectable()
export class RolesService {
  private readonly logger = new Logger(RolesService.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly permissions: PermissionService,
  ) {}

  list(
    institutionId: string,
    page: { cursor?: string | undefined; limit: number },
  ): Promise<CursorPage<Role>> {
    const after = decodeCursor(page.cursor);
    return this.tenantDb.run(async (tx) => {
      const rows = await selectRoles(
        tx,
        sql`(r.institution_id IS NULL OR r.institution_id = ${institutionId})
            AND ${after ? sql`r.id > ${after}` : sql`true`}`,
        page.limit + 1,
      );
      const { items, nextCursor } = toPage(rows, page.limit);
      return { items: items.map(toRole), nextCursor };
    });
  }

  async create(
    ctx: { userId: string; institutionId: string },
    input: CreateRoleRequest,
  ): Promise<Role> {
    let role: RoleRow;
    try {
      role = await this.tenantDb.run(async (tx) => {
        const inserted = await tx.execute<{ id: string }>(sql`
          INSERT INTO roles (institution_id, key, name, is_system)
          VALUES (${ctx.institutionId}, ${input.key}, ${input.name}, false)
          RETURNING id`);
        const id = inserted.rows[0]!.id;
        await insertPermissions(tx, ctx.institutionId, id, input.permissions);
        return (await selectRoles(tx, sql`r.id = ${id}`, 1))[0]!;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ProblemException(409, {
          detail: "A role with this key already exists.",
        });
      }
      throw error;
    }
    this.logger.log(
      {
        event: "role.created",
        userId: ctx.userId,
        institutionId: ctx.institutionId,
        roleId: role.id,
      },
      "role created",
    );
    return toRole(role);
  }

  async update(
    ctx: { userId: string; institutionId: string },
    id: string,
    input: UpdateRoleRequest,
  ): Promise<Role> {
    if (!isUuid(id)) throw NOT_FOUND();
    const role = await this.tenantDb.run(async (tx) => {
      await lockCustomRole(tx, ctx.institutionId, id);
      if (input.name !== undefined) {
        await tx.execute(
          sql`UPDATE roles SET name = ${input.name} WHERE id = ${id}`,
        );
      }
      if (input.permissions !== undefined) {
        await tx.execute(
          sql`DELETE FROM role_permissions WHERE role_id = ${id}`,
        );
        await insertPermissions(tx, ctx.institutionId, id, input.permissions);
        // Members holding this role change permissions: drop every cached set.
        await this.permissions.invalidate(ctx.institutionId);
      }
      return (await selectRoles(tx, sql`r.id = ${id}`, 1))[0]!;
    });
    if (input.permissions !== undefined) {
      await this.permissions.invalidateAfterCommit(ctx.institutionId);
    }
    this.logger.log(
      {
        event: "role.updated",
        userId: ctx.userId,
        institutionId: ctx.institutionId,
        roleId: id,
        changed: Object.keys(input),
      },
      "role updated",
    );
    return toRole(role);
  }

  async remove(
    ctx: { userId: string; institutionId: string },
    id: string,
  ): Promise<void> {
    if (!isUuid(id)) throw NOT_FOUND();
    try {
      await this.tenantDb.run(async (tx) => {
        await lockCustomRole(tx, ctx.institutionId, id);
        await tx.execute(sql`DELETE FROM roles WHERE id = ${id}`);
      });
    } catch (error) {
      if (pgCode(error) === "23503") {
        throw new ProblemException(409, {
          detail: "The role is still assigned to members or invites.",
        });
      }
      throw error;
    }
    this.logger.log(
      {
        event: "role.deleted",
        userId: ctx.userId,
        institutionId: ctx.institutionId,
        roleId: id,
      },
      "role deleted",
    );
  }
}

/** 404 for unknown/foreign roles, 403 for system roles. */
async function lockCustomRole(
  tx: Tx,
  institutionId: string,
  id: string,
): Promise<void> {
  const found = await tx.execute<{ is_system: boolean }>(sql`
    SELECT is_system FROM roles
    WHERE id = ${id}
      AND (institution_id IS NULL OR institution_id = ${institutionId})`);
  const role = found.rows[0];
  if (!role) throw NOT_FOUND();
  if (role.is_system) {
    throw new ProblemException(403, {
      detail: "System roles cannot be changed.",
    });
  }
  await tx.execute(sql`SELECT id FROM roles WHERE id = ${id} FOR UPDATE`);
}

async function insertPermissions(
  tx: Tx,
  institutionId: string,
  roleId: string,
  keys: readonly PermissionKey[],
): Promise<void> {
  if (keys.length === 0) return;
  const values = sql.join(
    keys.map((key) => sql`(${roleId}, ${key}, ${institutionId})`),
    sql`, `,
  );
  await tx.execute(sql`
    INSERT INTO role_permissions (role_id, permission_key, institution_id)
    VALUES ${values}`);
}

async function selectRoles(
  tx: Tx,
  where: ReturnType<typeof sql>,
  limit: number,
): Promise<RoleRow[]> {
  const rows = await tx.execute<RoleRow>(sql`
    SELECT r.id, r.key, r.name, r.is_system, r.created_at,
           coalesce(array_agg(rp.permission_key ORDER BY rp.permission_key)
                    FILTER (WHERE rp.permission_key IS NOT NULL), '{}')
             AS permissions
    FROM roles r
    LEFT JOIN role_permissions rp ON rp.role_id = r.id
    WHERE ${where}
    GROUP BY r.id
    ORDER BY r.id
    LIMIT ${limit}`);
  return rows.rows;
}

function toRole(row: RoleRow): Role {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    isSystem: row.is_system,
    permissions: row.permissions as PermissionKey[],
    createdAt: new Date(row.created_at).toISOString(),
  };
}
