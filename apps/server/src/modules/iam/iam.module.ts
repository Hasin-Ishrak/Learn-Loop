import { Global, Module } from "@nestjs/common";

import { MembersController } from "./members.controller.js";
import { MembersService } from "./members.service.js";
import { PermissionService } from "./permission.service.js";
import { RolesController } from "./roles.controller.js";
import { RolesService } from "./roles.service.js";

/**
 * RBAC (FR-1.6): permission reads with caching (global: the AuthGuard and
 * feature services use them), members and custom roles endpoints.
 */
@Global()
@Module({
  controllers: [MembersController, RolesController],
  providers: [PermissionService, MembersService, RolesService],
  exports: [PermissionService],
})
export class IamModule {}
