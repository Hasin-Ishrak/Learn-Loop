import { Module } from "@nestjs/common";

import { IdempotencyInterceptor } from "../../common/idempotency/idempotency.interceptor.js";
import { BranchesController } from "./branches.controller.js";
import { BranchesService } from "./branches.service.js";
import { InstitutionsController } from "./institutions.controller.js";
import { InstitutionsService } from "./institutions.service.js";

/** Institutions and branches (FR-1.4, spec 2.2). */
@Module({
  controllers: [InstitutionsController, BranchesController],
  providers: [InstitutionsService, BranchesService, IdempotencyInterceptor],
})
export class InstitutionsModule {}
