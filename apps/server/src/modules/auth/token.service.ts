import { Injectable } from "@nestjs/common";
import {
  AccessTokenClaimsSchema,
  MFA_TICKET_TTL_SECONDS,
  type AccessTokenClaims,
} from "@learnloop/shared";
import { SignJWT, jwtVerify } from "jose";

import { ConfigService } from "../../common/config/config.module.js";

export const JWT_ALGORITHM = "HS256";
export const JWT_ISSUER = "learnloop";
export const JWT_AUDIENCE = "learnloop-api";
/** Second-factor tickets and Google state use their own audiences, so neither
 * can ever pass as an access token (and vice versa). */
export const MFA_AUDIENCE = "learnloop-mfa";
export const OIDC_STATE_AUDIENCE = "learnloop-oidc";
/** The Google sign-in round trip must finish within 10 minutes. */
export const OIDC_STATE_TTL_SECONDS = 10 * 60;

/** state, nonce and PKCE verifier of one Google sign-in (ADR 0016). */
export interface OidcState {
  state: string;
  nonce: string;
  codeVerifier: string;
}

export class InvalidAccessTokenError extends Error {
  constructor() {
    super("invalid access token");
    this.name = "InvalidAccessTokenError";
  }
}

/**
 * Access tokens (FR-1.2): short-lived HS256 JWTs. Verification pins the
 * algorithm, issuer and audience, so `alg: none`, other HMAC sizes, and
 * tokens minted for another audience are all rejected.
 */
@Injectable()
export class TokenService {
  private readonly key: Uint8Array;
  readonly accessTtlSeconds: number;

  constructor(config: ConfigService) {
    this.key = new TextEncoder().encode(config.get("JWT_SECRET"));
    this.accessTtlSeconds = config.get("ACCESS_TOKEN_TTL_SECONDS");
  }

  signAccess(input: { userId: string; institutionId: string | null }) {
    return new SignJWT({ inst: input.institutionId, typ: "access" })
      .setProtectedHeader({ alg: JWT_ALGORITHM, typ: "JWT" })
      .setSubject(input.userId)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.accessTtlSeconds}s`)
      .sign(this.key);
  }

  async verifyAccess(token: string): Promise<AccessTokenClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: [JWT_ALGORITHM],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        requiredClaims: ["sub", "exp", "iat"],
      });
      return AccessTokenClaimsSchema.parse(payload);
    } catch {
      throw new InvalidAccessTokenError();
    }
  }

  /**
   * FR-1.3: a password/OTP/Google login for an account with 2FA gets this
   * 5-minute ticket instead of tokens; /auth/mfa/challenge exchanges it.
   */
  signMfaTicket(userId: string): Promise<string> {
    return this.sign(
      { typ: "mfa" },
      userId,
      MFA_AUDIENCE,
      MFA_TICKET_TTL_SECONDS,
    );
  }

  /** The ticket's user id, or null when invalid or expired. */
  async verifyMfaTicket(token: string): Promise<string | null> {
    const payload = await this.verify(token, MFA_AUDIENCE);
    return payload?.typ === "mfa" && typeof payload.sub === "string"
      ? payload.sub
      : null;
  }

  /** Signed (not encrypted) httpOnly cookie for the Google round trip. */
  signOidcState(input: OidcState): Promise<string> {
    return this.sign(
      { typ: "oidc", st: input.state, n: input.nonce, cv: input.codeVerifier },
      "google",
      OIDC_STATE_AUDIENCE,
      OIDC_STATE_TTL_SECONDS,
    );
  }

  async verifyOidcState(token: string): Promise<OidcState | null> {
    const p = await this.verify(token, OIDC_STATE_AUDIENCE);
    if (
      p?.typ !== "oidc" ||
      typeof p.st !== "string" ||
      typeof p.n !== "string" ||
      typeof p.cv !== "string"
    ) {
      return null;
    }
    return { state: p.st, nonce: p.n, codeVerifier: p.cv };
  }

  private sign(
    claims: Record<string, unknown>,
    subject: string,
    audience: string,
    ttlSeconds: number,
  ): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: JWT_ALGORITHM, typ: "JWT" })
      .setSubject(subject)
      .setIssuer(JWT_ISSUER)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(`${ttlSeconds}s`)
      .sign(this.key);
  }

  private async verify(
    token: string,
    audience: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: [JWT_ALGORITHM],
        issuer: JWT_ISSUER,
        audience,
        requiredClaims: ["sub", "exp", "iat"],
      });
      return payload;
    } catch {
      return null;
    }
  }
}
