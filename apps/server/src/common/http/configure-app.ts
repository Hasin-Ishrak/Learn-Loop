import type { INestApplication } from "@nestjs/common";
import cookieParser from "cookie-parser";
import helmet from "helmet";

import type { Env } from "../config/env.js";
import { getCorsOptions } from "../cors/cors-options.js";

/**
 * HTTP hardening shared by main.api.ts and every test that boots the app, so
 * tests exercise exactly the production middleware stack (spec 14.1).
 */
export function configureApp(app: INestApplication, env: Env): void {
  // Security headers. The API serves JSON only, so the default CSP is fine.
  app.use(helmet());
  // Parses the httpOnly refresh-token cookie (FR-1.2). Unsigned: the cookie
  // value is itself a 256-bit random secret checked against a stored hash.
  app.use(cookieParser());
  // CORS allowlist: only the configured web origin. Never "*" (credentials on).
  app.enableCors(getCorsOptions(env));
}
