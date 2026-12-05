import { Injectable } from "@nestjs/common";
import { sql } from "@learnloop/db";
import type { Branch, CursorPage } from "@learnloop/shared";

import { isUniqueViolation, pgCode } from "../../common/errors/pg-code.js";
import { ProblemException } from "../../common/errors/problem.js";
import { decodeCursor, isUuid, toPage } from "../../common/http/cursor.js";
import { TenantDb } from "../../common/tenancy/tenant-db.service.js";

interface BranchRow extends Record<string, unknown> {
  id: string;
  name: string;
  created_at: Date;
  updated_at: Date;
}

const NOT_FOUND = () =>
  new ProblemException(404, { detail: "Branch not found." });

/**
 * Branches of the active institution (spec 2.2). Every query runs through
 * TenantDb, so another tenant's branch is simply not found (404).
 */
@Injectable()
export class BranchesService {
  constructor(private readonly tenantDb: TenantDb) {}

  list(page: {
    cursor?: string | undefined;
    limit: number;
  }): Promise<CursorPage<Branch>> {
    const after = decodeCursor(page.cursor);
    return this.tenantDb.run(async (tx) => {
      const rows = await tx.execute<BranchRow>(sql`
        SELECT id, name, created_at, updated_at FROM branches
        WHERE ${after ? sql`id > ${after}` : sql`true`}
        ORDER BY id LIMIT ${page.limit + 1}`);
      const { items, nextCursor } = toPage(rows.rows, page.limit);
      return { items: items.map(toBranch), nextCursor };
    });
  }

  async create(institutionId: string, name: string): Promise<Branch> {
    try {
      return await this.tenantDb.run(async (tx) => {
        const rows = await tx.execute<BranchRow>(sql`
          INSERT INTO branches (institution_id, name)
          VALUES (${institutionId}, ${name})
          RETURNING id, name, created_at, updated_at`);
        return toBranch(rows.rows[0]!);
      });
    } catch (error) {
      throw duplicateName(error);
    }
  }

  async rename(id: string, name: string): Promise<Branch> {
    if (!isUuid(id)) throw NOT_FOUND();
    let row: BranchRow | undefined;
    try {
      row = await this.tenantDb.run(async (tx) => {
        const rows = await tx.execute<BranchRow>(sql`
          UPDATE branches SET name = ${name}, updated_at = now()
          WHERE id = ${id}
          RETURNING id, name, created_at, updated_at`);
        return rows.rows[0];
      });
    } catch (error) {
      throw duplicateName(error);
    }
    if (!row) throw NOT_FOUND();
    return toBranch(row);
  }

  async remove(id: string): Promise<void> {
    if (!isUuid(id)) throw NOT_FOUND();
    let deleted: number;
    try {
      deleted = await this.tenantDb.run(async (tx) => {
        const rows = await tx.execute(
          sql`DELETE FROM branches WHERE id = ${id} RETURNING id`,
        );
        return rows.rows.length;
      });
    } catch (error) {
      if (pgCode(error) === "23503") {
        throw new ProblemException(409, {
          detail: "The branch is still used by members or invites.",
        });
      }
      throw error;
    }
    if (deleted === 0) throw NOT_FOUND();
  }
}

function duplicateName(error: unknown): unknown {
  return isUniqueViolation(error)
    ? new ProblemException(409, {
        detail: "A branch with this name already exists.",
      })
    : error;
}

function toBranch(row: BranchRow): Branch {
  return {
    id: row.id,
    name: row.name,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}
