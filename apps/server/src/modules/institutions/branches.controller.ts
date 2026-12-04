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
  CreateBranchRequestSchema,
  CursorPageQuerySchema,
  UpdateBranchRequestSchema,
  type Branch,
  type CursorPage,
} from "@learnloop/shared";
import { ClsService } from "nestjs-cls";

import { parseOrThrow } from "../../common/errors/problem.js";
import { requireInstitution } from "../../common/tenancy/require-context.js";
import { RequirePermission } from "../auth/access-policy.js";
import { BranchesService } from "./branches.service.js";

/** Branch management (spec 2.2) in the active institution. */
@RequirePermission("institution:manage")
@Controller("branches")
export class BranchesController {
  constructor(
    private readonly branches: BranchesService,
    private readonly cls: ClsService,
  ) {}

  @Get()
  list(@Query() query: unknown): Promise<CursorPage<Branch>> {
    return this.branches.list(parseOrThrow(CursorPageQuerySchema, query));
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() body: unknown): Promise<Branch> {
    const { name } = parseOrThrow(CreateBranchRequestSchema, body);
    return this.branches.create(
      requireInstitution(this.cls).institutionId,
      name,
    );
  }

  @Patch(":id")
  rename(@Param("id") id: string, @Body() body: unknown): Promise<Branch> {
    const { name } = parseOrThrow(UpdateBranchRequestSchema, body);
    return this.branches.rename(id, name);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param("id") id: string): Promise<void> {
    return this.branches.remove(id);
  }
}
