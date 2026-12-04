import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { CSRF_HEADER, CSRF_HEADER_VALUE } from "@learnloop/shared";
import type { Request } from "express";

import { ConfigService } from "../../common/config/config.module.js";
import { ProblemException } from "../../common/errors/problem.js";

/**
 * CSRF protection for the cookie-authenticated endpoints (spec 14.1):
 * /auth/refresh and /auth/logout. Everything else uses a Bearer header, which
 * a browser never attaches on its own.
 *
 * Two independent checks:
 * - a custom header: cross-site forms cannot set it, and cross-origin
 *   scripts cannot send it without passing a CORS preflight (allowlist);
 * - `Origin` must equal WEB_ORIGIN. A missing Origin is rejected too.
 * The cookie itself is also SameSite=Strict.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.get(CSRF_HEADER) !== CSRF_HEADER_VALUE) {
      throw new ProblemException(403, { detail: "Missing CSRF header." });
    }
    if (req.get("origin") !== this.config.get("WEB_ORIGIN")) {
      throw new ProblemException(403, { detail: "Origin not allowed." });
    }
    return true;
  }
}
