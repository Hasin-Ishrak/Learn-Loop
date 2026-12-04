import { applyDecorators, SetMetadata } from "@nestjs/common";
import type { PermissionKey } from "@learnloop/shared";

/**
 * Every route must declare who may call it. The global AuthGuard denies any
 * route without a policy (deny by default).
 */
export const ACCESS_POLICY_KEY = "learnloop:access-policy";

export const REQUIRED_PERMISSIONS_KEY = "learnloop:required-permissions";

export type AccessPolicy =
  "public" | "authenticated" | "platform-admin" | "permission";

/** No token needed (health, login, refresh...). */
export const Public = () => SetMetadata(ACCESS_POLICY_KEY, "public");

/** Any valid access token; no permission needed (e.g. /auth/me). */
export const Authenticated = () =>
  SetMetadata(ACCESS_POLICY_KEY, "authenticated");

/** Valid access token of a user with `users.is_platform_admin` (spec 2.2). */
export const PlatformAdmin = () =>
  SetMetadata(ACCESS_POLICY_KEY, "platform-admin");

/**
 * Valid access token with an active institution, and every listed permission
 * from the user's ACTIVE memberships there (RBAC, ADR 0012). Keys are typed,
 * so a typo is a compile error.
 */
export const RequirePermission = (
  ...keys: [PermissionKey, ...PermissionKey[]]
) =>
  applyDecorators(
    SetMetadata(ACCESS_POLICY_KEY, "permission"),
    SetMetadata(REQUIRED_PERMISSIONS_KEY, keys),
  );
