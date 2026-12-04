import { Injectable, Logger } from "@nestjs/common";
import { sql, withTenant } from "@learnloop/db";
import type { EmailInviteJob } from "@learnloop/shared";

import { ConfigService } from "../../common/config/config.module.js";
import {
  hashSecretToken,
  newSecretToken,
} from "../../common/crypto/secret-token.js";
import { DatabaseService } from "../../common/database/database.service.js";
import { Mailer } from "./mailer.service.js";

interface PendingInvite extends Record<string, unknown> {
  email: string;
  expires_at: Date;
  institution_name: string;
  role_name: string;
}

/**
 * Worker side of an email invite (ADR 0013). The token is minted HERE, right
 * before sending: only its hash is stored, and the raw value exists only in
 * the email, never in Redis, the database or logs. A retry mints a new token,
 * which invalidates the link of any earlier attempt.
 */
@Injectable()
export class InviteDeliveryService {
  private readonly logger = new Logger(InviteDeliveryService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
    private readonly mailer: Mailer,
  ) {}

  /** Returns false when there is nothing to send (accepted or expired). */
  async deliver(job: EmailInviteJob): Promise<boolean> {
    const token = newSecretToken();
    const invite = await withTenant(
      this.database.db,
      { institutionId: job.institutionId, userId: job.invitedBy },
      async (tx) => {
        const rows = await tx.execute<PendingInvite>(sql`
          UPDATE invites i SET token_hash = ${hashSecretToken(token)}
          FROM institutions inst, roles r
          WHERE i.id = ${job.inviteId}
            AND inst.id = i.institution_id
            AND r.id = i.role_id
            AND i.accepted_at IS NULL
            AND i.expires_at > now()
          RETURNING i.email, i.expires_at, inst.name AS institution_name,
                    r.name AS role_name`);
        return rows.rows[0];
      },
    );
    if (!invite) {
      this.logger.log(
        { event: "invite.email.skipped", inviteId: job.inviteId },
        "invite accepted or expired; nothing to send",
      );
      return false;
    }

    // Fragment, not query string: browsers never send it to servers or logs.
    const link = `${this.config.get("WEB_ORIGIN")}/invites/accept#token=${token}`;
    await this.mailer.send({
      to: invite.email,
      subject: `You are invited to ${invite.institution_name} on LearnLoop`,
      text: [
        `You have been invited to join ${invite.institution_name} as ${invite.role_name}.`,
        "",
        `Accept the invite: ${link}`,
        "",
        `The link works once and expires on ${new Date(invite.expires_at).toUTCString()}.`,
        "If you did not expect this email, you can ignore it.",
      ].join("\n"),
    });
    this.logger.log(
      { event: "invite.email.sent", inviteId: job.inviteId },
      "invite email sent",
    );
    return true;
  }
}
