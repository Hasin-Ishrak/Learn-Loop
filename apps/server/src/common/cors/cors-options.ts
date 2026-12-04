import {
  CSRF_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
} from "@learnloop/shared";
import type { Env } from "../config/env.js";

export interface CorsOptions {
  origin: string[];
  credentials: boolean;
  methods: string[];
  allowedHeaders: string[];
  exposedHeaders: string[];
}

export function getCorsOptions(env: Env): CorsOptions {
  return {
    origin: [env.WEB_ORIGIN],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-request-id",
      CSRF_HEADER,
      IDEMPOTENCY_KEY_HEADER,
    ],
    exposedHeaders: ["x-request-id", IDEMPOTENT_REPLAYED_HEADER],
  };
}
