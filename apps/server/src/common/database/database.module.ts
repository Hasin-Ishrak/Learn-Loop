import { DynamicModule, Module } from "@nestjs/common";
import type { Env } from "../config/env.js";
import { DatabaseService } from "./database.service.js";

/**
 * Global database module (app role). Imported by the API and the worker;
 * the scheduler does not connect to Postgres yet.
 */
@Module({})
export class DatabaseModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [
        {
          provide: DatabaseService,
          useFactory: () => new DatabaseService(env.DATABASE_URL),
        },
      ],
      exports: [DatabaseService],
    };
  }
}
