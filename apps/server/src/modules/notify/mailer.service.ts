import { Injectable, OnModuleDestroy } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";

import { ConfigService } from "../../common/config/config.module.js";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

/** Sends email. An abstract class so tests can provide a capturing fake. */
export abstract class Mailer {
  abstract send(mail: OutgoingMail): Promise<void>;
}

/** SMTP via nodemailer (`SMTP_URL`; Mailpit in local dev). */
@Injectable()
export class SmtpMailer extends Mailer implements OnModuleDestroy {
  private readonly transport: Transporter;
  private readonly from: string;

  constructor(config: ConfigService) {
    super();
    this.transport = nodemailer.createTransport(config.get("SMTP_URL"));
    this.from = config.get("MAIL_FROM");
  }

  async send(mail: OutgoingMail): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...mail });
  }

  onModuleDestroy(): void {
    this.transport.close();
  }
}
