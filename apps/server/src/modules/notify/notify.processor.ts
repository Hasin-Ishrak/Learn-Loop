import { OnWorkerEvent, Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import {
  EmailInviteJobSchema,
  NOTIFY_JOBS,
  QUEUE_NAMES,
  SmsOtpJobSchema,
} from "@learnloop/shared";
import type { Job } from "bullmq";

import { InviteDeliveryService } from "./invite-delivery.service.js";
import { OtpDeliveryService } from "./otp-delivery.service.js";

/** Outbound notifications. Runs in the worker process only. */
@Processor(QUEUE_NAMES.notify)
export class NotifyProcessor extends WorkerHost {
  private readonly logger = new Logger(NotifyProcessor.name);

  constructor(
    private readonly invites: InviteDeliveryService,
    private readonly otps: OtpDeliveryService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case NOTIFY_JOBS.emailInvite: {
        const parsed = EmailInviteJobSchema.safeParse(job.data);
        if (!parsed.success) throw new Error(`invalid ${job.name} job data`);
        await this.invites.deliver(parsed.data);
        return;
      }
      case NOTIFY_JOBS.smsOtp: {
        const parsed = SmsOtpJobSchema.safeParse(job.data);
        if (!parsed.success) throw new Error(`invalid ${job.name} job data`);
        await this.otps.deliver(parsed.data);
        return;
      }
      default:
        throw new Error(`unknown notify job: ${job.name}`);
    }
  }

  @OnWorkerEvent("failed")
  onFailed(job: Job | undefined, err: Error): void {
    // Error message only: never log job data or SMTP replies (addresses).
    this.logger.warn(
      {
        event: "notify.job.failed",
        jobId: job?.id,
        job: job?.name,
        attempts: job?.attemptsMade,
        error: err.message,
      },
      "notify job failed",
    );
  }
}
