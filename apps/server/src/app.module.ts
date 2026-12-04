import { DynamicModule, Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { AppConfigModule } from "./common/config/config.module.js";
import type { Env } from "./common/config/env.js";
import { ContextModule } from "./common/context/context.module.js";
import { DatabaseModule } from "./common/database/database.module.js";
import { RedisModule } from "./common/redis/redis.module.js";
import { TenancyModule } from "./common/tenancy/tenancy.module.js";
import { ProblemDetailsFilter } from "./common/errors/problem-details.filter.js";
import { RateLimitModule } from "./common/rate-limit/rate-limit.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { IamModule } from "./modules/iam/iam.module.js";
import { InstitutionsModule } from "./modules/institutions/institutions.module.js";
import { InvitesModule } from "./modules/invites/invites.module.js";
import { PlatformAdminMiddleware } from "./modules/auth/platform-admin.middleware.js";
import { getBullMQConnectionOptions } from "./common/redis/redis.service.js";
import { AppLoggerModule } from "./common/logging/logger.module.js";
import { BullModule } from "@nestjs/bullmq";
import { BullBoardModule } from "@bull-board/nestjs";
import { ExpressAdapter } from "@bull-board/express";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { QUEUE_NAMES } from "@learnloop/shared";
import { DemoModule } from "./modules/demo/demo.module.js";
import { HealthModule } from "./modules/health/health.module.js";

/**
 * API root module. Env is passed in explicitly so entry points can validate it
 * (and fail fast) before Nest is created.
 */
@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AppConfigModule.forRoot(env),
        AppLoggerModule.forRoot(env),
        ContextModule.forRoot(),
        DatabaseModule.forRoot(env),
        TenancyModule,
        RedisModule.forRoot(env),
        RateLimitModule,
        IamModule,
        AuthModule,
        BullModule.forRoot({
          connection: getBullMQConnectionOptions(env.REDIS_URL, false),
        }),
        DemoModule,
        HealthModule,
        InstitutionsModule,
        InvitesModule,
        ...(env.NODE_ENV !== "production"
          ? [
              // Bull Board is dev-only, and even then platform admins only
              // (Bearer token checked by PlatformAdminMiddleware, ADR 0010).
              BullBoardModule.forRoot({
                route: "/admin/queues",
                adapter: ExpressAdapter,
                middleware: PlatformAdminMiddleware,
              }),
              BullBoardModule.forFeature(
                { name: QUEUE_NAMES.demo, adapter: BullMQAdapter },
                { name: QUEUE_NAMES.notify, adapter: BullMQAdapter },
              ),
            ]
          : []),
      ],
      // Every error leaves the API as an RFC 9457 problem (spec 14.7).
      providers: [{ provide: APP_FILTER, useClass: ProblemDetailsFilter }],
    };
  }
}
