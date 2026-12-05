import { Module } from "@nestjs/common";

import { Clock } from "../../common/clock/clock.js";

import { NotifyQueueModule } from "../invites/notify-queue.js";
import { InviteDeliveryService } from "./invite-delivery.service.js";
import { Mailer, SmtpMailer } from "./mailer.service.js";
import { NotifyProcessor } from "./notify.processor.js";
import { OtpDeliveryService } from "./otp-delivery.service.js";
import { ConsoleSmsSender, SmsSender } from "./sms.service.js";

/** Imported by WorkerModule only (the API never consumes jobs). */
@Module({
  imports: [NotifyQueueModule],
  providers: [
    NotifyProcessor,
    InviteDeliveryService,
    { provide: Mailer, useClass: SmtpMailer },
    OtpDeliveryService,
    Clock,
    // SMS_PROVIDER=console is the only provider so far (env-validated).
    // Unset SMS_PROVIDER: OtpDeliveryService never calls the sender.
    { provide: SmsSender, useClass: ConsoleSmsSender },
  ],
})
export class NotifyProcessorModule {}
