import type { ClsService } from "nestjs-cls";

import { ProblemException } from "../errors/problem.js";
import { getTenantContext, type TenantContext } from "./tenant-context.js";

/** The request's context; the AuthGuard always sets it on non-public routes. */
export function requireTenantContext(cls: ClsService): TenantContext {
  const ctx = getTenantContext(cls);
  if (!ctx) throw new Error("tenant context missing after AuthGuard");
  return ctx;
}

/** The context of a route that needs an active institution. */
export function requireInstitution(
  cls: ClsService,
): TenantContext & { institutionId: string } {
  const ctx = requireTenantContext(cls);
  if (!ctx.institutionId) {
    throw new ProblemException(403, {
      detail: "Select an institution first.",
    });
  }
  return { ...ctx, institutionId: ctx.institutionId };
}
