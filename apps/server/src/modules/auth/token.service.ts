import { Injectable } from "@nestjs/common";
import {
  AccessTokenClaimsSchema,
  type AccessTokenClaims,
} from "@learnloop/shared";
import { SignJWT, jwtVerify } from "jose";

import { ConfigService } from "../../common/config/config.module.js";

export const JWT_ALGORITHM = "HS256";
export const JWT_ISSUER = "learnloop";
export const JWT_AUDIENCE = "learnloop-api";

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
}
