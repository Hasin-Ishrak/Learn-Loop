import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import {
  CreateInstitutionRequestSchema,
  CursorPageQuerySchema,
  UpdateInstitutionRequestSchema,
  type CursorPage,
  type Institution,
  type MyInstitution,
} from "@learnloop/shared";
import { ClsService } from "nestjs-cls";

import { parseOrThrow } from "../../common/errors/problem.js";
import { Idempotent } from "../../common/idempotency/idempotency.interceptor.js";
import {
  requireInstitution,
  requireTenantContext,
} from "../../common/tenancy/require-context.js";
import { Authenticated, RequirePermission } from "../auth/access-policy.js";
import { InstitutionsService } from "./institutions.service.js";

@Controller("institutions")
export class InstitutionsController {
  constructor(
    private readonly institutions: InstitutionsService,
    private readonly cls: ClsService,
  ) {}

  /** FR-1.4. Idempotency-Key required (spec 14.7). */
  @Authenticated()
  @Idempotent()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() body: unknown): Promise<Institution> {
    const { name } = parseOrThrow(CreateInstitutionRequestSchema, body);
    return this.institutions.create(
      requireTenantContext(this.cls).userId,
      name,
    );
  }

  /** Settings of the active institution: timezone, mandatory 2FA (FR-1.3). */
  @RequirePermission("institution:manage")
  @Patch("current")
  updateCurrent(@Body() body: unknown): Promise<Institution> {
    const input = parseOrThrow(UpdateInstitutionRequestSchema, body);
    const ctx = requireInstitution(this.cls);
    return this.institutions.update(ctx.userId, ctx.institutionId, input);
  }

  @Authenticated()
  @Get("mine")
  mine(@Query() query: unknown): Promise<CursorPage<MyInstitution>> {
    const page = parseOrThrow(CursorPageQuerySchema, query);
    return this.institutions.mine(requireTenantContext(this.cls).userId, page);
  }
}
