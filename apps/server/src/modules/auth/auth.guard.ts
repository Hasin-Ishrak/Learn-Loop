import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { ClsService } from "nestjs-cls";

import { ProblemException } from "../../common/errors/problem.js";
import { setTenantContext } from "../../common/tenancy/tenant-context.js";
import type { PermissionKey } from "@learnloop/shared";

import { PermissionService } from "../iam/permission.service.js";
import {
  ACCESS_POLICY_KEY,
  REQUIRED_PERMISSIONS_KEY,
  type AccessPolicy,
} from "./access-policy.js";
import { TokenService } from "./token.service.js";
import { UsersService } from "./users.service.js";

export function bearerToken(req: Request): string | undefined {
  const header = req.get("authorization");
  if (!header) return undefined;
  const [scheme, token] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : undefined;
}

export const UNAUTHENTICATED = new ProblemException(401, {
  detail: "Missing or invalid access token.",
  headers: { "WWW-Authenticate": 'Bearer realm="learnloop"' },
});

/**
 * Global guard (APP_GUARD), deny by default:
 * - no access policy on the route  -> 403, even with a valid token;
 * - `@Public()`                    -> allowed;
 * - anything else                  -> valid Bearer access token required, and
 *   the verified claims become the request's TenantContext in CLS;
 * - `@RequirePermission(...)`       -> also an active institution and every
 *   listed key (an empty list never passes).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly users: UsersService,
    private readonly cls: ClsService,
    private readonly permissions: PermissionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const policy = this.reflector.getAllAndOverride<AccessPolicy | undefined>(
      ACCESS_POLICY_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (policy === "public") return true;

    const req = context.switchToHttp().getRequest<Request>();
    if (policy === undefined) {
      this.logger.error(
        { route: `${req.method} ${req.path}` },
        "route has no access policy; denied",
      );
      throw new ProblemException(403);
    }

    const token = bearerToken(req);
    if (!token) throw UNAUTHENTICATED;
    let claims;
    try {
      claims = await this.tokens.verifyAccess(token);
    } catch {
      throw UNAUTHENTICATED;
    }

    setTenantContext(this.cls, {
      userId: claims.sub,
      institutionId: claims.inst,
      impersonatorId: null,
    });

    if (policy === "authenticated") return true;
    if (policy === "platform-admin") {
      if (await this.users.isActivePlatformAdmin(claims.sub)) return true;
      throw new ProblemException(403);
    }
    if (policy === "permission") {
      const required =
        this.reflector.getAllAndOverride<PermissionKey[] | undefined>(
          REQUIRED_PERMISSIONS_KEY,
          [context.getHandler(), context.getClass()],
        ) ?? [];
      if (!claims.inst) {
        throw new ProblemException(403, {
          detail: "Select an institution first.",
        });
      }
      if (
        required.length > 0 &&
        (await this.permissions.hasAll(claims.sub, claims.inst, required))
      ) {
        return true;
      }
      throw new ProblemException(403);
    }
    throw new ProblemException(403);
  }
}
