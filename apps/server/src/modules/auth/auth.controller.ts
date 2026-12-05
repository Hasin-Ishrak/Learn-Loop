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
  MfaChallengeRequestSchema,
  OtpRequestSchema,
  OtpVerifySchema,
  REFRESH_COOKIE,
  SignupRequestSchema,
  SwitchInstitutionRequestSchema,
  TwoFactorDisableRequestSchema,
  TwoFactorVerifyRequestSchema,
  type AuthTokenResponse,
  type LoginResponse,
  type MeResponse,
  type OtpRequestResponse,
  type TwoFactorEnrollResponse,
  type TwoFactorVerifyResponse,
} from "@learnloop/shared";
import type { Request, Response } from "express";
import { ClsService } from "nestjs-cls";

import { ConfigService } from "../../common/config/config.module.js";
import { parseOrThrow } from "../../common/errors/problem.js";
import { requireTenantContext } from "../../common/tenancy/require-context.js";
import { Authenticated, Public } from "./access-policy.js";
import {
  AuthService,
  RefreshRejectedException,
  type IssuedSession,
  type LoginOutcome,
} from "./auth.service.js";
import { CsrfGuard } from "./csrf.guard.js";
import { OtpService } from "./otp.service.js";
import {
  clearRefreshCookie,
  clientIp,
  readCookie,
  setRefreshCookie,
} from "./refresh-cookie.js";
import { TwoFactorService } from "./two-factor.service.js";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly otp: OtpService,
    private readonly twoFactor: TwoFactorService,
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

  /** Tokens, or `{ mfaRequired, mfaTicket }` when the account has 2FA. */
  @Public()
  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    const input = parseOrThrow(LoginRequestSchema, body);
    return this.respond(res, await this.auth.login(input, clientIp(req)));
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
    this.otp.requireEnabled();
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
  ): Promise<LoginResponse> {
    this.otp.requireEnabled();
    const input = parseOrThrow(OtpVerifySchema, body);
    return this.respond(res, await this.otp.verify(input));
  }

  /** FR-1.3: exchanges an MFA ticket plus a TOTP or recovery code for tokens. */
  @Public()
  @Post("mfa/challenge")
  @HttpCode(HttpStatus.OK)
  async mfaChallenge(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    const input = parseOrThrow(MfaChallengeRequestSchema, body);
    return this.withCookie(res, await this.auth.mfaChallenge(input));
  }

  /** FR-1.3: starts TOTP enrolment; returns the secret once. */
  @Authenticated()
  @Post("2fa/enroll")
  @HttpCode(HttpStatus.OK)
  enrollTwoFactor(
    @Res({ passthrough: true }) res: Response,
  ): Promise<TwoFactorEnrollResponse> {
    res.setHeader("Cache-Control", "no-store");
    return this.twoFactor.enroll(this.userId());
  }

  /** Turns 2FA on with a first code; returns the recovery codes once. */
  @Authenticated()
  @Post("2fa/verify")
  @HttpCode(HttpStatus.OK)
  confirmTwoFactor(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TwoFactorVerifyResponse> {
    const { code } = parseOrThrow(TwoFactorVerifyRequestSchema, body);
    res.setHeader("Cache-Control", "no-store");
    return this.twoFactor.confirm(this.userId(), code);
  }

  @Authenticated()
  @Post("2fa/disable")
  @HttpCode(HttpStatus.NO_CONTENT)
  async disableTwoFactor(@Body() body: unknown): Promise<void> {
    const { code } = parseOrThrow(TwoFactorDisableRequestSchema, body);
    await this.twoFactor.disable(this.userId(), code);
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
        readCookie(req, REFRESH_COOKIE),
        clientIp(req),
      );
      return this.withCookie(res, session);
    } catch (error) {
      const keep =
        error instanceof RefreshRejectedException && error.keepCookie;
      if (!keep) clearRefreshCookie(res, this.config);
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
    await this.auth.logout(readCookie(req, REFRESH_COOKIE));
    clearRefreshCookie(res, this.config);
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
      this.userId(),
      institutionId,
      readCookie(req, REFRESH_COOKIE),
    );
    return this.withCookie(res, session);
  }

  @Authenticated()
  @Post("logout-all")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logoutAll(@Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logoutAll(this.userId());
    clearRefreshCookie(res, this.config);
  }

  @Authenticated()
  @Get("me")
  me(): Promise<MeResponse> {
    const ctx = requireTenantContext(this.cls);
    return this.auth.me(ctx.userId, ctx.institutionId);
  }

  private userId(): string {
    // Always present: the AuthGuard sets it before any @Authenticated handler.
    return requireTenantContext(this.cls).userId;
  }

  private respond(res: Response, outcome: LoginOutcome): LoginResponse {
    if (outcome.kind === "session") {
      return this.withCookie(res, outcome.session);
    }
    res.setHeader("Cache-Control", "no-store");
    return outcome.body;
  }

  private withCookie(res: Response, session: IssuedSession): AuthTokenResponse {
    setRefreshCookie(res, this.config, session.refreshToken);
    return session.body;
  }
}
