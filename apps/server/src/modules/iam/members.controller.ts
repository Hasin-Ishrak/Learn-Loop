import { Body, Controller, Get, Param, Patch, Query } from "@nestjs/common";
import {
  CursorPageQuerySchema,
  UpdateMemberRequestSchema,
  type CursorPage,
  type Member,
} from "@learnloop/shared";
import { ClsService } from "nestjs-cls";

import { parseOrThrow } from "../../common/errors/problem.js";
import { requireInstitution } from "../../common/tenancy/require-context.js";
import { RequirePermission } from "../auth/access-policy.js";
import { MembersService } from "./members.service.js";

/** Members of the active institution (FR-1.6). Role tiers: ADR 0012. */
@RequirePermission("member:manage")
@Controller("members")
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly cls: ClsService,
  ) {}

  @Get()
  list(@Query() query: unknown): Promise<CursorPage<Member>> {
    return this.members.list(parseOrThrow(CursorPageQuerySchema, query));
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown): Promise<Member> {
    const input = parseOrThrow(UpdateMemberRequestSchema, body);
    return this.members.update(requireInstitution(this.cls), id, input);
  }
}
