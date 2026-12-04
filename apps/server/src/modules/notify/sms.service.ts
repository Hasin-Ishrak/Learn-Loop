import { Injectable, Logger } from "@nestjs/common";

import { ConfigService } from "../../common/config/config.module.js";

export interface OutgoingSms {
  /** E.164. */
  to: string;
  text: string;
}

/** Outbound SMS (FR-1.1 OTP). The worker depends on this abstraction. */
export abstract class SmsSender {
  abstract send(sms: OutgoingSms): Promise<void>;
}

/** Shows only the last 3 digits, e.g. "+880*******678". */
export function maskPhone(phone: string): string {
  return phone.length <= 4
    ? "***"
    : `${phone.slice(0, 4)}${"*".repeat(Math.max(phone.length - 7, 1))}${phone.slice(-3)}`;
}

/**
 * SMS_PROVIDER=console. Sends nothing. In development it prints the message
 * (with the code) so a developer can log in; in test and production it logs
 * only that a message was suppressed, never the text or the number.
 */
@Injectable()
export class ConsoleSmsSender extends SmsSender {
  private readonly logger = new Logger(ConsoleSmsSender.name);

  constructor(private readonly config: ConfigService) {
    super();
  }

  send(sms: OutgoingSms): Promise<void> {
    if (this.config.get("NODE_ENV") === "development") {
      this.logger.log(
        { event: "sms.console", to: maskPhone(sms.to) },
        `[dev SMS] ${sms.text}`,
      );
    } else {
      this.logger.warn(
        { event: "sms.console.suppressed" },
        "SMS_PROVIDER=console: message not sent",
      );
    }
    return Promise.resolve();
  }
}
