import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "nestjs-pino";
import { loadEnv } from "./common/config/env.js";
import { WorkerModule } from "./worker.module.js";

async function bootstrap(): Promise<void> {
  const env = loadEnv();

  const app = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(env),
    { bufferLogs: true },
  );

  app.useLogger(app.get(Logger));
  // Graceful shutdown on SIGTERM/SIGINT.
  app.enableShutdownHooks();

  // No keep-alive timer: the BullMQ workers registered by the processor
  // modules (notify) hold open Redis connections, which keep the process
  // running until a signal shuts it down.

  app.get(Logger).log("worker started");
}

bootstrap().catch((error: unknown) => {
  console.error("Worker failed to start:", error);
  process.exit(1);
});
