import { Injectable, Logger } from "@nestjs/common";
import * as oidc from "openid-client";

import { ConfigService } from "../../common/config/config.module.js";
import { ProblemException } from "../../common/errors/problem.js";
import { AuthService, type LoginOutcome } from "./auth.service.js";
import { TokenService } from "./token.service.js";
import {
  DuplicateUserError,
  UsersService,
  type UserRow,
} from "./users.service.js";

export const GOOGLE_ISSUER = new URL("https://accounts.google.com");
/** Cookie holding the signed state/nonce/PKCE verifier of one sign-in. */
export const OIDC_STATE_COOKIE = "ll_oidc";
export const GOOGLE_FAILED = "Google sign-in failed. Try again.";

/**
 * Where the OpenID Connect client configuration comes from. Production
 * discovers Google once (cached); integration tests replace this provider
 * with a local issuer.
 */
@Injectable()
export class GoogleOidcConfig {
  private cached: Promise<oidc.Configuration> | undefined;

  constructor(private readonly config: ConfigService) {}

  /** FR-1.3 Google login is on only when all three settings are present. */
  get enabled(): boolean {
    return this.config.get("GOOGLE_CLIENT_ID") !== undefined;
  }

  get redirectUri(): string {
    return this.config.get("GOOGLE_REDIRECT_URI")!;
  }

  configuration(): Promise<oidc.Configuration> {
    this.cached ??= oidc
      .discovery(
        GOOGLE_ISSUER,
        this.config.get("GOOGLE_CLIENT_ID")!,
        this.config.get("GOOGLE_CLIENT_SECRET")!,
      )
      .catch((error: unknown) => {
        this.cached = undefined; // retry discovery on the next sign-in
        throw error;
      });
    return this.cached;
  }
}

/**
 * Google login (FR-1.3, ADR 0016): authorization code flow with PKCE, state
 * and nonce. Existing accounts are found by Google subject, or linked by
 * email only when Google says the email is verified.
 */
@Injectable()
export class GoogleAuthService {
  private readonly logger = new Logger(GoogleAuthService.name);

  constructor(
    private readonly oidcConfig: GoogleOidcConfig,
    private readonly tokens: TokenService,
    private readonly users: UsersService,
    private readonly auth: AuthService,
  ) {}

  get enabled(): boolean {
    return this.oidcConfig.enabled;
  }

  /** The Google authorization URL and the signed state cookie value. */
  async start(): Promise<{ url: string; stateCookie: string }> {
    const config = await this.discover();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: this.oidcConfig.redirectUri,
      scope: "openid email profile",
      code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: "S256",
      state,
      nonce,
    });
    return {
      url: url.href,
      stateCookie: await this.tokens.signOidcState({
        state,
        nonce,
        codeVerifier,
      }),
    };
  }

  /**
   * Finishes the round trip. `query` is the callback's raw query string;
   * `stateCookie` the value set by start(). Errors are 400 (bad round trip),
   * 403 (unverified email) or 409 (account linked to another Google user).
   */
  async callback(
    query: string,
    stateCookie: string | undefined,
  ): Promise<LoginOutcome> {
    const checks = stateCookie
      ? await this.tokens.verifyOidcState(stateCookie)
      : null;
    if (!checks) {
      this.logger.warn(
        { event: "auth.google.failed", reason: "state_cookie" },
        "Google callback without a valid state cookie",
      );
      throw new ProblemException(400, { detail: GOOGLE_FAILED });
    }

    const config = await this.discover();
    const currentUrl = new URL(this.oidcConfig.redirectUri);
    currentUrl.search = query;
    let claims: oidc.IDToken | undefined;
    try {
      const result = await oidc.authorizationCodeGrant(
        config,
        currentUrl,
        {
          pkceCodeVerifier: checks.codeVerifier,
          expectedState: checks.state,
          expectedNonce: checks.nonce,
          idTokenExpected: true,
        },
        { redirect_uri: this.oidcConfig.redirectUri },
      );
      claims = result.claims();
    } catch (error) {
      // Error names only: messages can echo request parameters.
      this.logger.warn(
        {
          event: "auth.google.failed",
          reason: error instanceof Error ? error.name : "unknown",
          code: (error as { code?: unknown }).code,
        },
        "Google code exchange or ID token check failed",
      );
      throw new ProblemException(400, { detail: GOOGLE_FAILED });
    }
    if (!claims) throw new ProblemException(400, { detail: GOOGLE_FAILED });

    const user = await this.resolveUser(claims);
    if (user.status !== "active") {
      this.logger.warn(
        { event: "auth.google.failed", userId: user.id, reason: "inactive" },
        "Google login refused",
      );
      throw new ProblemException(401, { detail: GOOGLE_FAILED });
    }
    return this.auth.completeLogin(user);
  }

  private async resolveUser(claims: oidc.IDToken): Promise<UserRow> {
    const sub = claims.sub;
    const known = await this.users.findByGoogleSub(sub);
    if (known) {
      this.logger.log(
        { event: "auth.google.login", userId: known.id },
        "login",
      );
      return known;
    }

    const email =
      typeof claims.email === "string" ? claims.email.toLowerCase() : null;
    if (!email || claims.email_verified !== true) {
      this.logger.warn(
        { event: "auth.google.failed", reason: "email_unverified" },
        "Google account without a verified email",
      );
      throw new ProblemException(403, {
        detail: "Google has not verified the email address of this account.",
      });
    }

    const existing = await this.users.findByEmail(email);
    if (existing) {
      const linked =
        existing.googleSub === null
          ? await this.users.linkGoogle(existing.id, sub)
          : undefined;
      if (!linked) {
        this.logger.warn(
          {
            event: "auth.google.failed",
            userId: existing.id,
            reason: "linked_elsewhere",
          },
          "account already linked to another Google user",
        );
        throw new ProblemException(409, {
          detail: "This account is linked to a different Google account.",
        });
      }
      this.logger.log(
        { event: "auth.google.linked", userId: linked.id },
        "Google account linked",
      );
      return linked;
    }

    const fullName =
      typeof claims.name === "string" && claims.name.trim()
        ? claims.name.trim().slice(0, 200)
        : email;
    try {
      const created = await this.users.createWithGoogle({
        email,
        fullName,
        googleSub: sub,
      });
      this.logger.log(
        { event: "auth.google.signup", userId: created.id },
        "user signed up with Google",
      );
      return created;
    } catch (error) {
      if (error instanceof DuplicateUserError) {
        // A concurrent sign-in created or linked it first.
        throw new ProblemException(409, { detail: GOOGLE_FAILED });
      }
      throw error;
    }
  }

  private async discover(): Promise<oidc.Configuration> {
    try {
      return await this.oidcConfig.configuration();
    } catch (error) {
      this.logger.error(
        { event: "auth.google.discovery_failed", err: error },
        "Google discovery failed",
      );
      throw new ProblemException(503, {
        detail: "Google sign-in is temporarily unavailable.",
      });
    }
  }
}
