import { createHash } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";

import { ProblemException } from "../errors/problem.js";
import { RedisService } from "../redis/redis.service.js";

/** One atomic round trip: count the hit, start the window on the first hit. */
const FIXED_WINDOW = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('TTL', KEYS[1])
return {count, ttl}
`;

export interface RateLimitRule {
  /** Short rule name, part of the Redis key (e.g. "login"). */
  name: string;
  limit: number;
  windowSeconds: number;
}

/**
 * Redis fixed-window rate limits (FR-1.12). Identifiers are hashed before they
 * become keys, so no email, phone or IP is stored in Redis in clear text.
 *
 * Fails CLOSED: if Redis is unreachable the request is refused with 503
 * rather than let through unlimited (login/OTP brute force protection).
 */
@Injectable()
export class RateLimitService {
  private readonly logger = new Logger(RateLimitService.name);

  constructor(private readonly redis: RedisService) {}

  /** Counts one hit for `identifier`; throws 429 when over the limit. */
  async consume(rule: RateLimitRule, identifier: string): Promise<void> {
    const key = `rl:${rule.name}:${createHash("sha256").update(identifier).digest("hex")}`;
    let count: number;
    let ttl: number;
    try {
      const result = (await this.redis.redis.eval(
        FIXED_WINDOW,
        1,
        key,
        String(rule.windowSeconds),
      )) as [number, number];
      [count, ttl] = result;
    } catch (err) {
      this.logger.error({ err, rule: rule.name }, "rate limit check failed");
      throw new ProblemException(503, {
        detail: "Temporarily unavailable. Try again shortly.",
      });
    }

    if (count > rule.limit) {
      const retryAfter = Math.max(ttl, 1);
      this.logger.warn(
        { event: "rate_limit.exceeded", rule: rule.name },
        "rate limit exceeded",
      );
      throw new ProblemException(429, {
        detail: "Too many requests. Try again later.",
        headers: { "Retry-After": String(retryAfter) },
      });
    }
  }
}
