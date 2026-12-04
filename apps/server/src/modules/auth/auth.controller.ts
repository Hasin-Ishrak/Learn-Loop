import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  LoginRequestSchema,
  OtpRequestSchema,
  OtpVerifySchema,
  REFRESH_COOKIE,
  SignupRequestSchema,
  SwitchInstitutionRequestSchema,
  type AuthTokenResponse,
  type MeResponse,
  type OtpRequestResponse,
} from "@learnloop/shared";
import type { CookieOptions, Request, Response } from "express";
import { ClsService } from "nestjs-cls";

import { ConfigService } from "../../common/config/config.module.js";
import { parseOrThrow } from "../../common/errors/problem.js";
import { getTenantContext } from "../../common/tenancy/tenant-context.js";
import { Authenticated, Public } from "./access-policy.js";
import {
  AuthService,
  RefreshRejectedException,
  type IssuedSession,
} from "./auth.service.js";
import { CsrfGuard } from "./csrf.guard.js";
import { OtpService } from "./otp.service.js";

/** The refresh cookie is only ever sent to /auth (refresh, logout). */
const COOKIE_PATH = "/auth";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly otp: OtpService,
    private readonly config: ConfigService,
    private readonly cls: ClsService,
  ) {}

  @Public()
  @Post("signup")
  @HttpCode(HttpStatus.CREATED)
  async signup(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    const input = parseOrThrow(SignupRequestSchema, body);
    return this.withCookie(res, await this.auth.signup(input, clientIp(req)));
  }

  @Public()
  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    const input = parseOrThrow(LoginRequestSchema, body);
    return this.withCookie(res, await this.auth.login(input, clientIp(req)));
  }

  /**
   * FR-1.1: sends a 6-digit code by SMS. Always 202 with the same body,
   * whether or not the phone has an account (no enumeration).
   */
  @Public()
  @Post("otp/request")
  @HttpCode(HttpStatus.ACCEPTED)
  requestOtp(
    @Body() body: unknown,
    @Req() req: Request,
  ): Promise<OtpRequestResponse> {
    const input = parseOrThrow(OtpRequestSchema, body);
    return this.otp.request(input, clientIp(req));
  }

  /** Logs in with the code; with `fullName`, creates a phone-only account. */
  @Public()
  @Post("otp/verify")
  @HttpCode(HttpStatus.OK)
  async verifyOtp(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    const input = parseOrThrow(OtpVerifySchema, body);
    return this.withCookie(res, await this.otp.verify(input));
  }

  @Public()
  @UseGuards(CsrfGuard)
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    try {
      const session = await this.auth.refresh(
        refreshCookie(req),
        clientIp(req),
      );
      return this.withCookie(res, session);
    } catch (error) {
      const keep =
        error instanceof RefreshRejectedException && error.keepCookie;
      if (!keep) res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
      throw error;
    }
  }

  @Public()
  @UseGuards(CsrfGuard)
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(refreshCookie(req));
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  /** FR-1.4. Reads the refresh cookie (rotates it), hence the CSRF guard. */
  @Authenticated()
  @UseGuards(CsrfGuard)
  @Post("switch-institution")
  @HttpCode(HttpStatus.OK)
  async switchInstitution(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    const { institutionId } = parseOrThrow(
      SwitchInstitutionRequestSchema,
      body,
    );
    const session = await this.auth.switchInstitution(
      this.context().userId,
      institutionId,
      refreshCookie(req),
    );
    return this.withCookie(res, session);
  }

  @Authenticated()
  @Post("logout-all")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logoutAll(@Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logoutAll(this.context().userId);
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Authenticated()
  @Get("me")
  me(): Promise<MeResponse> {
    const ctx = this.context();
    return this.auth.me(ctx.userId, ctx.institutionId);
  }

  private context() {
    // Always present: the AuthGuard sets it before any @Authenticated handler.
    const ctx = getTenantContext(this.cls);
    if (!ctx) throw new Error("tenant context missing after AuthGuard");
    return ctx;
  }

  private withCookie(res: Response, session: IssuedSession): AuthTokenResponse {
    res.cookie(REFRESH_COOKIE, session.refreshToken, {
      ...this.cookieOptions(),
      maxAge: this.config.get("REFRESH_TOKEN_TTL_SECONDS") * 1000,
    });
    // Token responses must never be cached by browsers or proxies.
    res.setHeader("Cache-Control", "no-store");
    return session.body;
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.get("COOKIE_SECURE"),
      sameSite: "strict",
      path: COOKIE_PATH,
    };
  }
}

function refreshCookie(req: Request): string | undefined {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[
    REFRESH_COOKIE
  ];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Client IP for rate limiting. Express `trust proxy` is off, so this is the
 * socket address and cannot be spoofed with X-Forwarded-For. Behind a reverse
 * proxy, enable `trust proxy` for that proxy only (deployment concern).
 */
function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}
