import { Injectable, Logger } from "@nestjs/common";
import {
  MFA_TICKET_TTL_SECONDS,
  type AuthTokenResponse,
  type LoginRequest,
  type MeResponse,
  type MfaChallengeRequest,
  type MfaRequiredResponse,
  type SignupRequest,
} from "@learnloop/shared";

import { ProblemException } from "../../common/errors/problem.js";
import { RateLimitService } from "../../common/rate-limit/rate-limit.service.js";
import { PermissionService } from "../iam/permission.service.js";
import { MfaPolicyService } from "./mfa-policy.service.js";
import { PasswordService } from "./password.service.js";
import { RefreshTokenService } from "./refresh-token.service.js";
import { TokenService } from "./token.service.js";
import {
  INVALID_SECOND_FACTOR,
  MFA_RATE_LIMIT,
  TwoFactorService,
} from "./two-factor.service.js";
import {
  DuplicateUserError,
  UsersService,
  type UserRow,
} from "./users.service.js";

/** FR-1.12 limits for the auth endpoints (per client IP unless noted). */
export const AUTH_RATE_LIMITS = {
  signup: { name: "signup", limit: 5, windowSeconds: 60 * 60 },
  // Keyed by IP + email: slows password guessing on one account without
  // letting one noisy client lock everybody out.
  login: { name: "login", limit: 10, windowSeconds: 15 * 60 },
  refresh: { name: "refresh", limit: 30, windowSeconds: 60 },
  // Per user.
  switchInstitution: { name: "switch", limit: 30, windowSeconds: 60 },
} as const;

/** The single answer for every failed login (no user enumeration). */
export const INVALID_CREDENTIALS = "Invalid email or password.";
/** The single answer for every failed refresh. */
export const INVALID_SESSION = "Session expired. Sign in again.";

/**
 * A rejected refresh. `keepCookie` is true for the concurrent-refresh race:
 * the winning request has just set a new cookie in the same browser, so the
 * loser must not clear it.
 */
export class RefreshRejectedException extends ProblemException {
  constructor(readonly keepCookie = false) {
    super(401, { detail: INVALID_SESSION });
  }
}

export interface IssuedSession {
  body: AuthTokenResponse;
  refreshToken: string;
}

/**
 * Result of a first factor (password, OTP, Google): a session, or, for an
 * account with 2FA, a ticket for /auth/mfa/challenge (FR-1.3).
 */
export type LoginOutcome =
  | { kind: "session"; session: IssuedSession }
  | { kind: "mfa"; body: MfaRequiredResponse };

/** Shown when the active institution requires 2FA and the user has none. */
export const MFA_REQUIRED_DETAIL =
  "This institution requires two-factor authentication for your role. Turn it on first.";

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly rateLimit: RateLimitService,
    private readonly permissions: PermissionService,
    private readonly mfaPolicy: MfaPolicyService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  async signup(input: SignupRequest, ip: string): Promise<IssuedSession> {
    await this.rateLimit.consume(AUTH_RATE_LIMITS.signup, ip);
    const passwordHash = await this.passwords.hash(input.password);
    let user;
    try {
      user = await this.users.createWithPassword({
        email: input.email,
        fullName: input.fullName,
        passwordHash,
      });
    } catch (error) {
      if (error instanceof DuplicateUserError) {
        // Reveals that the email is registered; accepted and rate-limited
        // (the spec has no email verification step to hide behind). ADR 0010.
        throw new ProblemException(409, {
          detail: "An account with this email already exists.",
        });
      }
      throw error;
    }
    this.logger.log(
      { event: "auth.signup", userId: user.id },
      "user signed up",
    );
    return this.startSession(user.id);
  }

  async login(input: LoginRequest, ip: string): Promise<LoginOutcome> {
    await this.rateLimit.consume(
      AUTH_RATE_LIMITS.login,
      `${ip}|${input.email}`,
    );
    const user = await this.users.findByEmail(input.email);

    // Same work and the same answer whether the account is missing, has no
    // password (phone/Google-only), is disabled, or the password is wrong.
    const ok =
      user?.passwordHash != null
        ? await this.passwords.verify(user.passwordHash, input.password)
        : await this.passwords.verifyDummy(input.password);
    if (!user || !ok || user.status !== "active") {
      this.logger.warn(
        { event: "auth.login.failed", userId: user?.id },
        "login failed",
      );
      throw new ProblemException(401, { detail: INVALID_CREDENTIALS });
    }
    this.logger.log({ event: "auth.login", userId: user.id }, "login");
    return this.completeLogin(user);
  }

  async refresh(token: string | undefined, ip: string): Promise<IssuedSession> {
    await this.rateLimit.consume(AUTH_RATE_LIMITS.refresh, ip);
    if (!token) throw new RefreshRejectedException();

    const result = await this.refreshTokens.rotate(token);
    if (!result.ok) {
      this.logger.warn(
        {
          event: "auth.refresh.failed",
          reason: result.reason,
          userId: result.userId,
        },
        "refresh rejected",
      );
      throw new RefreshRejectedException(result.reason === "race");
    }

    const user = await this.users.findById(result.userId);
    if (user?.status !== "active") {
      await this.refreshTokens.revokeByToken(result.token, "user_inactive");
      throw new RefreshRejectedException();
    }
    // The institution claim survives a refresh only while the membership is
    // still ACTIVE and the institution's 2FA rule (FR-1.3) is met; otherwise
    // the session continues with no institution.
    let institutionId = result.activeInstitutionId;
    if (institutionId) {
      const reason =
        (await this.permissions.membershipState(
          result.userId,
          institutionId,
        )) !== "active"
          ? "membership_inactive"
          : (await this.mfaPolicy.blocks(user, institutionId))
            ? "mfa_required"
            : null;
      if (reason) {
        await this.refreshTokens.clearActiveInstitution(result.token);
        this.logger.log(
          {
            event: "auth.refresh.institution_dropped",
            userId: result.userId,
            reason,
          },
          "institution claim dropped",
        );
        institutionId = null;
      }
    }
    const accessToken = await this.tokens.signAccess({
      userId: result.userId,
      institutionId,
    });
    return { body: this.tokenBody(accessToken), refreshToken: result.token };
  }

  /**
   * FR-1.4: switch the active institution. Needs an ACTIVE membership there;
   * rotates the refresh token (same family) so the new claim survives
   * refreshes. 404 when the user has no membership at all (nothing to see).
   */
  async switchInstitution(
    userId: string,
    institutionId: string,
    refreshToken: string | undefined,
  ): Promise<IssuedSession> {
    await this.rateLimit.consume(AUTH_RATE_LIMITS.switchInstitution, userId);
    const state = await this.permissions.membershipState(userId, institutionId);
    if (state === "none") {
      throw new ProblemException(404, { detail: "Institution not found." });
    }
    if (state !== "active") {
      throw new ProblemException(403, {
        detail: "Your membership in this institution is not active.",
      });
    }
    const user = await this.users.findById(userId);
    if (!user || user.status !== "active") throw new ProblemException(401);
    if (await this.mfaPolicy.blocks(user, institutionId)) {
      this.logger.warn(
        { event: "auth.switch.mfa_required", userId, institutionId },
        "institution switch refused: 2FA required",
      );
      throw new ProblemException(403, { detail: MFA_REQUIRED_DETAIL });
    }
    if (!refreshToken) throw new RefreshRejectedException();
    const result = await this.refreshTokens.rotate(refreshToken, {
      userId,
      activeInstitutionId: institutionId,
    });
    if (!result.ok) {
      this.logger.warn(
        { event: "auth.switch.failed", reason: result.reason, userId },
        "institution switch rejected",
      );
      throw new RefreshRejectedException(
        result.reason === "race" || result.reason === "wrong_user",
      );
    }
    const accessToken = await this.tokens.signAccess({ userId, institutionId });
    this.logger.log(
      { event: "auth.switch_institution", userId, institutionId },
      "active institution switched",
    );
    return { body: this.tokenBody(accessToken), refreshToken: result.token };
  }

  async logout(token: string | undefined): Promise<void> {
    if (token) await this.refreshTokens.revokeByToken(token, "logout");
  }

  async logoutAll(userId: string): Promise<void> {
    await this.refreshTokens.revokeAllForUser(userId, "logout_all");
    this.logger.log(
      { event: "auth.logout_all", userId },
      "all sessions revoked",
    );
  }

  async me(
    userId: string,
    activeInstitutionId: string | null,
  ): Promise<MeResponse> {
    const user = await this.users.findById(userId);
    if (!user) throw new ProblemException(401);
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      fullName: user.fullName,
      isPlatformAdmin: user.isPlatformAdmin,
      twoFactorEnabled: user.totpEnabledAt !== null,
      activeInstitutionId,
    };
  }

  /**
   * After a successful first factor: a session, or an MFA ticket when the
   * account has 2FA on (FR-1.3).
   */
  async completeLogin(user: UserRow): Promise<LoginOutcome> {
    if (user.totpEnabledAt === null) {
      return { kind: "session", session: await this.startSession(user.id) };
    }
    this.logger.log(
      { event: "auth.mfa.ticket_issued", userId: user.id },
      "second factor required",
    );
    return {
      kind: "mfa",
      body: {
        mfaRequired: true,
        mfaTicket: await this.tokens.signMfaTicket(user.id),
        expiresIn: MFA_TICKET_TTL_SECONDS,
      },
    };
  }

  /**
   * FR-1.3 second step: the ticket from the first factor plus a TOTP code or
   * a recovery code. Every failure answers the same 401.
   */
  async mfaChallenge(input: MfaChallengeRequest): Promise<IssuedSession> {
    const userId = await this.tokens.verifyMfaTicket(input.ticket);
    if (!userId) {
      throw new ProblemException(401, { detail: INVALID_SECOND_FACTOR });
    }
    await this.rateLimit.consume(MFA_RATE_LIMIT, userId);
    const user = await this.users.findById(userId);
    const ok =
      user?.status === "active" &&
      (await this.twoFactor.checkSecondFactor(user, input.code));
    if (!ok) {
      throw new ProblemException(401, { detail: INVALID_SECOND_FACTOR });
    }
    this.logger.log({ event: "auth.mfa.passed", userId }, "second factor ok");
    return this.startSession(userId);
  }

  /** A new login: new refresh family, no active institution yet. */
  async startSession(userId: string): Promise<IssuedSession> {
    const [accessToken, refreshToken] = await Promise.all([
      this.tokens.signAccess({ userId, institutionId: null }),
      this.refreshTokens.issue(userId, null),
    ]);
    return { body: this.tokenBody(accessToken), refreshToken };
  }

  private tokenBody(accessToken: string): AuthTokenResponse {
    return {
      accessToken,
      tokenType: "Bearer",
      expiresIn: this.tokens.accessTtlSeconds,
    };
  }
}
