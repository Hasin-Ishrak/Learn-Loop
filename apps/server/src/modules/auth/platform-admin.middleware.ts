import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

import { sendProblem } from "../../common/errors/problem.js";
import { bearerToken } from "./auth.guard.js";
import { TokenService } from "./token.service.js";
import { UsersService } from "./users.service.js";

/**
 * Express-level gate for Bull Board (`/admin/queues`), which is mounted as
 * middleware and therefore never reaches Nest guards. Requires a Bearer
 * access token of an active platform admin. Browsers cannot attach that
 * header on their own, so the UI is reachable only through a tool that injects
 * it — an accepted trade-off for a development-only page (ADR 0010).
 */
@Injectable()
export class PlatformAdminMiddleware implements NestMiddleware {
  constructor(
    private readonly tokens: TokenService,
    private readonly users: UsersService,
  ) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const token = bearerToken(req);
    let userId: string | undefined;
    if (token) {
      try {
        userId = (await this.tokens.verifyAccess(token)).sub;
      } catch {
        userId = undefined;
      }
    }
    if (!userId) {
      sendProblem(res, 401, {
        detail: "Missing or invalid access token.",
        headers: { "WWW-Authenticate": 'Bearer realm="learnloop"' },
      });
      return;
    }
    if (!(await this.users.isActivePlatformAdmin(userId))) {
      sendProblem(res, 403);
      return;
    }
    next();
  }
}
