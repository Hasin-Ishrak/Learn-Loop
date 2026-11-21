import { RedisContainer } from "@testcontainers/redis";
import { Redis } from "ioredis";

export interface RedisTestInstance {
  url: string;
  stop(): Promise<void>;
}

export async function startRedis(): Promise<RedisTestInstance> {
  const container = new RedisContainer("redis:7-alpine");

  let started;
  try {
    started = await container.start();
  } catch (error) {
    throw new Error(
      `Starting the Redis test container failed. Docker must be running for ` +
        `integration tests. Original error: ` +
        `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const url = started.getConnectionUrl();
  const client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await client.ping();
  } catch (error) {
    await client.disconnect();
    await started.stop();
    throw new Error(
      `Redis test container started but did not answer PING: ` +
        `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    client.disconnect();
  }

  return {
    url,
    stop: async () => {
      await started.stop();
    },
  };
}
