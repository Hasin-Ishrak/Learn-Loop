import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { sql, withTenant, withUser } from "@learnloop/db";
import { PERMISSIONS, type PermissionKey } from "@learnloop/shared";
import type { Redis } from "ioredis";

import { DatabaseService } from "../../common/database/database.service.js";
import { ProblemException } from "../../common/errors/problem.js";
import { RedisService } from "../../common/redis/redis.service.js";
import type { Grantor } from "./role-tiers.js";

const KNOWN = new Set<string>(PERMISSIONS);

/** Shared cache entry lifetime (Redis), seconds. */
export const SHARED_TTL_SECONDS = 600;
/** In-process cache lifetime, ms; bounds staleness if a message is lost. */
export const LOCAL_TTL_MS = 30_000;
/** A Redis call slower than this counts as "Redis down" (DB fallback). */
const REDIS_TIMEOUT_MS = 250;
const LOCAL_MAX_ENTRIES = 10_000;
export const INVALIDATE_CHANNEL = "perm:invalidate";

const versionKey = (inst: string) => `perm:ver:${inst}`;
const entryKey = (inst: string, user: string) => `perm:${inst}:${user}`;

interface SharedEntry {
  /** The institution's version this entry was loaded under. */
  v: string;
  p: string[];
  r: string[];
}

interface LocalEntry {
  grantor: Grantor;
  expiresAt: number;
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("redis timeout")),
        REDIS_TIMEOUT_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

function toGrantor(permissionKeys: string[], roleKeys: string[]): Grantor {
  return {
    permissions: new Set(
      permissionKeys.filter((k) => KNOWN.has(k)) as PermissionKey[],
    ),
    systemRoleKeys: new Set(roleKeys),
  };
}

function parseEntry(raw: string | null): SharedEntry | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<SharedEntry>;
    if (
      typeof value.v === "string" &&
      Array.isArray(value.p) &&
      Array.isArray(value.r)
    ) {
      return value as SharedEntry;
    }
  } catch {
    // A malformed entry is a miss.
  }
  return undefined;
}

/**
 * RBAC reads (FR-1.6, ADR 0012) with a two-level cache (ADR 0014).
 *
 * A user's permissions in an institution are the union of the keys of their
 * ACTIVE memberships there. Lookups go: in-process map (30 s) -> Redis entry
 * (10 min) -> database. Every change to memberships or role permissions of an
 * institution bumps `perm:ver:<inst>` and publishes on `perm:invalidate`:
 * - a Redis entry is used only if it was loaded under the current version, so
 *   a reader that raced a change can never re-publish stale data;
 * - every API instance drops its in-process entries for that institution.
 * When Redis is unreachable or slow, the in-process cache is switched off and
 * every check reads the database: the fallback is the DB, never "allow".
 */
@Injectable()
export class PermissionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PermissionService.name);
  private readonly local = new Map<string, LocalEntry>();
  /** Per-institution counter of invalidations seen by THIS process. */
  private readonly localEpochs = new Map<string, number>();
  /** Bumped when the subscription drops or (re)starts. */
  private globalEpoch = 0;
  /** True only while subscribed to invalidations. */
  private localEnabled = false;
  private subscriber: Redis | undefined;

  constructor(
    private readonly database: DatabaseService,
    private readonly redisService: RedisService,
  ) {}

  private get client(): Redis | undefined {
    const client = this.redisService.redis as Redis | undefined;
    return client?.status === "ready" ? client : undefined;
  }

  onModuleInit(): void {
    try {
      const subscriber = this.redisService.redis.duplicate({
        autoResubscribe: false,
      });
      subscriber.on("error", () => {
        // Logged by the main client; the cache just switches off.
      });
      subscriber.on("ready", () => {
        subscriber
          .subscribe(INVALIDATE_CHANNEL)
          .then(() => {
            // Messages may have been missed while disconnected.
            this.resetLocal();
            this.localEnabled = true;
          })
          .catch(() => this.disableLocal());
      });
      subscriber.on("close", () => this.disableLocal());
      subscriber.on("message", (_channel: string, institutionId: string) => {
        this.dropLocal(institutionId);
      });
      this.subscriber = subscriber;
    } catch (err) {
      this.logger.warn({ err }, "permission cache subscriber unavailable");
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.disableLocal();
    try {
      await this.subscriber?.quit();
    } catch {
      this.subscriber?.disconnect();
    }
  }

  async grantorIn(userId: string, institutionId: string): Promise<Grantor> {
    const localKey = `${institutionId}:${userId}`;
    if (this.localEnabled) {
      const hit = this.local.get(localKey);
      if (hit && hit.expiresAt > Date.now()) return hit.grantor;
      if (hit) this.local.delete(localKey);
    }
    const epoch = this.epochOf(institutionId);

    // Read the version BEFORE the database, so data loaded from an older
    // state is tagged with an older version and later rejected.
    let version: string | undefined;
    const client = this.client;
    if (client) {
      try {
        const [ver, raw] = await withTimeout(
          client.mget(
            versionKey(institutionId),
            entryKey(institutionId, userId),
          ),
        );
        version = ver ?? "0";
        const entry = parseEntry(raw ?? null);
        if (entry && entry.v === version) {
          const grantor = toGrantor(entry.p, entry.r);
          this.remember(localKey, institutionId, epoch, grantor);
          return grantor;
        }
      } catch (err) {
        version = undefined;
        this.logger.warn(
          { event: "perm.cache_unavailable", err },
          "permission cache unavailable; reading the database",
        );
      }
    }

    const grantor = await this.loadFromDatabase(userId, institutionId);
    if (client && version !== undefined) {
      const entry: SharedEntry = {
        v: version,
        p: [...grantor.permissions],
        r: [...grantor.systemRoleKeys],
      };
      withTimeout(
        client.set(
          entryKey(institutionId, userId),
          JSON.stringify(entry),
          "EX",
          SHARED_TTL_SECONDS,
        ),
      ).catch(() => undefined);
    }
    this.remember(localKey, institutionId, epoch, grantor);
    return grantor;
  }

  async hasAll(
    userId: string,
    institutionId: string,
    required: readonly PermissionKey[],
  ): Promise<boolean> {
    const { permissions } = await this.grantorIn(userId, institutionId);
    return required.every((key) => permissions.has(key));
  }

  /**
   * Invalidates every cached permission set of an institution. Call it INSIDE
   * the transaction that changes memberships or role permissions (it throws
   * 503 if Redis is unreachable, which rolls the change back), and again with
   * `invalidateAfterCommit` once committed (closes the race with readers that
   * loaded the old rows between the two calls).
   */
  async invalidate(institutionId: string): Promise<void> {
    this.dropLocal(institutionId);
    try {
      const client = this.redisService.redis as Redis | undefined;
      if (!client || client.status !== "ready") {
        throw new Error("redis not ready");
      }
      await withTimeout(
        client
          .multi()
          .incr(versionKey(institutionId))
          .publish(INVALIDATE_CHANNEL, institutionId)
          .exec(),
      );
    } catch (err) {
      this.logger.error(
        { event: "perm.invalidate_failed", institutionId, err },
        "could not invalidate cached permissions",
      );
      throw new ProblemException(503, {
        detail: "Permission changes are unavailable right now. Try again.",
      });
    }
  }

  /** Best-effort second invalidation after commit; never throws. */
  async invalidateAfterCommit(institutionId: string): Promise<void> {
    try {
      await this.invalidate(institutionId);
    } catch {
      // Already logged; the pre-commit invalidation succeeded.
    }
  }

  /**
   * Status of the user's membership(s) in an institution, seen with only the
   * user in context: "active" if any membership is active, "inactive" if
   * there are only invited/pending/suspended ones, "none" otherwise. Not
   * cached (switching and refresh are rare and must be exact).
   */
  async membershipState(
    userId: string,
    institutionId: string,
  ): Promise<"active" | "inactive" | "none"> {
    const rows = await withUser(this.database.db, userId, async (tx) => {
      const result = await tx.execute<{ status: string }>(sql`
        SELECT status FROM memberships
        WHERE user_id = ${userId} AND institution_id = ${institutionId}`);
      return result.rows;
    });
    if (rows.length === 0) return "none";
    return rows.some((r) => r.status === "active") ? "active" : "inactive";
  }

  private async loadFromDatabase(
    userId: string,
    institutionId: string,
  ): Promise<Grantor> {
    const rows = await withTenant(
      this.database.db,
      { institutionId, userId },
      async (tx) => {
        const result = await tx.execute<{
          permission_key: string | null;
          role_key: string;
          is_system: boolean;
        }>(sql`
          SELECT rp.permission_key, r.key AS role_key, r.is_system
          FROM memberships m
          JOIN roles r ON r.id = m.role_id
          LEFT JOIN role_permissions rp ON rp.role_id = m.role_id
          WHERE m.institution_id = ${institutionId}
            AND m.user_id = ${userId}
            AND m.status = 'active'`);
        return result.rows;
      },
    );
    const permissionKeys: string[] = [];
    const roleKeys: string[] = [];
    for (const row of rows) {
      if (row.permission_key) permissionKeys.push(row.permission_key);
      if (row.is_system) roleKeys.push(row.role_key);
    }
    return toGrantor(permissionKeys, roleKeys);
  }

  private epochOf(institutionId: string): string {
    return `${this.globalEpoch}:${this.localEpochs.get(institutionId) ?? 0}`;
  }

  /** Stores locally unless an invalidation arrived while loading. */
  private remember(
    localKey: string,
    institutionId: string,
    epoch: string,
    grantor: Grantor,
  ): void {
    if (!this.localEnabled || this.epochOf(institutionId) !== epoch) return;
    if (this.local.size >= LOCAL_MAX_ENTRIES) this.local.clear();
    this.local.set(localKey, { grantor, expiresAt: Date.now() + LOCAL_TTL_MS });
  }

  private dropLocal(institutionId: string): void {
    this.localEpochs.set(
      institutionId,
      (this.localEpochs.get(institutionId) ?? 0) + 1,
    );
    const prefix = `${institutionId}:`;
    for (const key of this.local.keys()) {
      if (key.startsWith(prefix)) this.local.delete(key);
    }
  }

  private resetLocal(): void {
    this.globalEpoch += 1;
    this.local.clear();
  }

  private disableLocal(): void {
    this.localEnabled = false;
    this.resetLocal();
  }
}
