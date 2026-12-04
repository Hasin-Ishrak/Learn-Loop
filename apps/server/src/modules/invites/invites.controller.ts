import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from "@nestjs/common";
import {
  AcceptInviteRequestSchema,
  CreateInviteRequestSchema,
  CursorPageQuerySchema,
  type AcceptInviteResponse,
  type CursorPage,
  type Invite,
} from "@learnloop/shared";
import { ClsService } from "nestjs-cls";

import { parseOrThrow } from "../../common/errors/problem.js";
import { Idempotent } from "../../common/idempotency/idempotency.interceptor.js";
import {
  requireInstitution,
  requireTenantContext,
} from "../../common/tenancy/require-context.js";
import { Authenticated, RequirePermission } from "../auth/access-policy.js";
import { InvitesService } from "./invites.service.js";

@Controller("invites")
export class InvitesController {
  constructor(
    private readonly invites: InvitesService,
    private readonly cls: ClsService,
  ) {}

  /** FR-1.4. Which roles may be granted: ADR 0012. Idempotency-Key required. */
  @RequirePermission("user:invite")
  @Idempotent()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() body: unknown): Promise<Invite> {
    const input = parseOrThrow(CreateInviteRequestSchema, body);
    return this.invites.create(requireInstitution(this.cls), input);
  }

  @RequirePermission("member:manage")
  @Get()
  list(@Query() query: unknown): Promise<CursorPage<Invite>> {
    return this.invites.list(parseOrThrow(CursorPageQuerySchema, query));
  }

  /** Any signed-in user holding the token; the invite's email must match. */
  @Authenticated()
  @Post("accept")
  @HttpCode(HttpStatus.OK)
  accept(@Body() body: unknown): Promise<AcceptInviteResponse> {
    const { token } = parseOrThrow(AcceptInviteRequestSchema, body);
    return this.invites.accept(requireTenantContext(this.cls).userId, token);
  }
}
