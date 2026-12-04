import { DynamicModule, Module } from "@nestjs/common";
import { AppConfigModule } from "./common/config/config.module.js";
import type { Env } from "./common/config/env.js";
import { DatabaseModule } from "./common/database/database.module.js";
import { RedisModule } from "./common/redis/redis.module.js";
import { getBullMQConnectionOptions } from "./common/redis/redis.service.js";
import { AppLoggerModule } from "./common/logging/logger.module.js";
import { BullModule } from "@nestjs/bullmq";
import { DemoProcessorModule } from "./modules/demo/demo.processor.module.js";
import { NotifyProcessorModule } from "./modules/notify/notify.processor.module.js";

/**
 * Worker root module. Processes BullMQ jobs. Connects to Postgres as the
 * app role (learnloop_app); job code reaches tenant data only through
 * withTenant, like the API (ADR 0013).
 */
@Module({})
export class WorkerModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        AppConfigModule.forRoot(env),
        AppLoggerModule.forRoot(env),
        DatabaseModule.forRoot(env),
        RedisModule.forRoot(env),
        BullModule.forRoot({
          connection: getBullMQConnectionOptions(env.REDIS_URL, true),
        }),
        DemoProcessorModule,
        NotifyProcessorModule,
      ],
    };
  }
}
