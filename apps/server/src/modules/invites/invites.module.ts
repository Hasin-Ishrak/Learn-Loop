import { Module } from "@nestjs/common";

import { IdempotencyInterceptor } from "../../common/idempotency/idempotency.interceptor.js";
import { InvitesController } from "./invites.controller.js";
import { InvitesService } from "./invites.service.js";
import { NotifyQueueModule } from "./notify-queue.js";

/** Email invites (FR-1.4). The worker side lives in modules/notify. */
@Module({
  imports: [NotifyQueueModule],
  controllers: [InvitesController],
  providers: [InvitesService, IdempotencyInterceptor],
})
export class InvitesModule {}
