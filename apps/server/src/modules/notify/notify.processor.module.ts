import { Module } from "@nestjs/common";

import { NotifyQueueModule } from "../invites/notify-queue.js";
import { InviteDeliveryService } from "./invite-delivery.service.js";
import { Mailer, SmtpMailer } from "./mailer.service.js";
import { NotifyProcessor } from "./notify.processor.js";

/** Imported by WorkerModule only (the API never consumes jobs). */
@Module({
  imports: [NotifyQueueModule],
  providers: [
    NotifyProcessor,
    InviteDeliveryService,
    { provide: Mailer, useClass: SmtpMailer },
  ],
})
export class NotifyProcessorModule {}
