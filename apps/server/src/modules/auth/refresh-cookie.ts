import { REFRESH_COOKIE } from "@learnloop/shared";
import type { CookieOptions, Request, Response } from "express";

import type { ConfigService } from "../../common/config/config.module.js";

/** The refresh cookie is only ever sent to /auth (refresh, logout, switch). */
const COOKIE_PATH = "/auth";

export function refreshCookieOptions(config: ConfigService): CookieOptions {
  return {
    httpOnly: true,
    secure: config.get("COOKIE_SECURE"),
    sameSite: "strict",
    path: COOKIE_PATH,
  };
}

/** Sets the refresh cookie and marks the response uncacheable. */
export function setRefreshCookie(
  res: Response,
  config: ConfigService,
  refreshToken: string,
): void {
  res.cookie(REFRESH_COOKIE, refreshToken, {
    ...refreshCookieOptions(config),
    maxAge: config.get("REFRESH_TOKEN_TTL_SECONDS") * 1000,
  });
  // Token responses must never be cached by browsers or proxies.
  res.setHeader("Cache-Control", "no-store");
}

export function clearRefreshCookie(res: Response, config: ConfigService): void {
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions(config));
}

export function readCookie(req: Request, name: string): string | undefined {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Client IP for rate limiting. Express `trust proxy` is off, so this is the
 * socket address and cannot be spoofed with X-Forwarded-For. Behind a reverse
 * proxy, enable `trust proxy` for that proxy only (deployment concern).
 */
export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}
