import { DynamicModule, Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import type { Env } from "../config/env.js";
import { getCorrelationId, resolveCorrelationId } from "./correlation-id.js";

@Module({})
export class AppLoggerModule {
  static forRoot(env: Env): DynamicModule {
    const isDevelopment = env.NODE_ENV === "development";

    return {
      module: AppLoggerModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: env.LOG_LEVEL,
            // Human-readable locally, newline-delimited JSON in production.
            ...(isDevelopment
              ? {
                  transport: {
                    target: "pino-pretty",
                    options: {
                      colorize: true,
                      singleLine: true,
                      translateTime: "SYS:standard",
                    },
                  },
                }
              : {}),
            // Assigns req.id, sets the response header, and lets pino reuse
            // an incoming x-request-id header.
            genReqId: (req, res) => resolveCorrelationId(req, res),
            customProps: (req) => ({
              correlationId: getCorrelationId(req),
            }),
            redact: {
              // pino-http does not log bodies today; the body paths guard
              // against a future serializer change leaking credentials/PII.
              paths: [
                "req.headers.authorization",
                "req.headers.cookie",
                'res.headers["set-cookie"]',
                "req.body.password",
                "req.body.email",
                "req.body.phone",
                "req.body.fullName",
                "req.body.code",
                "req.body.token",
                "req.body.ticket",
              ],
              censor: "[REDACTED]",
            },
          },
        }),
      ],
      exports: [LoggerModule],
    };
  }
}
