import { BullModule } from "@nestjs/bullmq";
import { QUEUE_NAMES } from "@learnloop/shared";

/**
 * The notify queue (email now; SMS in 1.5/1.7). Registered by the API
 * (producer) and the worker (consumer) with the same options.
 */
export const NotifyQueueModule = BullModule.registerQueue({
  name: QUEUE_NAMES.notify,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  },
});
