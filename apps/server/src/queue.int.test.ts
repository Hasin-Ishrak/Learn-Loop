import { QUEUE_NAMES } from "@learnloop/shared";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const redisUrl = process.env.TEST_REDIS_URL;
if (!redisUrl) {
  throw new Error("TEST_REDIS_URL is missing — run with pnpm test:integration");
}

let queue: Queue;
let worker: Worker;
let queueConnection: Redis;
let workerConnection: Redis;

beforeAll(() => {
  queueConnection = new Redis(redisUrl);
  // BullMQ blocking commands require no per-request retry limit on workers.
  workerConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });

  queue = new Queue(QUEUE_NAMES.testIntegration, {
    connection: queueConnection,
  });
  worker = new Worker(
    QUEUE_NAMES.testIntegration,
    async (job) => {
      if (job.name === "fail") throw new Error("intentional failure");
      return { message: job.data.message };
    },
    { connection: workerConnection },
  );
});

afterAll(async () => {
  await worker.close();
  await queue.close();
  await Promise.all([workerConnection.quit(), queueConnection.quit()]);
});

describe("BullMQ against a throwaway Redis", () => {
  it("processes a deterministic job and ignores a duplicate jobId", async () => {
    await queue.add("ping", { message: "first" }, { jobId: "int-fixed-id" });

    await vi.waitFor(
      async () => {
        const job = await queue.getJob("int-fixed-id");
        expect(await job?.getState()).toBe("completed");
      },
      { timeout: 8_000, interval: 50 },
    );

    const duplicate = await queue.add(
      "ping",
      { message: "second" },
      { jobId: "int-fixed-id" },
    );
    expect(duplicate.id).toBe("int-fixed-id");

    const jobs = await queue.getJobs(["completed"]);
    const matching = jobs.filter((job) => job.id === "int-fixed-id");
    expect(matching).toHaveLength(1);
    expect(matching[0]?.data.message).toBe("first");
    expect(matching[0]?.returnvalue).toEqual({ message: "first" });
  });

  it("retries a failing job the configured number of times with a short backoff", async () => {
    await queue.add(
      "fail",
      {},
      {
        jobId: "int-fail-id",
        attempts: 3,
        backoff: { type: "fixed", delay: 20 },
      },
    );

    await vi.waitFor(
      async () => {
        const job = await queue.getJob("int-fail-id");
        expect(await job?.getState()).toBe("failed");
      },
      { timeout: 8_000, interval: 50 },
    );

    const failed = await queue.getJob("int-fail-id");
    expect(failed?.attemptsMade).toBe(3);
    expect(failed?.failedReason).toBe("intentional failure");
  });
});
