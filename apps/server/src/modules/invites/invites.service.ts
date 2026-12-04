import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger } from "@nestjs/common";
import { sql, withLookup, withTenant } from "@learnloop/db";
import {
  INVITE_TTL_SECONDS,
  NOTIFY_JOBS,
  QUEUE_NAMES,
  type AcceptInviteResponse,
  type CreateInviteRequest,
  type CursorPage,
  type EmailInviteJob,
  type Invite,
} from "@learnloop/shared";
import type { Queue } from "bullmq";

import { hashSecretToken } from "../../common/crypto/secret-token.js";
import { DatabaseService } from "../../common/database/database.service.js";
import { ProblemException } from "../../common/errors/problem.js";
import { decodeCursor, toPage } from "../../common/http/cursor.js";
import { RateLimitService } from "../../common/rate-limit/rate-limit.service.js";
import { TenantDb } from "../../common/tenancy/tenant-db.service.js";
import { UsersService } from "../auth/users.service.js";
import { PermissionService } from "../iam/permission.service.js";
import { canGrantRole } from "../iam/role-tiers.js";

/** FR-1.12: invite tokens are secrets; slow down guessing per user. */
export const ACCEPT_RATE_LIMIT = {
  name: "invite-accept",
  limit: 10,
  windowSeconds: 15 * 60,
} as const;

interface InviteRow extends Record<string, unknown> {
  id: string;
  institution_id: string;
  email: string;
  role_id: string;
  branch_id: string | null;
  expires_at: Date;
  accepted_at: Date | null;
  created_at: Date;
}

const INVITE_COLUMNS = sql`id, institution_id, email, role_id, branch_id,
  expires_at, accepted_at, created_at`;

const invalid = (path: string, message: string) =>
  new ProblemException(400, {
    title: "Validation failed",
    errors: [{ path, message }],
  });

/**
 * Email invites (FR-1.4, ADR 0013). The API stores the invite and queues an
 * email job carrying ids only; the worker mints the token, stores its hash
 * and sends the email. Accepting looks the invite up by the token's hash
 * (RLS lookup policy), so no tenant has to be chosen first.
 */
@Injectable()
export class InvitesService {
  private readonly logger = new Logger(InvitesService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly tenantDb: TenantDb,
    private readonly permissions: PermissionService,
    private readonly users: UsersService,
    private readonly rateLimit: RateLimitService,
    @InjectQueue(QUEUE_NAMES.notify) private readonly notify: Queue,
  ) {}

  async create(
    ctx: { userId: string; institutionId: string },
    input: CreateInviteRequest,
  ): Promise<Invite> {
    const grantor = await this.permissions.grantorIn(
      ctx.userId,
      ctx.institutionId,
    );
    const row = await this.tenantDb.run(async (tx) => {
      // System roles or this institution's own roles only.
      const roles = await tx.execute<{ key: string; is_system: boolean }>(sql`
        SELECT key, is_system FROM roles
        WHERE id = ${input.roleId}
          AND (institution_id IS NULL OR institution_id = ${ctx.institutionId})`);
      const role = roles.rows[0];
      if (!role) throw invalid("roleId", "Unknown role");
      if (!canGrantRole(grantor, { key: role.key, isSystem: role.is_system })) {
        throw new ProblemException(403, {
          detail: "You cannot invite members to this role.",
        });
      }
      if (input.branchId) {
        const branches = await tx.execute(
          sql`SELECT 1 FROM branches WHERE id = ${input.branchId}`,
        );
        if (branches.rows.length === 0) {
          throw invalid("branchId", "Unknown branch");
        }
      }
      const inserted = await tx.execute<InviteRow>(sql`
        INSERT INTO invites (institution_id, email, role_id, branch_id,
                             invited_by, expires_at)
        VALUES (${ctx.institutionId}, ${input.email}, ${input.roleId},
                ${input.branchId ?? null}, ${ctx.userId},
                now() + make_interval(secs => ${INVITE_TTL_SECONDS}))
        RETURNING ${INVITE_COLUMNS}`);
      return inserted.rows[0]!;
    });

    const job: EmailInviteJob = {
      institutionId: ctx.institutionId,
      inviteId: row.id,
      invitedBy: ctx.userId,
    };
    // Deterministic jobId: a duplicate enqueue of the same invite is ignored.
    await this.notify.add(NOTIFY_JOBS.emailInvite, job, {
      jobId: `invite-${row.id}`,
    });
    this.logger.log(
      {
        event: "invite.created",
        userId: ctx.userId,
        institutionId: ctx.institutionId,
        inviteId: row.id,
      },
      "invite created",
    );
    return toInvite(row);
  }

  list(page: {
    cursor?: string | undefined;
    limit: number;
  }): Promise<CursorPage<Invite>> {
    const after = decodeCursor(page.cursor);
    return this.tenantDb.run(async (tx) => {
      const rows = await tx.execute<InviteRow>(sql`
        SELECT ${INVITE_COLUMNS} FROM invites
        WHERE ${after ? sql`id > ${after}` : sql`true`}
        ORDER BY id LIMIT ${page.limit + 1}`);
      const { items, nextCursor } = toPage(rows.rows, page.limit);
      return { items: items.map(toInvite), nextCursor };
    });
  }

  /**
   * Single use, race-safe: the conditional UPDATE only matches an invite that
   * is unaccepted and unexpired, so two concurrent accepts cannot both win.
   */
  async accept(userId: string, token: string): Promise<AcceptInviteResponse> {
    await this.rateLimit.consume(ACCEPT_RATE_LIMIT, userId);
    const tokenHash = hashSecretToken(token);

    const invite = await withLookup(this.database.db, tokenHash, async (tx) => {
      const rows = await tx.execute<InviteRow>(
        sql`SELECT ${INVITE_COLUMNS} FROM invites WHERE token_hash = ${tokenHash}`,
      );
      return rows.rows[0];
    });
    if (!invite) {
      throw new ProblemException(404, { detail: "Invite not found." });
    }
    if (invite.accepted_at || new Date(invite.expires_at) <= new Date()) {
      throw gone();
    }
    const user = await this.users.findById(userId);
    if (!user?.email || user.email !== invite.email) {
      this.logger.warn(
        { event: "invite.wrong_recipient", userId, inviteId: invite.id },
        "invite presented by a different account",
      );
      throw new ProblemException(403, {
        detail: "This invite was sent to a different account.",
      });
    }

    const accepted = await withTenant(
      this.database.db,
      { institutionId: invite.institution_id, userId },
      async (tx) => {
        const claimed = await tx.execute(sql`
          UPDATE invites SET accepted_at = now(), accepted_by = ${userId}
          WHERE id = ${invite.id} AND token_hash = ${tokenHash}
            AND accepted_at IS NULL AND expires_at > now()
          RETURNING id`);
        if (claimed.rows.length === 0) return false;
        // An existing membership with this role (even suspended) is kept as
        // it is: an invite never re-activates a suspended member.
        await tx.execute(sql`
          INSERT INTO memberships (institution_id, user_id, role_id, branch_id, status)
          VALUES (${invite.institution_id}, ${userId}, ${invite.role_id},
                  ${invite.branch_id}, 'active')
          ON CONFLICT ON CONSTRAINT memberships_institution_user_role_key
          DO NOTHING`);
        await this.permissions.invalidate(invite.institution_id);
        return true;
      },
    );
    if (!accepted) throw gone();
    await this.permissions.invalidateAfterCommit(invite.institution_id);

    this.logger.log(
      {
        event: "invite.accepted",
        userId,
        institutionId: invite.institution_id,
        inviteId: invite.id,
      },
      "invite accepted",
    );
    return { institutionId: invite.institution_id, roleId: invite.role_id };
  }
}

function gone() {
  return new ProblemException(410, {
    title: "Gone",
    detail: "This invite has expired or was already used.",
  });
}

function toInvite(row: InviteRow): Invite {
  const expiresAt = new Date(row.expires_at);
  return {
    id: row.id,
    email: row.email,
    roleId: row.role_id,
    branchId: row.branch_id,
    status: row.accepted_at
      ? "accepted"
      : expiresAt <= new Date()
        ? "expired"
        : "pending",
    expiresAt: expiresAt.toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}
