import { createHash } from "node:crypto";

import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  UseInterceptors,
  applyDecorators,
} from "@nestjs/common";
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  IdempotencyKeySchema,
} from "@learnloop/shared";
import type { Request, Response } from "express";
import { ClsService } from "nestjs-cls";
import { from, of, type Observable } from "rxjs";
import { catchError, mergeMap } from "rxjs/operators";

import { ProblemException } from "../errors/problem.js";
import { RedisService } from "../redis/redis.service.js";
import { requireTenantContext } from "../tenancy/require-context.js";

/** Stored responses are replayed for 24 hours (ADR 0011). */
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
/** How long an unfinished request holds its key (crash safety). */
const IN_PROGRESS_TTL_SECONDS = 60;

type Stored =
  | { state: "pending"; fingerprint: string }
  | { state: "done"; fingerprint: string; status: number; body: unknown };

/** JSON with sorted object keys, so key order never changes the fingerprint. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const parts = entries.map(
      ([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`,
    );
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Idempotency keys for creation POSTs (spec 14.7, ADR 0011).
 *
 * - The `Idempotency-Key` header is required (400 without it).
 * - Scope: user + method + route + key, stored in Redis under a hash.
 * - Same key, same body, finished   -> the stored status and body replayed,
 *   with `Idempotent-Replayed: true`.
 * - Same key, same body, in flight  -> 409.
 * - Same key, different body        -> 422.
 * - The handler failed              -> key released; the client may retry.
 * - Redis down                      -> 503 (never risk a double create).
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(
    private readonly redis: RedisService,
    private readonly cls: ClsService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const parsed = IdempotencyKeySchema.safeParse(
      req.get(IDEMPOTENCY_KEY_HEADER),
    );
    if (!parsed.success) {
      throw new ProblemException(400, {
        detail: `The ${IDEMPOTENCY_KEY_HEADER} header is required (1-255 printable ASCII characters).`,
      });
    }

    const { userId } = requireTenantContext(this.cls);
    const routePath = (req.route as { path?: string } | undefined)?.path;
    const route = `${req.method} ${req.baseUrl}${routePath ?? req.path}`;
    const key = `idem:${sha256(`${userId}|${route}|${parsed.data}`)}`;
    const fingerprint = sha256(canonicalJson(req.body));

    return from(this.claim(key, fingerprint)).pipe(
      mergeMap((existing) => {
        if (existing) {
          res.status(existing.status);
          res.setHeader(IDEMPOTENT_REPLAYED_HEADER, "true");
          return of(existing.body);
        }
        return next.handle().pipe(
          mergeMap(async (body: unknown) => {
            const done: Stored = {
              state: "done",
              fingerprint,
              status: res.statusCode,
              body,
            };
            try {
              await this.redis.redis.set(
                key,
                JSON.stringify(done),
                "EX",
                IDEMPOTENCY_TTL_SECONDS,
              );
            } catch (err) {
              // The work is done; only the replay is lost. Log, don't fail.
              this.logger.error({ err }, "idempotency store failed");
            }
            return body;
          }),
          catchError(async (error: unknown) => {
            await this.redis.redis.del(key).catch(() => undefined);
            throw error;
          }),
        );
      }),
    );
  }

  /**
   * Takes the key for this request (returns undefined), or returns the
   * finished response to replay. Throws 409 / 422 / 503 as documented above.
   */
  private async claim(
    key: string,
    fingerprint: string,
  ): Promise<{ status: number; body: unknown } | undefined> {
    let raw: string | null;
    try {
      const pending: Stored = { state: "pending", fingerprint };
      const taken = await this.redis.redis.set(
        key,
        JSON.stringify(pending),
        "EX",
        IN_PROGRESS_TTL_SECONDS,
        "NX",
      );
      if (taken === "OK") return undefined;
      raw = await this.redis.redis.get(key);
    } catch (err) {
      this.logger.error({ err }, "idempotency check failed");
      throw new ProblemException(503, {
        detail: "Temporarily unavailable. Try again shortly.",
      });
    }
    // Expired between SET NX and GET: treat like a request still in flight.
    if (raw === null) throw inProgress();
    const stored = JSON.parse(raw) as Stored;
    if (stored.fingerprint !== fingerprint) {
      throw new ProblemException(422, {
        detail: `This ${IDEMPOTENCY_KEY_HEADER} was already used with a different request body.`,
      });
    }
    if (stored.state === "pending") throw inProgress();
    return { status: stored.status, body: stored.body };
  }
}

function inProgress() {
  return new ProblemException(409, {
    detail: `A request with this ${IDEMPOTENCY_KEY_HEADER} is still in progress.`,
  });
}

/** Marks a creation POST as requiring an Idempotency-Key. */
export const Idempotent = () =>
  applyDecorators(UseInterceptors(IdempotencyInterceptor));
