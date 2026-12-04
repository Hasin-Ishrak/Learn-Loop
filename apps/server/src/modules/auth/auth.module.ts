import { Global, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";

import { Clock } from "../../common/clock/clock.js";
import { SecretBox } from "../../common/crypto/secret-box.js";
import { NotifyQueueModule } from "../invites/notify-queue.js";

import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { CsrfGuard } from "./csrf.guard.js";
import { GoogleAuthController } from "./google-auth.controller.js";
import { GoogleAuthService, GoogleOidcConfig } from "./google-auth.service.js";
import { MfaPolicyService } from "./mfa-policy.service.js";
import { OtpService } from "./otp.service.js";
import { PasswordService } from "./password.service.js";
import { PlatformAdminMiddleware } from "./platform-admin.middleware.js";
import { RefreshTokenService } from "./refresh-token.service.js";
import { TokenService } from "./token.service.js";
import { TwoFactorService } from "./two-factor.service.js";
import { UsersService } from "./users.service.js";

/**
 * Global so the Bull Board root module can resolve PlatformAdminMiddleware's
 * dependencies (TokenService, UsersService).
 */
@Global()
@Module({
  imports: [NotifyQueueModule],
  controllers: [AuthController, GoogleAuthController],
  providers: [
    AuthService,
    OtpService,
    TwoFactorService,
    MfaPolicyService,
    GoogleAuthService,
    GoogleOidcConfig,
    SecretBox,
    Clock,
    PasswordService,
    TokenService,
    RefreshTokenService,
    UsersService,
    CsrfGuard,
    PlatformAdminMiddleware,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [TokenService, UsersService, PlatformAdminMiddleware],
})
export class AuthModule {}
