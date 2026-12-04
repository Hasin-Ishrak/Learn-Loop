import type { ClsService } from "nestjs-cls";

/** CLS key holding the per-request tenant context (FR-1.10). */
export const TENANT_CONTEXT_KEY = "tenant";

/**
 * Who is acting and in which institution. Set once per request by the auth
 * guard (Module 1.2) from the verified access token; never from request input.
 */
export interface TenantContext {
  userId: string;
  /** Active institution claim (FR-1.4); null until the user picks one. */
  institutionId: string | null;
  /** Platform admin acting as `userId` (FR-1.11); null otherwise. */
  impersonatorId: string | null;
}

export function getTenantContext(cls: ClsService): TenantContext | undefined {
  return cls.isActive()
    ? cls.get<TenantContext | undefined>(TENANT_CONTEXT_KEY)
    : undefined;
}

export function setTenantContext(cls: ClsService, ctx: TenantContext): void {
  cls.set(TENANT_CONTEXT_KEY, ctx);
}
