import { Body, Controller, HttpCode, HttpStatus, Post } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import { ClsService } from "nestjs-cls";
import { QUEUE_NAMES, DemoPingRequestSchema } from "@learnloop/shared";
import type { DemoPingJob } from "@learnloop/shared";
import { parseOrThrow } from "../../common/errors/problem.js";
import { PlatformAdmin } from "../auth/access-policy.js";

/** Temporary demo endpoint; platform admins only since Module 1.2. */
@PlatformAdmin()
@Controller("demo")
export class DemoController {
  constructor(
    @InjectQueue(QUEUE_NAMES.demo) private readonly queue: Queue,
    private readonly cls: ClsService,
  ) {}

  @Post("ping")
  @HttpCode(HttpStatus.ACCEPTED)
  async ping(@Body() body: unknown) {
    const { message, shouldFail, jobKey } = parseOrThrow(
      DemoPingRequestSchema,
      body,
    );
    const correlationId = this.cls.get<string>("correlationId");

    const data: DemoPingJob = {
      message,
      shouldFail: shouldFail ?? false,
      correlationId,
    };

    const job = await this.queue.add(
      "ping",
      data,
      jobKey ? { jobId: jobKey } : undefined,
    );

    return { jobId: job.id, queue: QUEUE_NAMES.demo };
  }
}
