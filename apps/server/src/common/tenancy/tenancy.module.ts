import { Global, Module } from "@nestjs/common";

import { TenantDb } from "./tenant-db.service.js";

/** Global so every feature module can inject TenantDb. Needs DatabaseModule. */
@Global()
@Module({
  providers: [TenantDb],
  exports: [TenantDb],
})
export class TenancyModule {}
