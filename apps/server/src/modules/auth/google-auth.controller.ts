import { Controller, Get, Req, Res } from "@nestjs/common";
import { GOOGLE_DONE_PATH, MFA_PATH } from "@learnloop/shared";
import type { CookieOptions, Request, Response } from "express";

import { ConfigService } from "../../common/config/config.module.js";
import { ProblemException } from "../../common/errors/problem.js";
import { RateLimitService } from "../../common/rate-limit/rate-limit.service.js";
import { Public } from "./access-policy.js";
import { GoogleAuthService, OIDC_STATE_COOKIE } from "./google-auth.service.js";
import { clientIp, readCookie, setRefreshCookie } from "./refresh-cookie.js";
import { OIDC_STATE_TTL_SECONDS } from "./token.service.js";

export const GOOGLE_CALLBACK_RATE_LIMIT = {
  name: "google",
  limit: 30,
  windowSeconds: 15 * 60,
} as const;

/**
 * FR-1.3 Google login. Browser navigations, not API calls: both routes
 * redirect. Errors are RFC 9457 problems like everywhere else. When Google
 * is not configured both routes answer 404.
 */
@Controller("auth/google")
export class GoogleAuthController {
  constructor(
    private readonly google: GoogleAuthService,
    private readonly config: ConfigService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Public()
  @Get("start")
  async start(@Res() res: Response): Promise<void> {
    this.requireEnabled();
    const { url, stateCookie } = await this.google.start();
    res.cookie(OIDC_STATE_COOKIE, stateCookie, {
      ...this.stateCookieOptions(),
      maxAge: OIDC_STATE_TTL_SECONDS * 1000,
    });
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, url);
  }

  /**
   * Success with a session: sets the refresh cookie and redirects to the web
   * app, which then calls /auth/refresh. With 2FA on: no cookie; the MFA
   * ticket goes to the web app in the URL fragment (never sent to servers).
   */
  @Public()
  @Get("callback")
  async callback(@Req() req: Request, @Res() res: Response): Promise<void> {
    this.requireEnabled();
    await this.rateLimit.consume(GOOGLE_CALLBACK_RATE_LIMIT, clientIp(req));
    const stateCookie = readCookie(req, OIDC_STATE_COOKIE);
    // Single use: cleared whatever happens next.
    res.clearCookie(OIDC_STATE_COOKIE, this.stateCookieOptions());
    res.setHeader("Cache-Control", "no-store");
    const query = new URL(req.originalUrl, "http://callback.invalid").search;

    const outcome = await this.google.callback(query, stateCookie);
    const web = this.config.get("WEB_ORIGIN");
    if (outcome.kind === "session") {
      setRefreshCookie(res, this.config, outcome.session.refreshToken);
      res.redirect(302, new URL(GOOGLE_DONE_PATH, web).href);
      return;
    }
    const target = new URL(MFA_PATH, web);
    target.hash = new URLSearchParams({
      ticket: outcome.body.mfaTicket,
    }).toString();
    res.redirect(302, target.href);
  }

  private requireEnabled(): void {
    if (!this.google.enabled) throw new ProblemException(404);
  }

  /**
   * Lax, not Strict: the cookie must come back on the top-level redirect
   * from Google, which is a cross-site navigation.
   */
  private stateCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.get("COOKIE_SECURE"),
      sameSite: "lax",
      path: "/auth/google",
    };
  }
}
