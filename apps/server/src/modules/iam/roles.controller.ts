import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import {
  CreateRoleRequestSchema,
  CursorPageQuerySchema,
  UpdateRoleRequestSchema,
  type CursorPage,
  type Role,
} from "@learnloop/shared";
import { ClsService } from "nestjs-cls";

import { parseOrThrow } from "../../common/errors/problem.js";
import { requireInstitution } from "../../common/tenancy/require-context.js";
import { RequirePermission } from "../auth/access-policy.js";
import { RolesService } from "./roles.service.js";

/**
 * Roles (spec 2.4). Writing a role definition also needs `member:manage`
 * (ADR 0014): only the tier that may grant any non-Owner role may define
 * roles, so a custom role holding `role:manage` alone cannot add keys to
 * itself.
 */
@Controller("roles")
export class RolesController {
  constructor(
    private readonly roles: RolesService,
    private readonly cls: ClsService,
  ) {}

  @RequirePermission("role:manage")
  @Get()
  list(@Query() query: unknown): Promise<CursorPage<Role>> {
    return this.roles.list(
      requireInstitution(this.cls).institutionId,
      parseOrThrow(CursorPageQuerySchema, query),
    );
  }

  @RequirePermission("role:manage", "member:manage")
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() body: unknown): Promise<Role> {
    const input = parseOrThrow(CreateRoleRequestSchema, body);
    return this.roles.create(requireInstitution(this.cls), input);
  }

  @RequirePermission("role:manage", "member:manage")
  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown): Promise<Role> {
    const input = parseOrThrow(UpdateRoleRequestSchema, body);
    return this.roles.update(requireInstitution(this.cls), id, input);
  }

  @RequirePermission("role:manage", "member:manage")
  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param("id") id: string): Promise<void> {
    return this.roles.remove(requireInstitution(this.cls), id);
  }
}
